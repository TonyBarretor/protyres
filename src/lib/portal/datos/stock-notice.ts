/**
 * Corrida O — aviso de stock propio desactualizado al cotizar: si la fecha del último archivo de stock pasó el umbral
 * (config/portal.json → datos.umbralesDias.stock), el bot lo dice en UNA línea al final de las opciones, una vez al día por
 * vendedor ("⚠️ Ojo: stock propio del 23/11 (hace 11 días)."). No cambia la cotización: solo agrega esa línea. Sin stock
 * cargado no hay aviso (el cotizador funciona igual sin stock; lo que falta se ve en `datos`).
 * La marca de "ya avisado hoy" usa markProcessed (como los avisos de una vez de la guardia): "aviso:stock:<número>:<día>".
 */
import type { PriceDataSummary, PriceStore } from "../../store/types";
import { limaDateKey } from "../ui/time";
import { daysBetween, fmtIsoShort } from "./inventory";

/** Fecha (AAAA-MM-DD) del archivo de stock más reciente; null sin stock cargado. */
export function latestStockDate(summary: Pick<PriceDataSummary, "sources">): string | null {
  let best: string | null = null;
  for (const s of summary.sources) if (s.kind === "stock" && s.lastPriceDate && (!best || s.lastPriceDate > best)) best = s.lastPriceDate;
  return best;
}

export function staleStockText(date: string, dias: number): string {
  return `⚠️ Ojo: stock propio del ${fmtIsoShort(date)} (hace ${dias} ${dias === 1 ? "día" : "días"}).`;
}

/**
 * La línea del aviso si toca darla ahora a este vendedor (y la marca como dada hoy), o null. Nunca lanza: un error del
 * store no debe romper la cotización.
 */
export async function staleStockNotice(store: PriceStore, phone: string, opts: { umbral: number; enabled?: boolean; now?: Date; log?: (m: string) => void }): Promise<string | null> {
  if (opts.enabled === false) return null;
  try {
    const now = opts.now ?? new Date();
    const date = latestStockDate(await store.dataSummary());
    if (!date) return null;
    const dias = daysBetween(date, limaDateKey(now));
    if (dias <= opts.umbral) return null;
    if (!(await store.markProcessed(`aviso:stock:${phone.replace(/\D/g, "")}:${limaDateKey(now)}`))) return null;
    return staleStockText(date, dias);
  } catch (err) {
    opts.log?.(`[datos] no pude revisar la fecha del stock: ${(err as Error).message}`);
    return null;
  }
}
