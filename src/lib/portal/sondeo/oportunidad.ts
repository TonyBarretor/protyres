/**
 * Corrida P — "Oportunidad sugerida" de la ficha (con las preguntas clave del sondeo respondidas):
 *  - qué ofrecer del stock propio: los productos con disponible cuya medida calza con las medidas confirmadas, y los que
 *    sirven como migración (regla de Match Venta: mismo aro, diámetro y ancho dentro de la tolerancia; se marcan así);
 *    los prioritarios de Match Venta primero. No cambia la lógica de Match Venta: usa sus funciones.
 *  - cuánto vale la cuenta al año: llantas al año declaradas × precio de referencia de esas medidas (lo que se vendió de
 *    cada medida en los últimos 12 meses, del cuartil bajo al alto), como rango y con la etiqueta de estimación.
 *  - el argumento según las reglas de config/sondeo.json `argumentos` (si / opcion / proveedorGanado). "Ya le ganamos
 *    clientes a ese proveedor" = otra empresa que es cliente nuestro nombró el mismo proveedor en su sondeo.
 *  - el texto para cotizar con el bot (cliente, producto y medida listos).
 * Las funciones de cálculo son puras; `cargarOportunidad` lee lo que necesitan (una consulta por cosa, sin N+1).
 */
import { fold } from "../../tyre/brands";
import { sizeCore } from "../../tyre/spec";
import { loadPortalConfig } from "../config";
import type { MatchConfig } from "../match/config";
import { loadMatchStock } from "../match/recalc";
import { canonicalSize, equivalencesFor } from "../match/sizes";
import { productLabel, productName, type MatchStockProduct, type OwnStockSource } from "../match/stock";
import { saleActive } from "../store/shared";
import type { Company, PortalStore, Sale, SondeoPregunta, SondeoRespuesta, SondeoValor } from "../store/types";
import { quoteText } from "../ui/match";
import { loadSondeoConfig, type ArgumentoRegla, type SondeoConfig } from "./config";
import { CLAVES, sondeoConfirmado, type SondeoConfirmado, type SondeoEstado } from "./estado";

// ── qué ofrecer ──

export interface OfertaItem {
  code: string;
  /** "295/80R22.5 Fenixway Flama 66". */
  etiqueta: string;
  nombre: string;
  medida: string;
  disponible: number;
  /** Prioritario en Match Venta. */
  prioritario: boolean;
  /** La medida confirmada desde la que migraría (null: calza exacto). */
  migracionDesde: string | null;
}

const sizeKey = (s: string) => sizeCore(canonicalSize(s) ?? s.trim().toUpperCase());

/**
 * Productos del stock con disponible que calzan con las medidas confirmadas (exacto) o que sirven como migración desde
 * alguna de ellas. Orden: prioritarios, exactos antes que migraciones, más disponible.
 */
export function ofertaStock(medidas: string[], stock: MatchStockProduct[], prioritarios: ReadonlySet<string>, cfg: Pick<MatchConfig, "perfilConvencional" | "migracion" | "equivalencias">): OfertaItem[] {
  const keys = new Map(medidas.map((m) => [sizeKey(m), m]));
  if (!keys.size) return [];
  const out: OfertaItem[] = [];
  for (const s of stock) {
    if (s.available <= 0 || !s.size) continue;
    const k = sizeKey(s.size);
    let desde: string | null = null;
    if (!keys.has(k)) {
      // migración: la tabla de la config si la medida del producto la tiene; si no, la misma regla sobre las confirmadas
      const conf = cfg.equivalencias[canonicalSize(s.size) ?? s.size]?.migracion ?? [];
      const rule = equivalencesFor(s.size, medidas, cfg).migracion;
      const hit = [...conf, ...rule].find((e) => keys.has(sizeKey(e.desde)));
      if (!hit) continue;
      desde = keys.get(sizeKey(hit.desde)) ?? hit.desde;
    }
    out.push({ code: s.code, etiqueta: productLabel(s), nombre: productName(s), medida: s.sizeDisplay || s.size, disponible: s.available, prioritario: prioritarios.has(s.code), migracionDesde: desde });
  }
  return out.sort((a, b) => Number(b.prioritario) - Number(a.prioritario) || Number(!!a.migracionDesde) - Number(!!b.migracionDesde) || b.disponible - a.disponible || a.etiqueta.localeCompare(b.etiqueta));
}

// ── cuánto vale la cuenta ──

export interface PrecioMedida {
  medida: string;
  /** Precio por llanta en soles (cuartil bajo y alto de lo vendido). */
  min: number;
  max: number;
  ventas: number;
}

const quantile = (sorted: number[], q: number) => {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
};

/** Precio de referencia de una medida: lo vendido en los últimos 12 meses (S/ por llanta, sin notas de crédito). */
export function precioReferencia(medida: string, ventas: Pick<Sale, "fecha" | "precioUnitario" | "cantidad" | "isDemo" | "detalle">[], now: Date): PrecioMedida | null {
  const desde = new Date(now.getTime() - 365 * 86_400_000).toISOString().slice(0, 10);
  const precios = ventas
    .filter((s) => !s.isDemo && saleActive(s as Sale) && s.fecha >= desde && s.cantidad > 0 && (s.precioUnitario ?? 0) > 0)
    .map((s) => s.precioUnitario as number)
    .sort((a, b) => a - b);
  if (!precios.length) return null;
  const few = precios.length < 4;
  return { medida, min: few ? precios[0] : quantile(precios, 0.25), max: few ? precios[precios.length - 1] : quantile(precios, 0.75), ventas: precios.length };
}

export interface ValorCuenta {
  llantasAnio: number;
  min: number;
  max: number;
  /** "S/ 216,000 a S/ 264,000 al año". */
  texto: string;
  /** De dónde sale el precio, por medida. */
  explicacion: string;
  /** Medidas confirmadas sin precio de referencia (no entran en el cálculo). */
  sinPrecio: string[];
}

const soles = (n: number) => `S/ ${Math.round(n).toLocaleString("es-PE")}`;
const redondo = (n: number) => (n >= 10_000 ? Math.round(n / 1000) * 1000 : n >= 1000 ? Math.round(n / 100) * 100 : Math.round(n));

/**
 * Llantas al año × precio de referencia. Con unidades por medida, el precio se pondera por ellas; sin unidades, todas
 * pesan igual. null si no hay llantas al año o ninguna medida tiene precio.
 */
export function valorCuenta(llantasAnio: number | null, medidas: SondeoConfirmado["medidas"], precios: (PrecioMedida | null)[]): ValorCuenta | null {
  if (!llantasAnio || llantasAnio <= 0) return null;
  const by = new Map(precios.filter((p): p is PrecioMedida => !!p).map((p) => [p.medida, p]));
  const con = medidas.filter((m) => by.has(m.medida));
  if (!con.length) return null;
  const peso = (m: (typeof medidas)[number]) => (con.every((x) => x.unidades) ? (m.unidades ?? 0) : 1);
  const total = con.reduce((n, m) => n + peso(m), 0) || 1;
  const pMin = con.reduce((n, m) => n + by.get(m.medida)!.min * peso(m), 0) / total;
  const pMax = con.reduce((n, m) => n + by.get(m.medida)!.max * peso(m), 0) / total;
  const min = redondo(llantasAnio * pMin);
  const max = redondo(llantasAnio * pMax);
  return {
    llantasAnio,
    min,
    max,
    texto: min === max ? `${soles(min)} al año` : `${soles(min)} a ${soles(max)} al año`,
    explicacion: `${llantasAnio.toLocaleString("es-PE")} llantas al año (lo que dijeron) × precio de referencia: ${con
      .map((m) => {
        const p = by.get(m.medida)!;
        return `${m.medida} ${p.min === p.max ? soles(p.min) : `${soles(p.min)} a ${soles(p.max)}`} por llanta (${p.ventas} ${p.ventas === 1 ? "venta" : "ventas"} nuestras en 12 meses)`;
      })
      .join("; ")}.`,
    sinPrecio: medidas.filter((m) => !by.has(m.medida)).map((m) => m.medida),
  };
}

// ── argumento ──

/** Nombre de proveedor comparable: sin tildes, mayúsculas, signos ni la forma societaria ("Llantas JCH S.A.C." = "llantas jch"). */
export function normProveedor(s: string): string {
  return fold(s)
    .toLowerCase()
    .replace(/\b(s\.?\s?a\.?\s?c\.?|s\.?\s?a\.?\s?a\.?|e\.?\s?i\.?\s?r\.?\s?l\.?|s\.?\s?r\.?\s?l\.?|s\.?\s?a\.?)(?=\s|$)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function mismoProveedor(a: string, b: string): boolean {
  const x = normProveedor(a);
  const y = normProveedor(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [corto, largo] = x.length <= y.length ? [x, y] : [y, x];
  return corto.length >= 4 && ` ${largo} `.includes(` ${corto} `);
}

/** Clientes nuestros (otras empresas con esCliente) que nombraron ese proveedor en su sondeo. */
export function clientesGanados(
  companyId: number,
  proveedor: string | null,
  preguntas: Pick<SondeoPregunta, "id" | "clave">[],
  respuestasTodas: Pick<SondeoRespuesta, "companyId" | "preguntaId" | "valor">[],
  empresas: Pick<Company, "id" | "razonSocial" | "esCliente">[],
): string[] {
  if (!proveedor?.trim()) return [];
  const ids = new Set(preguntas.filter((p) => p.clave === CLAVES.proveedor).map((p) => p.id));
  const by = new Map(empresas.map((c) => [c.id, c]));
  const out = new Set<string>();
  for (const r of respuestasTodas) {
    if (r.companyId === companyId || !ids.has(r.preguntaId) || r.valor.tipo !== "texto") continue;
    const c = by.get(r.companyId);
    if (c?.esCliente && mismoProveedor(r.valor.texto, proveedor)) out.add(c.razonSocial);
  }
  return [...out].sort();
}

export interface Argumento {
  id: string;
  texto: string;
}

function cumple(regla: ArgumentoRegla, v: SondeoValor | undefined, ganados: string[]): boolean {
  if (!v) return false;
  if (regla.proveedorGanado) return v.tipo === "texto" && ganados.length > 0;
  if (regla.si !== undefined) return v.tipo === "si_no" && v.si === regla.si;
  if (regla.opcion) {
    const ops = new Set(regla.opcion.map((o) => o.toLowerCase()));
    if (v.tipo === "opcion") return ops.has(v.opcion.toLowerCase());
    if (v.tipo === "opciones") return v.opciones.some((o) => ops.has(o.toLowerCase()));
  }
  return false;
}

/** Los argumentos que aplican según las respuestas vigentes (en el orden de la config). */
export function argumentosSugeridos(reglas: ArgumentoRegla[], preguntas: Pick<SondeoPregunta, "id" | "clave">[], respuestas: Pick<SondeoRespuesta, "preguntaId" | "valor">[], ganados: string[]): Argumento[] {
  const byClave = new Map<string, SondeoValor>();
  const clave = new Map(preguntas.map((p) => [p.id, p.clave]));
  for (const r of respuestas) {
    const k = clave.get(r.preguntaId);
    if (k && !byClave.has(k)) byClave.set(k, r.valor);
  }
  const out: Argumento[] = [];
  for (const regla of reglas) {
    const v = byClave.get(regla.clave);
    if (!cumple(regla, v, ganados)) continue;
    const proveedor = v?.tipo === "texto" ? v.texto : "";
    const clientes = ganados.length > 3 ? `${ganados.slice(0, 3).join(", ")} y ${ganados.length - 3} más` : ganados.join(", ");
    out.push({ id: regla.id, texto: regla.texto.replace("{proveedor}", proveedor).replace("{clientes}", clientes) });
  }
  return out;
}

// ── la oportunidad ──

export interface Oportunidad {
  oferta: OfertaItem[];
  valor: ValorCuenta | null;
  argumentos: Argumento[];
  /** Texto para el bot ("Fenixway Flama 66 295/80R22.5 x24 para EMPRESA RUC …"); null si no hay qué ofrecer. */
  cotizarTexto: string | null;
  /** Medidas confirmadas. */
  medidas: string[];
}

export interface OportunidadDeps {
  /** Stock propio vivo (la página pasa ownStockSource()); null: la foto del último cálculo de Match Venta. */
  prices?: OwnStockSource | null;
  matchCfg?: MatchConfig;
  sondeoCfg?: SondeoConfig;
  now?: Date;
  /** Respuestas vigentes de todas las empresas, si quien llama ya las leyó (si no, se leen aquí cuando hace falta). */
  respuestasTodas?: SondeoRespuesta[];
}

/**
 * Lo que muestra el bloque (null si faltan preguntas clave: la ficha dice cuáles). Lee el stock, los productos de Match
 * Venta, las ventas de esas medidas (una consulta por medida confirmada, hasta 6), las respuestas de proveedor de las
 * demás empresas y esas empresas (una consulta cada una).
 */
export async function cargarOportunidad(
  store: PortalStore,
  company: Pick<Company, "id" | "razonSocial" | "ruc">,
  sondeo: { preguntas: SondeoPregunta[]; respuestas: SondeoRespuesta[]; estado: Pick<SondeoEstado, "clavesCompletas"> },
  deps: OportunidadDeps = {},
): Promise<Oportunidad | null> {
  if (!sondeo.estado.clavesCompletas) return null;
  const now = deps.now ?? new Date();
  const matchCfg = deps.matchCfg ?? loadPortalConfig().match;
  const sondeoCfg = deps.sondeoCfg ?? loadSondeoConfig();
  const conf = sondeoConfirmado(sondeo.preguntas, sondeo.respuestas);
  const medidas = conf.medidas.map((m) => m.medida).slice(0, 6);
  const proveedorIds = sondeo.preguntas.filter((p) => p.clave === CLAVES.proveedor).map((p) => p.id);
  const [{ stock }, productos, ventasPorMedida, respuestasTodas] = await Promise.all([
    loadMatchStock({ store, prices: deps.prices ?? null, cfg: matchCfg }).catch(() => ({ stock: [] as MatchStockProduct[] })),
    store.listMatchProducts().catch(() => []),
    Promise.all(medidas.map((m) => store.querySales({ medida: m, tipoLinea: ["neumatico"], limit: 400 }))),
    deps.respuestasTodas ? Promise.resolve(deps.respuestasTodas) : conf.proveedor && proveedorIds.length ? store.listSondeoRespuestasFor() : Promise.resolve([] as SondeoRespuesta[]),
  ]);
  const otras = [...new Set(respuestasTodas.filter((r) => r.companyId !== company.id && proveedorIds.includes(r.preguntaId)).map((r) => r.companyId))];
  const empresas = otras.length ? await store.getCompaniesByIds(otras) : [];
  const ganados = clientesGanados(company.id, conf.proveedor, sondeo.preguntas, respuestasTodas, empresas);
  const oferta = ofertaStock(medidas, stock, new Set(productos.filter((p) => p.prioridad).map((p) => p.code)), matchCfg);
  const valor = valorCuenta(
    conf.llantasAnio,
    conf.medidas,
    medidas.map((m, i) => precioReferencia(m, ventasPorMedida[i] ?? [], now)),
  );
  const top = oferta[0];
  const porMes = conf.llantasAnio ? Math.round(conf.llantasAnio / 12) : null;
  return {
    oferta,
    valor,
    argumentos: argumentosSugeridos(sondeoCfg.argumentos, sondeo.preguntas, sondeo.respuestas, ganados),
    cotizarTexto: top ? quoteText({ nombre: top.nombre, medida: top.medida, disponible: top.disponible }, { razonSocial: company.razonSocial, ruc: company.ruc, podriaLlevar: porMes }) : null,
    medidas,
  };
}
