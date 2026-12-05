/**
 * Carga de stock propio (decisión del 04/12, tras la corrida O): un PDF de stock propio nuevo REEMPLAZA TODO el stock
 * propio. Lo que el PDF no trae queda en 0: la fila del producto se conserva (código, descripción, su id estable entre
 * cargas y lo que cuelga de él), solo cambian el stock, los almacenes, la reserva y la fecha. Las listas de proveedores no
 * se tocan (solo filas kind "stock" del mismo proveedor).
 *
 * Seguro contra PDF parciales: si el PDF trae menos de `datos.stockParcialMinPct` (70%) de los productos que hoy tienen
 * stock, no se reemplaza solo; quien carga elige «Reemplazar todo» o «Solo actualizar los que trae» (bot y /portal/datos).
 * Sin nadie a quien preguntar (Drive, terminal) se actualizan solo los que trae y queda el aviso.
 *
 * Antes de esto cada carga reemplazaba solo las filas de su mismo archivo y los productos de PDF anteriores seguían
 * contando como stock (en producción, 23 productos de los PDF del 05/10 y del 17/11).
 */
import type { PriceRow } from "../ingest/types";
import { withoutReserve } from "../ingest/stock-warehouses";
import { fold } from "../tyre/brands";
import type { PriceStore } from "./types";

export type StockLoadMode = "todo" | "solo";

export const DEFAULT_STOCK_PARTIAL_MIN_PCT = 70;

/** Unidades de una fila de stock (la suma de los almacenes si los trae). */
export function stockUnitsOf(r: Pick<PriceRow, "stock" | "stockByWarehouse">): number {
  const by = Object.values(r.stockByWarehouse ?? {});
  return Math.max(r.stock ?? 0, by.reduce((k, q) => k + (q > 0 ? q : 0), 0));
}

export function hasStock(r: Pick<PriceRow, "stock" | "stockByWarehouse">): boolean {
  return stockUnitsOf(r) > 0;
}

export interface StockLoadPlan {
  provider: string;
  /** Las filas del PDF. */
  rows: PriceRow[];
  /** Fecha del stock del PDF (la más reciente de sus filas). */
  fecha: string;
  sourceRef: string;
  /** Productos del PDF que ya estaban (con o sin stock). */
  actualizados: number;
  /** Productos del PDF que no estaban. */
  nuevos: number;
  /** Productos que hoy tienen stock. */
  conStockHoy: number;
  /** De esos, cuántos trae el PDF. */
  trae: number;
  /** trae / conStockHoy, en % (100 sin stock hoy). */
  pct: number;
  minPct: number;
  /** Trae menos de minPct: no se reemplaza solo, se pregunta. */
  parcial: boolean;
  /** Con «Reemplazar todo»: los que hoy tienen stock y quedarían en 0 (los de más unidades primero, con sus unidades de hoy). */
  enCeroTodo: PriceRow[];
  /** Con «Solo actualizar»: los que hoy tienen stock y el PDF trae en 0. */
  enCeroSolo: PriceRow[];
  /** Filas de hoy que «Reemplazar todo» pone en 0 (no vienen en el PDF y tienen stock). */
  aCero: PriceRow[];
}

const byUnitsDesc = (a: PriceRow, b: PriceRow) => stockUnitsOf(b) - stockUnitsOf(a) || (a.code ?? a.id).localeCompare(b.code ?? b.id);

/** Lo que haría la carga, sin guardar nada. `current`: las filas de stock de hoy (se filtran las del mismo proveedor). */
export function planOwnStockLoad(current: PriceRow[], rows: PriceRow[], opts: { minPct?: number } = {}): StockLoadPlan {
  const provider = rows[0]?.provider ?? "";
  const minPct = opts.minPct ?? DEFAULT_STOCK_PARTIAL_MIN_PCT;
  const mine = current.filter((r) => r.kind === "stock" && fold(r.provider) === fold(provider));
  // el mismo producto: el mismo id (rowId sale del código) o, por si acaso, el mismo código
  const codeKey = (r: PriceRow) => (r.code ? fold(r.code) : null);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const byCode = new Map(rows.filter((r) => codeKey(r)).map((r) => [codeKey(r)!, r]));
  const incomingOf = (r: PriceRow) => byId.get(r.id) ?? (codeKey(r) ? byCode.get(codeKey(r)!) : undefined);
  const fecha = rows.reduce((m, r) => (r.priceDate > m ? r.priceDate : m), "");
  const conStock = mine.filter(hasStock);
  const trae = conStock.filter((r) => incomingOf(r)).length;
  const pct = conStock.length ? Math.round((trae / conStock.length) * 1000) / 10 : 100;
  const aCero = conStock.filter((r) => !incomingOf(r)).sort(byUnitsDesc);
  const enCeroSolo = conStock.filter((r) => incomingOf(r) && !hasStock(incomingOf(r)!)).sort(byUnitsDesc);
  const known = new Set(mine.map((r) => r.id));
  const knownCodes = new Set(mine.map(codeKey).filter((k): k is string => !!k));
  const existed = (r: PriceRow) => known.has(r.id) || (codeKey(r) !== null && knownCodes.has(codeKey(r)!));
  return {
    provider,
    rows,
    fecha,
    sourceRef: rows[0]?.sourceRef.split("#")[0] ?? "",
    actualizados: rows.filter(existed).length,
    nuevos: rows.filter((r) => !existed(r)).length,
    conStockHoy: conStock.length,
    trae,
    pct,
    minPct,
    parcial: conStock.length > 0 && pct < minPct,
    enCeroTodo: [...aCero, ...enCeroSolo].sort(byUnitsDesc),
    enCeroSolo,
    aCero,
  };
}

/** La misma fila en 0: sin almacenes ni reserva, con la fecha del stock nuevo y el archivo que la dejó en 0. */
export function zeroStockRow(r: PriceRow, fecha: string, sourceRef?: string): PriceRow {
  const out: PriceRow = { ...r, stock: 0, stockByWarehouse: undefined, notes: withoutReserve(r.notes), priceDate: fecha && fecha > r.priceDate ? fecha : r.priceDate };
  if (sourceRef) out.sourceRef = sourceRef;
  return out;
}

export interface StockLoadResult {
  modo: StockLoadMode;
  filas: number;
  unidades: number;
  actualizados: number;
  nuevos: number;
  /** Los que tenían stock y quedaron en 0 (los de más unidades primero, con sus unidades de antes). */
  enCero: PriceRow[];
}

/** Guarda la carga. "todo": el PDF y el resto del stock propio en 0; "solo": solo las filas del PDF. */
export async function applyOwnStockLoad(store: Pick<PriceStore, "upsertRows">, plan: StockLoadPlan, modo: StockLoadMode): Promise<StockLoadResult> {
  const zeroed = modo === "todo" ? plan.aCero.map((r) => zeroStockRow(r, plan.fecha, plan.sourceRef)) : [];
  await store.upsertRows([...plan.rows, ...zeroed]);
  return {
    modo,
    filas: plan.rows.length,
    unidades: plan.rows.reduce((k, r) => k + (r.stock ?? 0), 0),
    actualizados: plan.actualizados,
    nuevos: plan.nuevos,
    enCero: modo === "todo" ? plan.enCeroTodo : plan.enCeroSolo,
  };
}

/** Las filas de stock (kind "stock") de hoy, para planOwnStockLoad. */
export async function currentOwnStock(store: Pick<PriceStore, "allRows">): Promise<PriceRow[]> {
  return (await store.allRows()).filter((r) => r.kind === "stock");
}

/** Sin nadie a quien preguntar (Drive, terminal): reemplaza todo salvo que el PDF sea parcial; entonces solo los que trae. */
export function autoMode(plan: StockLoadPlan): StockLoadMode {
  return plan.parcial ? "solo" : "todo";
}

/** "295/80R22.5 Fenixway RUTA 10 (T9003)" */
export function stockRowLabel(r: PriceRow): string {
  const name = [r.sizeDisplay || r.size || r.description, r.brand, r.model].filter(Boolean).join(" ");
  return r.code ? `${name} (${r.code})` : name;
}

const nf = (k: number) => k.toLocaleString("es-PE");

/** "12 actualizados, 3 nuevos, 23 quedaron en 0" */
export function stockLoadCounts(r: Pick<StockLoadResult, "actualizados" | "nuevos" | "enCero">): string {
  return `${nf(r.actualizados)} ${r.actualizados === 1 ? "actualizado" : "actualizados"}, ${nf(r.nuevos)} ${r.nuevos === 1 ? "nuevo" : "nuevos"}, ${nf(r.enCero.length)} ${r.enCero.length === 1 ? "quedó" : "quedaron"} en 0`;
}

/** Los principales que quedan en 0: "• 295/80R22.5 Fenixway RUTA 10 (T9003): tenía 42" (hasta `max`, y "… y N más"). */
export function zeroList(rows: PriceRow[], max = 5): string[] {
  const out = rows.slice(0, max).map((r) => `• ${stockRowLabel(r)}: tenía ${nf(stockUnitsOf(r))}`);
  if (rows.length > max) out.push(`… y ${nf(rows.length - max)} más`);
  return out;
}

/** La pregunta ante un PDF parcial (texto del bot). */
export function partialQuestion(plan: StockLoadPlan): string {
  return [
    `⚠️ Este PDF de stock trae *${nf(plan.trae)} de los ${nf(plan.conStockHoy)}* productos que hoy tienen stock (${String(plan.pct).replace(".", ",")}%, menos del ${plan.minPct}%). ¿Está completo?`,
    "",
    `Si *reemplazo todo*, ${nf(plan.enCeroTodo.length)} ${plan.enCeroTodo.length === 1 ? "producto queda" : "productos quedan"} en 0. Los principales:`,
    ...zeroList(plan.enCeroTodo),
    "",
    `Si *solo actualizo los que trae*, el resto queda como está${plan.enCeroSolo.length ? ` (y ${nf(plan.enCeroSolo.length)} que el PDF trae en 0 quedan en 0)` : ""}.`,
  ].join("\n");
}
