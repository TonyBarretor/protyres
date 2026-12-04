/**
 * Corrida O — inventario de los datos del sistema: una fila por fuente (stock propio, listas de precios por proveedor,
 * proveedores, ventas, padrón del MTC, empresas fuera del padrón, SUNAT, usuarios, contactos, perfiles de pedido, clientes
 * con contrato, prioritarios, Match Venta y puntajes) con qué es, cuántos registros, fecha de los datos, cuándo y quién
 * los cargó, y un semáforo con texto. Lo usan /portal/datos y el comando `datos` del bot.
 *
 * `buildInventory` es puro (sobre los agregados ya leídos); `loadInventory` lee los dos stores (cotizador y portal) con
 * consultas de agregados (nunca trae tablas enteras).
 *
 * Semáforo:
 *  - "Falta cargar": la fuente no tiene registros.
 *  - "Desactualizado hace N días": la fecha de los datos pasó el umbral de config/portal.json → datos.umbralesDias.
 *  - "Al día": hay registros y, si la fuente tiene umbral, está dentro de él.
 *  - "Se llena con el uso" (gris, sin alarma): fuentes que no se cargan con un archivo sino que crecen con el trabajo
 *    diario (empresas fuera del padrón, perfiles de pedido) y las ventas de demostración. Decirles "Falta cargar" llevaría
 *    a buscar un archivo que no existe.
 */
import type { CustomerProfile } from "../../settings";
import { fold } from "../../tyre/brands";
import { foldKey, stockOriginKey, type PriceDataSummary, type PriceSourceSummary, type PriceStore } from "../../store/types";
import type { DataLoad, MatchRun, PortalDataCounts, PortalStore, SalesUpload, ScoreRun, UserRole } from "../store/types";
import { limaDateKey } from "../ui/time";
import type { Umbrales } from "./config";
import { FUENTE, fuenteDePrecios } from "./loads";

export type EstadoDatos = "al_dia" | "desactualizado" | "falta" | "uso";

export type GrupoDatos = "Cotizador" | "Ventas" | "Empresas y clientes" | "Match Venta y puntajes" | "Equipo";

export const GRUPOS: GrupoDatos[] = ["Cotizador", "Ventas", "Empresas y clientes", "Match Venta y puntajes", "Equipo"];

/** Qué se puede subir desde /portal/datos (ventas: en "Subir ventas", que ya tiene su vista previa). */
export type SubidaDatos = "stock" | "ventas" | "proveedores" | "contactos";

export interface FuenteDatos {
  id: string;
  grupo: GrupoDatos;
  nombre: string;
  /** Qué es, en una línea. */
  que: string;
  registros: number;
  /** "36 productos · 966 unidades", "del 02/01/2025 al 30/11/2026". */
  detalle: string;
  /** Fecha de los datos (AAAA-MM-DD): la del archivo, la última venta, el corte del padrón, el último cálculo. */
  fecha: string | null;
  /** Qué es esa fecha: "del archivo", "última venta", "corte", "cálculo", "último cambio". */
  fechaEtiqueta: string;
  /** Archivo de la última carga, si se sabe. */
  archivo: string | null;
  /** Cuándo se cargó (null = no se sabe). */
  cargadoAt: Date | null;
  /** Quién la cargó (null = desconocido). */
  cargadoPor: string | null;
  estado: EstadoDatos;
  /** "Al día", "Desactualizado hace 11 días", "Falta cargar", "Se llena con el uso". */
  estadoTexto: string;
  /** Días desde `fecha` (en Lima), si hay fecha. */
  dias: number | null;
  umbral: number | null;
  /** Se sube desde /portal/datos (o "Subir ventas"). */
  subida: SubidaDatos | null;
  /** Lo carga el administrador en el servidor: "contacta al administrador". */
  soloAdministrador: boolean;
  /** Aclaración en una línea (p. ej. filas de archivos de stock anteriores). */
  nota: string | null;
}

/** Lo que `buildInventory` necesita, ya leído de los stores. */
export interface InventoryRaw {
  prices: PriceDataSummary;
  portal: PortalDataCounts;
  loads: DataLoad[];
  salesUpload: SalesUpload | null;
  matchRun: Pick<MatchRun, "runAt" | "filas" | "productos" | "empresas"> | null;
  scoreRun: Pick<ScoreRun, "runAt" | "empresas"> | null;
  customers: CustomerProfile[];
  /** id -> nombre de los usuarios (para "quién"). */
  userNames: Map<number, string>;
  /** FECHA_CORTE del padrón del MTC (config/portal.json → import.currentCut, "AAAAMMDD"). */
  mtcCut: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const nf = new Intl.NumberFormat("es-PE");
const n = (x: number) => nf.format(x);
const plural = (k: number, one: string, many: string) => `${n(k)} ${k === 1 ? one : many}`;

/** "2026-11-23" -> "23/11/2026". */
export function fmtIso(d: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "—";
}

/** "2026-11-23" -> "23/11". */
export function fmtIsoShort(d: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? "");
  return m ? `${m[3]}/${m[2]}` : "—";
}

/** Día (AAAA-MM-DD, en Lima) de un instante. */
const dayOf = (d: Date | string | null | undefined): string | null => {
  if (!d) return null;
  const t = typeof d === "string" ? new Date(d) : d;
  return Number.isFinite(t.getTime()) ? limaDateKey(t) : null;
};

/** Días entre dos fechas AAAA-MM-DD (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b.slice(0, 10)}T00:00:00Z`) - Date.parse(`${a.slice(0, 10)}T00:00:00Z`)) / DAY_MS);
}

export function desactualizadoTexto(dias: number): string {
  return `Desactualizado hace ${dias} ${dias === 1 ? "día" : "días"}`;
}

/** Semáforo de una fuente con umbral (null = sin umbral: con registros siempre al día). */
export function semaforo(registros: number, fecha: string | null, umbral: number | null, now: Date): { estado: EstadoDatos; texto: string; dias: number | null } {
  const dias = fecha ? Math.max(0, daysBetween(fecha, limaDateKey(now))) : null;
  if (registros <= 0) return { estado: "falta", texto: "Falta cargar", dias };
  if (umbral !== null && dias !== null && dias > umbral) return { estado: "desactualizado", texto: desactualizadoTexto(dias), dias };
  return { estado: "al_dia", texto: "Al día", dias };
}

const USO = "Se llena con el uso";
/** Match Venta y puntajes no se cargan: se calculan (solos, al cargar stock, ventas o el padrón). */
const FALTA_CALCULAR = "Falta calcular";

const ROL_PLURAL: Record<UserRole, [string, string]> = {
  admin: ["administrador", "administradores"],
  supervisor: ["supervisor", "supervisores"],
  vendedor: ["vendedor", "vendedores"],
  tecnico: ["técnico", "técnicos"],
};

/** Una fuente con los valores comunes. */
function fuente(base: Omit<FuenteDatos, "estado" | "estadoTexto" | "dias" | "archivo" | "cargadoAt" | "cargadoPor" | "subida" | "soloAdministrador" | "nota" | "umbral"> & Partial<FuenteDatos>, now: Date): FuenteDatos {
  const umbral = base.umbral ?? null;
  const s = semaforo(base.registros, base.fecha, umbral, now);
  return {
    archivo: null,
    cargadoAt: null,
    cargadoPor: null,
    subida: null,
    soloAdministrador: false,
    nota: null,
    ...base,
    umbral,
    estado: base.estado ?? s.estado,
    estadoTexto: base.estadoTexto ?? s.texto,
    dias: base.dias ?? s.dias,
  };
}

/** Fuente que crece con el trabajo diario: sin registros es "Se llena con el uso", no "Falta cargar". */
function porUso(f: FuenteDatos): FuenteDatos {
  return f.registros > 0 ? f : { ...f, estado: "uso", estadoTexto: USO };
}

/** Archivo más reciente de una lista de fuentes (por fecha de los datos; empate: más filas). */
function latestSource(list: PriceSourceSummary[]): PriceSourceSummary | null {
  return list.reduce<PriceSourceSummary | null>((m, s) => (!m || s.lastPriceDate > m.lastPriceDate || (s.lastPriceDate === m.lastPriceDate && s.rows > m.rows) ? s : m), null);
}

const maxDate = (...ds: (Date | null | undefined)[]): Date | null => ds.reduce<Date | null>((m, d) => (d && (!m || d > m) ? d : m), null);

/** "STOCK PROTYRES 23112026.pdf"; un id de Drive o una referencia interna ("wa-…") no se muestran como archivo. */
function fileLabel(ref: string | null | undefined): string | null {
  if (!ref) return null;
  return /\.[a-z0-9]{2,5}$/i.test(ref) ? ref : null;
}

export function buildInventory(raw: InventoryRaw, umbrales: Umbrales, now: Date): FuenteDatos[] {
  const out: FuenteDatos[] = [];
  const loads = new Map(raw.loads.map((l) => [l.fuente, l]));
  const loadOf = (fuenteId: string) => loads.get(fuenteId) ?? null;
  const originAt = (origin: string): Date | null => {
    const hit = raw.prices.stockLoads.find((l) => l.origin === origin);
    return hit ? new Date(hit.loadedAt) : null;
  };
  /** Cuándo y quién: el registro de cargas si es de esa misma carga (o más nuevo); si no, solo la hora del store. */
  const who = (load: DataLoad | null, storeAt: Date | null): { cargadoAt: Date | null; cargadoPor: string | null; archivo: string | null } => {
    if (load && (!storeAt || load.createdAt.getTime() >= storeAt.getTime() - 60_000)) return { cargadoAt: load.createdAt, cargadoPor: load.usuario, archivo: fileLabel(load.archivo) };
    return { cargadoAt: storeAt, cargadoPor: null, archivo: null };
  };

  // ── Cotizador ──
  const stock = raw.prices.sources.filter((s) => s.kind === "stock");
  const latest = latestSource(stock);
  const stockRows = stock.reduce((k, s) => k + s.rows, 0);
  const older = stock.filter((s) => s !== latest);
  const stockWho = who(loadOf(FUENTE.stock), maxDate(...[...new Set(stock.map((s) => stockOriginKey(s.provider, "stock")))].map(originAt)));
  out.push(
    fuente(
      {
        id: "stock",
        grupo: "Cotizador",
        nombre: "Stock propio",
        que: "Reporte de stock de Odoo en PDF: lo que el cotizador ofrece como STOCK y lo que usa Match Venta.",
        registros: stockRows,
        detalle: latest ? `${plural(latest.rows, "producto", "productos")}${latest.units !== null ? ` · ${plural(latest.units, "unidad", "unidades")}` : ""}` : "Sin stock cargado",
        fecha: latest?.lastPriceDate || null,
        fechaEtiqueta: "del archivo",
        umbral: umbrales.stock,
        subida: "stock",
        ...stockWho,
        archivo: stockWho.archivo ?? fileLabel(latest?.sourceRef),
        nota: older.length
          ? `Además hay ${plural(older.reduce((k, s) => k + s.rows, 0), "fila", "filas")} de ${plural(older.length, "archivo anterior", "archivos anteriores")} (${older
              .map((s) => fmtIsoShort(s.lastPriceDate))
              .join(", ")}) que siguen contando como stock.`
          : null,
      },
      now,
    ),
  );

  const own = raw.prices.sources.filter((s) => s.kind === "own");
  const ownLatest = latestSource(own);
  const ownWho = who(loadOf(FUENTE.listaPropia), maxDate(...[...new Set(own.map((s) => stockOriginKey(s.provider, "own")))].map(originAt)));
  out.push(
    fuente(
      {
        id: "lista_propia",
        grupo: "Cotizador",
        nombre: "Lista de precios propia",
        que: "Precios de lista de 360 Tyres con su descuento máximo.",
        registros: own.reduce((k, s) => k + s.rows, 0),
        detalle: own.length ? plural(own.reduce((k, s) => k + s.rows, 0), "producto", "productos") : "Sin lista cargada",
        fecha: ownLatest?.lastPriceDate || null,
        fechaEtiqueta: "de la lista",
        umbral: umbrales.listaPropia,
        ...ownWho,
        archivo: ownWho.archivo ?? fileLabel(ownLatest?.sourceRef),
        nota: "Se envía por WhatsApp al bot, como siempre.",
      },
      now,
    ),
  );

  const byProvider = new Map<string, PriceSourceSummary[]>();
  for (const s of raw.prices.sources.filter((x) => x.kind === "provider")) byProvider.set(s.provider, [...(byProvider.get(s.provider) ?? []), s]);
  const providers = [...byProvider.entries()].sort((a, b) => b[1].reduce((k, s) => k + s.rows, 0) - a[1].reduce((k, s) => k + s.rows, 0));
  if (!providers.length) {
    out.push(
      fuente({ id: "precios", grupo: "Cotizador", nombre: "Precios de proveedores", que: "Listas de precios de los proveedores (JCH, Steel…).", registros: 0, detalle: "Ninguna lista cargada", fecha: null, fechaEtiqueta: "de la lista", umbral: umbrales.precios, nota: "Se envían por WhatsApp al bot." }, now),
    );
  }
  for (const [provider, list] of providers) {
    const rows = list.reduce((k, s) => k + s.rows, 0);
    const last = latestSource(list);
    const w = who(loadOf(fuenteDePrecios(provider, "provider")), originAt(stockOriginKey(provider, "provider")));
    out.push(
      fuente(
        {
          id: `precios:${foldKey(provider)}`,
          grupo: "Cotizador",
          nombre: `Precios ${provider}`,
          que: `Lista de precios del proveedor ${provider}.`,
          registros: rows,
          detalle: `${plural(rows, "producto", "productos")}${list.length > 1 ? ` · ${plural(list.length, "archivo", "archivos")}` : ""}`,
          fecha: last?.lastPriceDate || null,
          fechaEtiqueta: "de la lista",
          umbral: umbrales.precios,
          ...w,
          archivo: w.archivo ?? fileLabel(last?.sourceRef),
          nota: "Se envía por WhatsApp al bot.",
        },
        now,
      ),
    );
  }

  const sup = raw.prices.suppliers;
  const supWho = who(loadOf(FUENTE.proveedores), sup.lastUpdated ? new Date(sup.lastUpdated) : null);
  out.push(
    fuente(
      {
        id: "proveedores",
        grupo: "Cotizador",
        nombre: "Proveedores",
        que: "Contactos de proveedores (empresa, contacto, teléfono, marcas) para el pedido a Patricia.",
        registros: sup.count,
        detalle: sup.count ? `${plural(sup.count, "proveedor", "proveedores")} · ${n(sup.withTerms)} con pago o entrega recordados` : "Sin proveedores",
        fecha: dayOf(supWho.cargadoAt),
        fechaEtiqueta: "última carga",
        umbral: umbrales.proveedores,
        subida: "proveedores",
        ...supWho,
      },
      now,
    ),
  );

  const contractByCustomer = new Map(raw.prices.contractItems.map((c) => [c.customer, c]));
  const custLines = raw.customers.map((c) => {
    const id = foldKey(c.name);
    const items = c.contract?.items.length ?? 0;
    const adj = contractByCustomer.get(id)?.count ?? 0;
    const suc = raw.portal.orderProfiles.sucursales.filter((s) => fold(s.razonSocial).includes(fold(c.name)) || (c.company && fold(s.razonSocial) === fold(c.company)));
    const nSuc = suc.reduce((k, s) => k + s.sucursales, 0);
    const parts = [items ? `contrato de ${plural(items, "ítem", "ítems")}` : "sin contrato"];
    if (adj) parts.push(`${plural(adj, "ajuste", "ajustes")} desde WhatsApp`);
    if (nSuc) parts.push(`${plural(nSuc, "sucursal recordada", "sucursales recordadas")}`);
    return `${c.name}: ${parts.join(", ")}`;
  });
  const contractLast = raw.prices.contractItems.reduce<string | null>((m, c) => (c.lastUpdated && (!m || c.lastUpdated > m) ? c.lastUpdated : m), null);
  out.push(
    fuente(
      {
        id: "contratos",
        grupo: "Cotizador",
        nombre: "Clientes con contrato",
        que: "Clientes con reglas propias de cotización (formato, precios de contrato y sucursales).",
        registros: raw.customers.length,
        detalle: custLines.join(" · ") || "Ninguno configurado",
        fecha: contractLast ? dayOf(contractLast) : null,
        fechaEtiqueta: "último ajuste",
        cargadoAt: contractLast ? new Date(contractLast) : null,
        soloAdministrador: true,
        nota: "Los precios de contrato se ajustan por WhatsApp; los clientes y su formato, en la configuración del sistema.",
      },
      now,
    ),
  );

  // ── Ventas ──
  const s = raw.portal.sales;
  const up = raw.salesUpload;
  out.push(
    fuente(
      {
        id: "ventas",
        grupo: "Ventas",
        nombre: "Ventas reales",
        que: "Reporte de ventas de Odoo en Excel: clientes, historial, puntaje y Match Venta.",
        registros: s.reales,
        detalle: s.reales ? `${plural(s.reales, "línea", "líneas")} · del ${fmtIso(s.desde)} al ${fmtIso(s.hasta)}` : "Nunca se cargó el reporte de Odoo",
        fecha: s.hasta,
        fechaEtiqueta: "última venta",
        umbral: umbrales.ventas,
        subida: "ventas",
        archivo: up?.fileName ?? null,
        cargadoAt: up?.createdAt ?? null,
        cargadoPor: up?.userName ?? null,
      },
      now,
    ),
  );
  if (s.demo > 0) {
    out.push(
      fuente(
        {
          id: "ventas_demo",
          grupo: "Ventas",
          nombre: "Ventas de demostración",
          que: "Ventas inventadas para probar el portal: toda cifra que las incluye lleva la etiqueta DEMO.",
          registros: s.demo,
          detalle: plural(s.demo, "venta", "ventas"),
          fecha: null,
          fechaEtiqueta: "",
          estado: "uso",
          estadoTexto: "Datos de prueba",
          soloAdministrador: true,
          nota: "Para borrarlas, contacta al administrador (las ventas reales no se tocan).",
        },
        now,
      ),
    );
  }

  // ── Empresas y clientes ──
  const c = raw.portal.companies;
  const cut = /^(\d{4})(\d{2})(\d{2})$/.exec(raw.mtcCut);
  const mtcLoad = loadOf(FUENTE.mtc);
  out.push(
    fuente(
      {
        id: "mtc",
        grupo: "Empresas y clientes",
        nombre: "Padrón del MTC",
        que: "Empresas de transporte con su flota (padrón del MTC): la base de Prospectos.",
        registros: c.mtc,
        detalle: c.mtc ? `${plural(c.mtc, "empresa", "empresas")} · ${plural(raw.portal.fleet, "vehículo", "vehículos")} · ${plural(c.clientes, "cliente", "clientes")}` : "Sin padrón",
        fecha: cut ? `${cut[1]}-${cut[2]}-${cut[3]}` : null,
        fechaEtiqueta: "corte",
        umbral: umbrales.mtc,
        soloAdministrador: true,
        cargadoAt: mtcLoad?.createdAt ?? null,
        cargadoPor: mtcLoad?.usuario ?? null,
        archivo: null,
      },
      now,
    ),
  );
  out.push(
    porUso(
      fuente(
        {
          id: "empresas_manuales",
          grupo: "Empresas y clientes",
          nombre: "Empresas fuera del padrón",
          que: "Empresas registradas a mano por los vendedores (no están en el padrón del MTC).",
          registros: c.manual,
          detalle: c.manual ? plural(c.manual, "empresa", "empresas") : "Ninguna todavía",
          fecha: dayOf(c.lastManualAt),
          fechaEtiqueta: "última alta",
        },
        now,
      ),
    ),
  );
  const su = raw.portal.sunat;
  const sunatLoad = loadOf(FUENTE.sunat);
  out.push(
    fuente(
      {
        id: "sunat",
        grupo: "Empresas y clientes",
        nombre: "Padrón de SUNAT",
        que: "Domicilio fiscal, estado y condición de cada RUC del portal, y sus locales anexos.",
        registros: su.padron,
        detalle: su.padron ? `${plural(su.padron, "RUC", "RUC")} · ${plural(su.locales, "local anexo", "locales anexos")} de ${plural(su.localesRucs, "RUC", "RUC")}` : "Sin padrón",
        fecha: su.fecha,
        fechaEtiqueta: "del archivo",
        umbral: umbrales.sunat,
        soloAdministrador: true,
        cargadoAt: sunatLoad?.createdAt ?? null,
        cargadoPor: sunatLoad?.usuario ?? null,
      },
      now,
    ),
  );
  const ct = raw.portal.contacts;
  const ctLoad = loadOf(FUENTE.contactos);
  const ctByLoad = ctLoad && (!ct.lastAt || ctLoad.createdAt.getTime() >= ct.lastAt.getTime() - 60_000);
  out.push(
    fuente(
      {
        id: "contactos",
        grupo: "Empresas y clientes",
        nombre: "Contactos de clientes",
        que: "Personas de contacto de cada empresa (nombre, cargo, correo, celular).",
        registros: ct.total,
        detalle: ct.total ? `${plural(ct.total, "contacto", "contactos")} de ${plural(ct.empresas, "empresa", "empresas")}` : "Ninguno",
        fecha: dayOf(ct.lastAt),
        fechaEtiqueta: "último cambio",
        subida: "contactos",
        cargadoAt: ctByLoad ? ctLoad.createdAt : ct.lastAt,
        cargadoPor: ctByLoad ? ctLoad.usuario : ct.lastBy !== null ? (raw.userNames.get(ct.lastBy) ?? null) : null,
        archivo: ctByLoad ? fileLabel(ctLoad.archivo) : null,
      },
      now,
    ),
  );
  const op = raw.portal.orderProfiles;
  out.push(
    porUso(
      fuente(
        {
          id: "perfiles_pedido",
          grupo: "Empresas y clientes",
          nombre: "Perfiles de pedido",
          que: "Lo que se recuerda de cada cliente para el pedido a Patricia (direcciones, contacto, flete…).",
          registros: op.total,
          detalle: op.total
            ? `${plural(op.total, "cliente", "clientes")}${op.sucursales.length ? ` · ${op.sucursales.map((x) => `${x.razonSocial || `empresa ${x.companyId}`}: ${plural(x.sucursales, "sucursal", "sucursales")}`).join(", ")}` : ""}`
            : "Se llena con cada pedido",
          fecha: dayOf(op.lastAt),
          fechaEtiqueta: "último pedido",
        },
        now,
      ),
    ),
  );

  // ── Match Venta y puntajes ──
  const mp = raw.portal.matchProducts;
  out.push(
    fuente(
      {
        id: "prioritarios",
        grupo: "Match Venta y puntajes",
        nombre: "Productos prioritarios",
        que: "Llantas del stock propio marcadas como prioridad de venta.",
        registros: mp.prioritarios,
        detalle: mp.total ? `${n(mp.prioritarios)} de ${plural(mp.total, "producto", "productos")} del stock` : "Sin productos",
        fecha: dayOf(mp.lastPrioridadAt),
        fechaEtiqueta: "último cambio",
        nota: mp.prioritarios ? null : "Se marcan en Match Venta.",
      },
      now,
    ),
  );
  const mr = raw.matchRun;
  out.push(
    fuente(
      {
        id: "match",
        grupo: "Match Venta y puntajes",
        nombre: "Match Venta",
        que: "Qué empresas encajan con cada producto prioritario (se recalcula al cargar stock o ventas).",
        registros: mr ? Math.max(1, mr.filas) : 0,
        detalle: mr ? `${plural(mr.productos, "producto", "productos")} · ${plural(mr.empresas, "empresa", "empresas")} · ${plural(mr.filas, "resultado", "resultados")}` : "Nunca se calculó",
        fecha: dayOf(mr?.runAt),
        fechaEtiqueta: "cálculo",
        umbral: umbrales.match,
        cargadoAt: mr?.runAt ?? null,
        ...(mr ? {} : { estadoTexto: FALTA_CALCULAR }),
      },
      now,
    ),
  );
  const sr = raw.scoreRun;
  out.push(
    fuente(
      {
        id: "puntajes",
        grupo: "Match Venta y puntajes",
        nombre: "Puntajes",
        que: "Puntaje de atractivo de cada empresa (Prospectos y mejores).",
        registros: sr ? Math.max(1, sr.empresas) : 0,
        detalle: sr ? plural(sr.empresas, "empresa", "empresas") : "Nunca se calculó",
        fecha: dayOf(sr?.runAt),
        fechaEtiqueta: "cálculo",
        umbral: umbrales.puntajes,
        cargadoAt: sr?.runAt ?? null,
        ...(sr ? {} : { estadoTexto: FALTA_CALCULAR }),
      },
      now,
    ),
  );

  // ── Equipo ──
  const us = raw.portal.users;
  const activos = us.reduce((k, u) => k + u.activos, 0);
  const roles = (["admin", "supervisor", "vendedor", "tecnico"] as UserRole[])
    .map((r) => {
      const k = us.find((u) => u.rol === r)?.activos ?? 0;
      return k ? `${n(k)} ${ROL_PLURAL[r][k === 1 ? 0 : 1]}` : "";
    })
    .filter(Boolean);
  const inactivos = us.reduce((k, u) => k + u.inactivos, 0);
  out.push(
    fuente(
      {
        id: "usuarios",
        grupo: "Equipo",
        nombre: "Usuarios y roles",
        que: "Quién entra al portal y al bot, y con qué rol.",
        registros: activos,
        detalle: activos ? `${roles.join(", ")}${us.some((u) => u.rol === "supervisor" && u.activos) ? "" : " · sin supervisor"}${inactivos ? ` · ${n(inactivos)} inactivos` : ""}` : "Ninguno",
        fecha: null,
        fechaEtiqueta: "",
        soloAdministrador: true,
        nota: "Altas, bajas y roles: el administrador.",
      },
      now,
    ),
  );
  return out;
}

/** Cuántas fuentes hay en cada estado. */
export function countByEstado(list: FuenteDatos[]): Record<EstadoDatos, number> {
  const out: Record<EstadoDatos, number> = { al_dia: 0, desactualizado: 0, falta: 0, uso: 0 };
  for (const f of list) out[f.estado]++;
  return out;
}

export interface LoadInventoryOptions {
  customers: CustomerProfile[];
  umbrales: Umbrales;
  mtcCut: string;
  now?: Date;
}

/** Lee los dos stores (solo agregados) y arma el inventario. */
export async function loadInventory(prices: PriceStore, portal: PortalStore, opts: LoadInventoryOptions): Promise<FuenteDatos[]> {
  const [summary, counts, loads, uploads, matchRun, scoreRun, users] = await Promise.all([
    prices.dataSummary(),
    portal.dataCounts(),
    portal.lastDataLoads(),
    portal.listSalesUploads(1),
    portal.latestMatchRun(),
    portal.latestScoreRun(),
    portal.listUsers(),
  ]);
  return buildInventory(
    {
      prices: summary,
      portal: counts,
      loads,
      salesUpload: uploads[0] ?? null,
      matchRun,
      scoreRun,
      customers: opts.customers,
      userNames: new Map(users.map((u) => [u.id, u.nombre])),
      mtcCut: opts.mtcCut,
    },
    opts.umbrales,
    opts.now ?? new Date(),
  );
}
