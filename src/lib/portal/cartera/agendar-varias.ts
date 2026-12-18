/**
 * Corrida U, sección 6 — "Agendar varias" del grupo "Sin contactar" de la Agenda: una llamada (sin hora) para cada
 * empresa sin contactar del vendedor, desde mañana, de lunes a sábado sin feriados, sin pasar el tope diario de siempre
 * (proximaAccion.topeDiario, 15): cuenta las llamadas, WhatsApp y correos que ya tiene pendientes ese día.
 * `planAgendarVarias` es puro; `agendarVarias` agenda con scheduleNextAction (la misma lógica que la hoja Agendar).
 */
import { loadPortalConfig } from "../config";
import { atLimaHour } from "../agenda/fechas";
import { scheduleNextAction, type AgendaUser } from "../agenda/schedule";
import type { PortalStore } from "../store/types";
import { addDays, limaDateKey, limaStartOfDay } from "../ui/time";
import { cargarSinContacto } from "./sin-contacto";

const CONTACTOS = new Set(["llamar", "whatsapp", "correo"]);

function laborable(key: string, holidays: Set<string>): boolean {
  return new Date(`${key}T12:00:00Z`).getUTCDay() !== 0 && !holidays.has(key);
}

/** Día por empresa, en el orden dado (la más antigua sin contacto primero). */
export function planAgendarVarias(companyIds: number[], o: { start: Date; topeDiario: number; holidays?: string[]; ocupados?: Map<string, number> }): { companyId: number; fecha: string }[] {
  const holidays = new Set(o.holidays ?? []);
  const tope = Math.max(1, o.topeDiario);
  const out: { companyId: number; fecha: string }[] = [];
  let day = limaStartOfDay(o.start);
  let usados = 0;
  let key = "";
  for (const id of companyIds) {
    for (let guard = 0; guard < 400; guard++) {
      key = limaDateKey(day);
      if (laborable(key, holidays) && (o.ocupados?.get(key) ?? 0) + usados < tope) break;
      day = addDays(day, 1);
      usados = 0;
    }
    out.push({ companyId: id, fecha: key });
    usados++;
  }
  return out;
}

export interface AgendarVariasResult {
  creadas: number;
  porDia: { fecha: string; n: number }[];
  fallas: string[];
}

export async function agendarVarias(store: PortalStore, i: { user: AgendaUser; now: Date }): Promise<AgendarVariasResult> {
  const portal = loadPortalConfig();
  const cfg = portal.proximaAccion;
  const [sin, pendientes] = await Promise.all([cargarSinContacto(store, { now: i.now, cfg: portal.cartera.sinContacto, ownerUserId: i.user.id }), store.listNextActions({ userId: i.user.id, estado: "pendiente" })]);
  const ocupados = new Map<string, number>();
  for (const a of pendientes) if (CONTACTOS.has(a.tipo)) ocupados.set(limaDateKey(a.dueAt), (ocupados.get(limaDateKey(a.dueAt)) ?? 0) + 1);
  const plan = planAgendarVarias(
    sin.map((s) => s.companyId),
    { start: addDays(i.now, 1), topeDiario: cfg.topeDiario, holidays: portal.holidays, ocupados },
  );
  const name = new Map(sin.map((s) => [s.companyId, s.razonSocial]));
  const porDia = new Map<string, number>();
  const fallas: string[] = [];
  let creadas = 0;
  for (const p of plan) {
    const dueAt = atLimaHour(p.fecha, cfg.horaSinHora)!;
    const r = await scheduleNextAction(store, { companyId: p.companyId, tipo: "llamar", user: i.user, dueAt, conHora: false, origen: "agenda", origenRef: "sin_contactar", now: i.now, canal: "portal" });
    if (!r.ok) {
      fallas.push(`${name.get(p.companyId) ?? `#${p.companyId}`} (${r.text.replace(/\*/g, "")})`);
      continue;
    }
    creadas++;
    porDia.set(p.fecha, (porDia.get(p.fecha) ?? 0) + 1);
  }
  return { creadas, porDia: [...porDia].map(([fecha, n]) => ({ fecha, n })), fallas };
}
