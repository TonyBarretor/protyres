/**
 * Corrida P, gestión — tablero de los pasos 1 (centro de compra) y 2 (sondeo). Puro: recibe lo leído en una pasada
 * (centro-load.ts) y arma las cifras.
 *
 * De las empresas asignadas (con dueño) que pasan el filtro de tipo de cliente, cuántas tienen cada paso:
 *   oficina visitada · centro de compra ubicado · decisor identificado · sondeo con las claves · sondeo completo.
 * Cada paso se mide por separado (como avance.ts: una empresa puede tener el decisor sin haber visitado la oficina).
 *
 * Cuándo se logró cada paso (para contarlo en su semana), la mejor aproximación con lo que guarda el store:
 *  - Oficina visitada: la primera actividad "visita_lugar" en un lugar que no es centro; si no hay, el `visitadoAt` (la
 *    última visita) de esos lugares.
 *  - Centro ubicado: la primera actividad "centro" (marcado como principal) de un lugar que hoy es centro; si no hay, la
 *    creación del lugar (un lugar que se volvió centro editándolo, sin marcarlo principal, queda con su fecha de creación).
 *  - Decisor: la primera actividad "decisor"; si no hay, la última edición (o la creación) de la persona con papel
 *    "Decide".
 *  - Claves / completo: la respuesta vigente más nueva entre las que cuentan (cuando se completó el último dato; si
 *    después se corrigió una, la fecha avanza a la corrección).
 * El estado (tiene o no tiene) es el de hoy; las semanas cuentan los logros nuevos de cada semana.
 *
 * Relación con el resultado (últimos 12 meses): cotizada = actividad "cotizacion" o una oportunidad con cotización
 * enlazada actualizada en la ventana; con pedido = una orden de compra registrada en la ventana. Es una correlación con el
 * estado de hoy, no una causa. Con menos de MUESTRA_MINIMA empresas en un grupo: "muestra insuficiente".
 *
 * Proveedores de la competencia: respuestas vigentes a "¿A quién le compran?" agrupadas sin tildes, mayúsculas, signos ni
 * sufijos societarios (S.A.C., SAC, E.I.R.L., S.R.L., S.A., …); y "Marcas que usan" por marca. Llantas al año: la
 * respuesta de volumen de esa empresa (al mes × 12); sin respuesta, se cuenta aparte como "sin dato".
 */
import { fold, normalizeBrand } from "../../tyre/brands";
import { ACT_QUOTE } from "../quotes/link";
import type { Activity, CentroResumen, Company, CompanyPlace, Contact, Opportunity, PortalUser, PurchaseOrderSummary, SondeoPregunta, SondeoRespuesta, TipoCliente } from "../store/types";
import { CLAVES, juegoDe, llantasAlAnio, sondeoEstado } from "../sondeo/estado";
import type { Week } from "./period";

export const PASOS = ["oficina", "centro", "decisor", "claves", "completo"] as const;
export type Paso = (typeof PASOS)[number];

export const PASO_LABEL: Record<Paso, string> = {
  oficina: "Oficina visitada",
  centro: "Centro de compra ubicado",
  decisor: "Decisor identificado",
  claves: "Sondeo con las claves",
  completo: "Sondeo completo",
};

/** Etiquetas cortas (columnas a 390 px). */
export const PASO_CORTO: Record<Paso, string> = {
  oficina: "Oficina",
  centro: "Centro",
  decisor: "Decisor",
  claves: "Claves",
  completo: "Completo",
};

export const MUESTRA_MINIMA = 5;

export interface EmpresaPasos {
  companyId: number;
  ownerUserId: number | null;
  tipo: TipoCliente;
  /** null: no tiene el paso. Fecha: lo tiene (desde esa fecha aproximada). */
  hitos: Record<Paso, Date | null>;
  cotizada: boolean;
  conPedido: boolean;
}

const minDate = (ds: (Date | null | undefined)[]) => ds.reduce<Date | null>((m, d) => (d && (!m || d < m) ? d : m), null);
const maxDate = (ds: (Date | null | undefined)[]) => ds.reduce<Date | null>((m, d) => (d && (!m || d > m) ? d : m), null);

export interface PasosInput {
  companies: Pick<Company, "id" | "ownerUserId">[];
  tipos: Map<number, TipoCliente>;
  places: CompanyPlace[];
  contacts: Contact[];
  /** centroResumen de esas empresas (decide si hay decisor, igual que avance.ts). */
  resumen: CentroResumen[];
  preguntas: SondeoPregunta[];
  /** Respuestas vigentes. */
  respuestas: SondeoRespuesta[];
  activities: Pick<Activity, "companyId" | "tipo" | "data" | "occurredAt">[];
  opportunities: Pick<Opportunity, "companyId" | "quoteNumber" | "updatedAt">[];
  orders: Pick<PurchaseOrderSummary, "companyId" | "createdAt">[];
  /** Inicio de la ventana de la relación con el resultado (12 meses). */
  since: Date;
}

function groupBy<T>(list: readonly T[], key: (x: T) => number): Map<number, T[]> {
  const m = new Map<number, T[]>();
  for (const x of list) {
    const k = key(x);
    const arr = m.get(k);
    if (arr) arr.push(x);
    else m.set(k, [x]);
  }
  return m;
}

const evento = (a: Pick<Activity, "data">) => (a.data && typeof a.data.evento === "string" ? a.data.evento : null);
const lugarIdOf = (a: Pick<Activity, "data">) => (a.data && typeof a.data.lugarId === "number" ? a.data.lugarId : null);

/** Los pasos de cada empresa (con su fecha aproximada) y si se cotizó o tuvo pedido en la ventana. */
export function pasosPorEmpresa(input: PasosInput): EmpresaPasos[] {
  const places = groupBy(input.places, (p) => p.companyId);
  const contacts = groupBy(input.contacts, (c) => c.companyId);
  const resp = groupBy(input.respuestas, (r) => r.companyId);
  const acts = groupBy(input.activities, (a) => a.companyId);
  const resumen = new Map(input.resumen.map((r) => [r.companyId, r]));
  const cotizadas = new Set<number>();
  for (const a of input.activities) if (a.tipo === ACT_QUOTE && a.occurredAt >= input.since) cotizadas.add(a.companyId);
  for (const o of input.opportunities) if (o.quoteNumber && o.updatedAt >= input.since) cotizadas.add(o.companyId);
  const pedidos = new Set(input.orders.filter((o) => o.createdAt >= input.since).map((o) => o.companyId));

  return input.companies.map((c) => {
    const tipo = input.tipos.get(c.id) ?? "sin_clasificar";
    const ps = places.get(c.id) ?? [];
    const as = acts.get(c.id) ?? [];
    const noCentro = new Set(ps.filter((p) => !p.esCentro).map((p) => p.id));
    const centros = ps.filter((p) => p.esCentro);
    const centroIds = new Set(centros.map((p) => p.id));

    let oficina: Date | null = null;
    if (ps.some((p) => !p.esCentro && p.visitadoAt)) {
      oficina = minDate(as.filter((a) => evento(a) === "visita_lugar" && noCentro.has(lugarIdOf(a) ?? -1)).map((a) => a.occurredAt));
      oficina ??= minDate(ps.filter((p) => !p.esCentro).map((p) => p.visitadoAt));
    }

    let centro: Date | null = null;
    if (centros.length) {
      centro = minDate(as.filter((a) => evento(a) === "centro" && centroIds.has(lugarIdOf(a) ?? -1)).map((a) => a.occurredAt));
      centro ??= minDate(centros.map((p) => p.createdAt));
    }

    let decisor: Date | null = null;
    if (resumen.get(c.id)?.decisor) {
      decisor = minDate(as.filter((a) => evento(a) === "decisor").map((a) => a.occurredAt));
      decisor ??= minDate((contacts.get(c.id) ?? []).filter((p) => p.decisorPrincipal || p.papeles?.includes("decide")).map((p) => p.updatedAt));
    }

    const rs = resp.get(c.id) ?? [];
    const estado = sondeoEstado(input.preguntas, rs, juegoDe(tipo));
    const fechaDe = (items: typeof estado.items) => maxDate(items.map((i) => i.respuesta?.createdAt));
    const claves = estado.claves > 0 && estado.clavesCompletas ? fechaDe(estado.items.filter((i) => i.pregunta.esClave)) : null;
    const completo = estado.completo ? fechaDe(estado.items) : null;

    return { companyId: c.id, ownerUserId: c.ownerUserId, tipo, hitos: { oficina, centro, decisor, claves, completo }, cotizada: cotizadas.has(c.id), conPedido: pedidos.has(c.id) };
  });
}

export type ConteoPasos = Record<Paso, number>;

const ceros = (): ConteoPasos => ({ oficina: 0, centro: 0, decisor: 0, claves: 0, completo: 0 });

export function contarPasos(rows: readonly EmpresaPasos[]): ConteoPasos {
  const out = ceros();
  for (const r of rows) for (const p of PASOS) if (r.hitos[p]) out[p]++;
  return out;
}

export interface FilaVendedor {
  userId: number;
  nombre: string;
  empresas: number;
  pasos: ConteoPasos;
}

/** Una fila por vendedor con empresas asignadas (los usuarios inactivos o desconocidos salen con su nombre o "#id"). */
export function porVendedor(rows: readonly EmpresaPasos[], users: readonly Pick<PortalUser, "id" | "nombre">[]): FilaVendedor[] {
  const by = groupBy(
    rows.filter((r) => r.ownerUserId !== null),
    (r) => r.ownerUserId!,
  );
  const name = new Map(users.map((u) => [u.id, u.nombre]));
  return [...by.entries()]
    .map(([userId, rs]) => ({ userId, nombre: name.get(userId) ?? `Usuario #${userId}`, empresas: rs.length, pasos: contarPasos(rs) }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, "es") || a.userId - b.userId);
}

export interface FilaSemana {
  start: string;
  end: string;
  /** Empresas que lograron cada paso en esa semana. */
  pasos: ConteoPasos;
}

/** Logros nuevos por semana (lunes–domingo en Lima, las semanas del tablero). */
export function porSemana(rows: readonly EmpresaPasos[], weeks: readonly Week[]): FilaSemana[] {
  const out = weeks.map((w) => ({ start: w.start, end: w.end, pasos: ceros() }));
  for (const r of rows)
    for (const p of PASOS) {
      const d = r.hitos[p];
      if (!d) continue;
      const i = weeks.findIndex((w) => d >= w.from && d < w.to);
      if (i >= 0) out[i].pasos[p]++;
    }
  return out;
}

export interface Tasa {
  n: number;
  /** null: muestra insuficiente (menos de MUESTRA_MINIMA empresas). */
  pct: number | null;
  /** Cuántas cumplen. */
  si: number;
}

export interface GrupoResultado {
  id: "con_decisor" | "sin_decisor" | "con_claves" | "sin_claves";
  label: string;
  empresas: number;
  cotizacion: Tasa;
  pedido: Tasa;
}

function tasa(rows: readonly EmpresaPasos[], f: (r: EmpresaPasos) => boolean, min: number): Tasa {
  const si = rows.filter(f).length;
  return { n: rows.length, si, pct: rows.length >= min ? Math.round((si / rows.length) * 100) : null };
}

/** Tasa de cotización y de pedido con y sin decisor, y con y sin las claves del sondeo. */
export function relacionResultado(rows: readonly EmpresaPasos[], min = MUESTRA_MINIMA): GrupoResultado[] {
  const grupos: [GrupoResultado["id"], string, (r: EmpresaPasos) => boolean][] = [
    ["con_decisor", "Con decisor identificado", (r) => !!r.hitos.decisor],
    ["sin_decisor", "Sin decisor", (r) => !r.hitos.decisor],
    ["con_claves", "Con las claves del sondeo", (r) => !!r.hitos.claves],
    ["sin_claves", "Sin las claves del sondeo", (r) => !r.hitos.claves],
  ];
  return grupos.map(([id, label, f]) => {
    const g = rows.filter(f);
    return { id, label, empresas: g.length, cotizacion: tasa(g, (r) => r.cotizada, min), pedido: tasa(g, (r) => r.conPedido, min) };
  });
}

// ── proveedores de la competencia ──

/** Sufijos societarios que se quitan del final (de una palabra o letra por letra: "S.A.C." queda "s a c"). */
const SUFIJOS: string[][] = [
  ["sac"],
  ["saa"],
  ["sa"],
  ["srl"],
  ["eirl"],
  ["ltda"],
  ["s", "a", "c"],
  ["s", "a", "a"],
  ["s", "r", "l"],
  ["e", "i", "r", "l"],
  ["s", "a"],
  ["sociedad", "anonima", "cerrada"],
  ["sociedad", "anonima"],
  ["sociedad", "comercial", "de", "responsabilidad", "limitada"],
];

/** Clave para agrupar un proveedor escrito de varias formas ("Llantas Perú S.A.C." = "LLANTAS PERU SAC" = "llantas peru"). */
export function proveedorKey(texto: string): string {
  let w = fold(texto).split(" ").filter(Boolean);
  for (let changed = true; changed; ) {
    changed = false;
    for (const suf of SUFIJOS)
      if (w.length > suf.length && suf.every((x, i) => w[w.length - suf.length + i] === x)) {
        w = w.slice(0, w.length - suf.length);
        changed = true;
      }
  }
  return w.join(" ");
}

/** Varios proveedores en una respuesta ("Llantas Perú, Neumáticos del Sur / Goodyear"): coma, punto y coma o barra. */
export function proveedoresDe(texto: string): string[] {
  return texto
    .split(/[,;/]+/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => proveedorKey(s));
}

export interface FilaCompetencia {
  key: string;
  /** La forma de escribirlo más usada. */
  nombre: string;
  /** Otras formas en que se escribió. */
  variantes: string[];
  empresas: number;
  /** Llantas al año de las empresas con dato. */
  llantasAnio: number;
  /** Empresas sin respuesta de volumen. */
  sinDato: number;
}

export interface Competencia {
  proveedores: FilaCompetencia[];
  marcas: FilaCompetencia[];
  /** Empresas con respuesta a cada pregunta. */
  empresasProveedor: number;
  empresasMarcas: number;
}

/** Agrupado de "a quién le compran" y "marcas que usan" de esas empresas, con sus llantas al año. */
export function competencia(companyIds: readonly number[], preguntas: readonly SondeoPregunta[], respuestas: readonly SondeoRespuesta[]): Competencia {
  const ids = new Set(companyIds);
  const byId = new Map(preguntas.map((p) => [p.id, p]));
  const volumen = new Map<number, number>();
  const prov = new Map<number, string[]>();
  const marcas = new Map<number, string[]>();
  for (const r of respuestas) {
    if (!ids.has(r.companyId)) continue;
    const p = byId.get(r.preguntaId);
    if (!p) continue;
    if ((p.clave === CLAVES.volumen || p.clave === CLAVES.volumenMes) && !volumen.has(r.companyId)) {
      const n = llantasAlAnio(r.valor, p);
      if (n !== null) volumen.set(r.companyId, n);
    } else if (p.clave === CLAVES.proveedor && r.valor.tipo === "texto") prov.set(r.companyId, proveedoresDe(r.valor.texto));
    else if (p.clave === CLAVES.marcas && r.valor.tipo === "marca") marcas.set(r.companyId, r.valor.marcas.map((m) => m.trim()).filter(Boolean));
  }
  const agrupar = (src: Map<number, string[]>, keyOf: (s: string) => string): FilaCompetencia[] => {
    const acc = new Map<string, { formas: Map<string, number>; empresas: Set<number> }>();
    for (const [companyId, list] of src)
      for (const s of list) {
        const k = keyOf(s);
        if (!k) continue;
        const a = acc.get(k) ?? { formas: new Map<string, number>(), empresas: new Set<number>() };
        a.formas.set(s, (a.formas.get(s) ?? 0) + 1);
        a.empresas.add(companyId);
        acc.set(k, a);
      }
    return [...acc.entries()]
      .map(([key, a]) => {
        const formas = [...a.formas.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0], "es"));
        const emp = [...a.empresas];
        return {
          key,
          nombre: formas[0][0],
          variantes: formas.slice(1).map((f) => f[0]),
          empresas: emp.length,
          llantasAnio: emp.reduce((s, id) => s + (volumen.get(id) ?? 0), 0),
          sinDato: emp.filter((id) => !volumen.has(id)).length,
        };
      })
      .sort((x, y) => y.empresas - x.empresas || y.llantasAnio - x.llantasAnio || x.nombre.localeCompare(y.nombre, "es"));
  };
  const marcaKey = (s: string) => fold(normalizeBrand(s));
  const marcasNorm = new Map([...marcas.entries()].map(([id, l]) => [id, l.map((m) => normalizeBrand(m))]));
  return {
    proveedores: agrupar(prov, proveedorKey),
    marcas: agrupar(marcasNorm, marcaKey),
    empresasProveedor: [...prov.values()].filter((l) => l.length).length,
    empresasMarcas: [...marcas.values()].filter((l) => l.length).length,
  };
}
