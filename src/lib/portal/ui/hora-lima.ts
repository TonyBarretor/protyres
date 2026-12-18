/**
 * Corrida U (agendar) — la hora del portal es la de Lima (los datos se guardan así). Si el teléfono está en otra zona
 * (el administrador en California agendó por error a las 9:00 de Lima), al lado de la hora va la equivalencia local:
 * "15:00 Lima · 12:00 tu hora". Puro: la zona del dispositivo la pasa quien llama (HoraLima.tsx la lee en el navegador).
 */
import { LIMA_TZ } from "./time";

const LIMA_OFFSET_MIN = -5 * 60;

/** Desfase (minutos respecto de UTC) de `zona` en el instante `d`; null si la zona no existe. */
function offsetDe(zona: string, d: Date): number | null {
  try {
    const p = new Intl.DateTimeFormat("en-US", { timeZone: zona, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(d);
    const v = (t: string) => Number(p.find((x) => x.type === t)?.value);
    const local = Date.UTC(v("year"), v("month") - 1, v("day"), v("hour") % 24, v("minute"));
    return Math.round((local - Math.floor(d.getTime() / 60_000) * 60_000) / 60_000);
  } catch {
    return null;
  }
}

/** La zona del dispositivo da otra hora que Lima en ese instante (Bogotá o Lima: no). */
export function zonaDistintaDeLima(zona: string | null | undefined, at: Date): boolean {
  if (!zona || zona === LIMA_TZ) return false;
  const off = offsetDe(zona, at);
  return off !== null && off !== LIMA_OFFSET_MIN;
}

export interface Equivalencia {
  /** "12:00" en la zona del dispositivo. */
  hora: string;
  /** −1: el día anterior; 1: el siguiente (respecto del día de Lima). */
  dia: -1 | 0 | 1;
}

/** "AAAA-MM-DD" + "HH:mm" de Lima en la zona del dispositivo; null si es la misma hora o algo no vale. */
export function equivalenciaLocal(fecha: string, hora: string, zona: string | null | undefined): Equivalencia | null {
  if (!zona || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(hora.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  const at = new Date(`${fecha}T${m[1].padStart(2, "0")}:${m[2]}:00-05:00`);
  if (Number.isNaN(at.getTime()) || !zonaDistintaDeLima(zona, at)) return null;
  const off = offsetDe(zona, at)!;
  const local = new Date(at.getTime() + off * 60_000);
  const d = Math.round((Date.parse(`${local.toISOString().slice(0, 10)}T00:00:00Z`) - Date.parse(`${fecha}T00:00:00Z`)) / 86_400_000);
  return { hora: local.toISOString().slice(11, 16), dia: d < 0 ? -1 : d > 0 ? 1 : 0 };
}

/** "12:00 tu hora" (con "(día siguiente)" / "(día anterior)" si cambia el día). */
export function textoLocal(eq: Equivalencia): string {
  return `${eq.hora} tu hora${eq.dia === 1 ? " (día siguiente)" : eq.dia === -1 ? " (día anterior)" : ""}`;
}

/** "15:00 Lima · 12:00 tu hora" (o solo "15:00" sin equivalencia). */
export function textoEquivalencia(hora: string, eq: Equivalencia | null): string {
  return eq ? `${hora} Lima · ${textoLocal(eq)}` : hora;
}
