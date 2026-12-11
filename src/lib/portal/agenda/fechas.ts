/**
 * Corrida M — fechas de la próxima acción (hora de Lima). Puro.
 *  - Sin hora: se guarda a las `horaSinHora` (09:00) de Lima de ese día con `conHora = false`.
 *  - Atajos de "Agendar": Hoy / Mañana / En 3 días / Próxima semana (el lunes siguiente).
 *  - inferTipo: el tipo de paso a partir de un texto libre ("Llamar al jefe de flota" → llamar).
 */
import { foldText } from "../store/shared";
import type { NextActionPaso } from "../store/types";
import { addDays, limaDateKey, limaStartOfDay } from "../ui/time";

export type AtajoFecha = "hoy" | "manana" | "en3" | "proxima_semana";
export const ATAJOS_FECHA: { id: AtajoFecha; etiqueta: string }[] = [
  { id: "hoy", etiqueta: "Hoy" },
  { id: "manana", etiqueta: "Mañana" },
  { id: "en3", etiqueta: "En 3 días" },
  { id: "proxima_semana", etiqueta: "Próxima semana" },
];

const HM_RE = /^(\d{1,2}):(\d{2})$/;

/** Instante de `day` (cualquier instante de ese día en Lima, o "AAAA-MM-DD") a la hora "HH:mm" de Lima. null si no vale. */
export function atLimaHour(day: Date | string, hora: string): Date | null {
  const key = typeof day === "string" ? day : limaDateKey(day);
  const m = HM_RE.exec(hora.trim());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || !m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  const start = limaStartOfDay(new Date(`${key}T12:00:00-05:00`));
  if (Number.isNaN(start.getTime()) || limaDateKey(start) !== key) return null;
  return new Date(start.getTime() + (h * 60 + min) * 60_000);
}

/** dueAt y conHora de un día y una hora opcional. */
export function dueAtFor(day: Date | string, hora: string | null | undefined, horaSinHora = "09:00"): { dueAt: Date; conHora: boolean } | null {
  const h = hora?.trim();
  const dueAt = atLimaHour(day, h || horaSinHora);
  return dueAt ? { dueAt, conHora: !!h } : null;
}

/** El día (medianoche de Lima) de un atajo. Próxima semana = el lunes siguiente. */
export function atajoDay(atajo: AtajoFecha, now: Date): Date {
  const today = limaStartOfDay(now);
  if (atajo === "hoy") return today;
  if (atajo === "manana") return addDays(today, 1);
  if (atajo === "en3") return addDays(today, 3);
  const dow = new Date(`${limaDateKey(now)}T12:00:00Z`).getUTCDay(); // 0 domingo
  return addDays(today, ((8 - dow) % 7) || 7);
}

/** Día de Lima `n` días después de `now` (a la hora sin hora). */
export function inDays(now: Date, n: number, horaSinHora = "09:00"): { dueAt: Date; conHora: boolean } {
  return dueAtFor(addDays(limaStartOfDay(now), n), null, horaSinHora)!;
}

/** Días completos (de calendario, Lima) de `from` a `to` (0 = mismo día; negativo si `to` es antes). */
export function limaDaysBetween(from: Date, to: Date): number {
  return Math.round((Date.parse(`${limaDateKey(to)}T00:00:00Z`) - Date.parse(`${limaDateKey(from)}T00:00:00Z`)) / 86_400_000);
}

const PATRONES: { tipo: NextActionPaso; re: RegExp }[] = [
  { tipo: "whatsapp", re: /\b(whats?app|wsp|wasap|guasap)\b/ },
  { tipo: "correo", re: /\b(correo|e-?mail|mail|email)\b/ },
  { tipo: "llamar", re: /\b(llam\w*|telefone\w*|telefono)\b/ },
  { tipo: "visita", re: /\b(visit\w*|cita|reunion\w*|ir a (?:su|la) (?:base|oficina|planta))\b/ },
];

/**
 * El tipo de paso de un texto libre (reporte, formulario de la ficha): el canal que se nombra primero; si no nombra
 * ninguno, `otro`. "Llamar o escribir por WhatsApp" → llamar; "mandar cotización" → otro.
 */
export function inferTipo(texto: string | null | undefined): NextActionPaso {
  const t = foldText(texto ?? "");
  let best: { tipo: NextActionPaso; at: number } | null = null;
  for (const p of PATRONES) {
    const m = p.re.exec(t);
    if (m && (!best || m.index < best.at)) best = { tipo: p.tipo, at: m.index };
  }
  return best?.tipo ?? "otro";
}
