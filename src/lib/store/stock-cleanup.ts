/**
 * Limpieza única del stock propio (04/12, tras decidir que un PDF de stock reemplaza todo el stock propio): deja el
 * stock como si el último PDF se hubiera cargado ya con la regla nueva, y quita la "lista" que en realidad era una
 * cotización.
 *
 *  - Filas de stock propio de archivos anteriores al último PDF (en producción: 23 productos de los PDF del 05/10 y del
 *    17/11) -> en 0, como hace «Reemplazar todo» (own-stock-load.ts, zeroStockRow): la fila del producto se conserva, solo
 *    cambian el stock, los almacenes, la reserva, la fecha y el archivo (el último). No cuenta como carga nueva: el
 *    contador de pedidos (stock_deductions) no se reinicia.
 *  - Filas del "proveedor" `es un formato de cotización` (Cotizacion 443.xlsx, cargada como lista el 15/10; 3 filas) ->
 *    se borran con deleteProvider, lo mismo que el comando del administrador para borrar un proveedor.
 *
 * Solo lee hasta que se aplica (npm run portal:limpiar-stock; sin --aplicar es vista previa).
 */
import type { PriceRow } from "../ingest/types";
import { fold } from "../tyre/brands";
import { hasStock, stockUnitsOf, zeroStockRow } from "./own-stock-load";
import type { PriceStore } from "./types";

export const JUNK_PROVIDER = "es un formato de cotización";

const base = (ref: string) => ref.split("#")[0];

export interface StockCleanupPlan {
  /** El último PDF de stock propio (el más reciente por fecha del stock). */
  latest: { provider: string; sourceRef: string; fecha: string; filas: number } | null;
  /** Filas de stock propio de archivos anteriores (todas), por archivo. */
  viejas: { sourceRef: string; fecha: string; filas: PriceRow[] }[];
  /** De las viejas, las que tienen stock (se ponen en 0). */
  aCero: PriceRow[];
  /** Filas del proveedor basura (se borran). */
  basura: PriceRow[];
  junkProvider: string;
}

export function planStockCleanup(rows: PriceRow[], opts: { junkProvider?: string } = {}): StockCleanupPlan {
  const junkProvider = opts.junkProvider ?? JUNK_PROVIDER;
  const stock = rows.filter((r) => r.kind === "stock");
  const files = new Map<string, { provider: string; sourceRef: string; fecha: string; filas: PriceRow[] }>();
  for (const r of stock) {
    const key = `${fold(r.provider)}|${base(r.sourceRef)}`;
    const f = files.get(key) ?? { provider: r.provider, sourceRef: base(r.sourceRef), fecha: "", filas: [] };
    f.filas.push(r);
    if (r.priceDate > f.fecha) f.fecha = r.priceDate;
    files.set(key, f);
  }
  // el último: la fecha de stock más reciente; a igual fecha, el que trae más filas
  const latestFile = [...files.values()].sort((a, b) => b.fecha.localeCompare(a.fecha) || b.filas.length - a.filas.length)[0] ?? null;
  const viejas = latestFile
    ? [...files.values()]
        .filter((f) => f !== latestFile && fold(f.provider) === fold(latestFile.provider))
        .sort((a, b) => b.fecha.localeCompare(a.fecha) || a.sourceRef.localeCompare(b.sourceRef))
        .map((f) => ({ sourceRef: f.sourceRef, fecha: f.fecha, filas: [...f.filas].sort((a, b) => stockUnitsOf(b) - stockUnitsOf(a) || (a.code ?? "").localeCompare(b.code ?? "")) }))
    : [];
  return {
    latest: latestFile ? { provider: latestFile.provider, sourceRef: latestFile.sourceRef, fecha: latestFile.fecha, filas: latestFile.filas.length } : null,
    viejas,
    aCero: viejas.flatMap((f) => f.filas.filter(hasStock)),
    basura: rows.filter((r) => fold(r.provider) === fold(junkProvider)),
    junkProvider,
  };
}

export async function applyStockCleanup(store: Pick<PriceStore, "upsertRows" | "deleteProvider">, plan: StockCleanupPlan): Promise<{ enCero: number; borradas: number }> {
  let enCero = 0;
  if (plan.latest && plan.aCero.length) {
    const zeroed = plan.aCero.map((r) => zeroStockRow(r, plan.latest!.fecha, plan.latest!.sourceRef));
    await store.upsertRows(zeroed, { markLoad: false });
    enCero = zeroed.length;
  }
  const borradas = plan.basura.length ? (await store.deleteProvider(plan.basura[0].provider)).rows : 0;
  return { enCero, borradas };
}
