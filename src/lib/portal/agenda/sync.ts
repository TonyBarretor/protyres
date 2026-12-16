/**
 * Corrida M — lo que mantiene unidos el paso tipado y lo de antes:
 *
 *  - El espejo: `opportunities.proxima_accion` / `proxima_accion_at` siguen mostrando el paso pendiente (texto y fecha),
 *    para que Pipeline, el bot (`estado`, `hoy`) y los avisos de la mañana sigan igual. Quien agenda o cierra un paso
 *    llama a setMirror / clearMirror.
 *  - Las citas: cuando una cita se marca realizada por otro camino (el reporte de una visita de Match Venta), su tarea
 *    pendiente queda hecha; cuando el bot mueve o cancela la cita, la tarea la sigue.
 *
 * Sin dependencias del resto de agenda/ (lo importa match/schedule.ts y el comando cita sin ciclos).
 */
import type { NextAction, NextActionTipo, Opportunity, PortalStore } from "../store/types";
import { foldText } from "../store/shared";
import { alCambiarTareas } from "../avisos/disparador/programados";

/** Etiquetas fijas del espejo (las mismas que el texto que escribía cada camino antes: "Visita", "Visita: motivo"). */
const MIRROR_LABEL: Record<string, string> = { llamar: "Llamar", whatsapp: "WhatsApp", correo: "Correo", visita: "Visita" };

/**
 * Texto del espejo: la nota tal cual si ya empieza por el verbo del tipo o el tipo es `otro` ("Llamar al jefe de flota",
 * "Mandar cotización"); si no, "Etiqueta: nota"; sin nota, la etiqueta ("Visita").
 */
export function mirrorText(tipo: NextActionTipo | string, nota: string | null | undefined): string {
  const n = (nota ?? "").trim();
  const label = MIRROR_LABEL[tipo];
  if (!label) return n || tipo;
  if (!n) return label;
  const first = foldText(n).split(/[\s:,.]+/)[0] ?? "";
  const stem = foldText(label).slice(0, 4);
  if (first.startsWith(stem) || (tipo === "llamar" && first.startsWith("llam")) || (tipo === "correo" && /^(mail|email|correo)/.test(first))) return n;
  return `${label}: ${n}`;
}

/** La oportunidad abierta de la empresa (la indicada si sigue abierta). */
async function openOpp(store: PortalStore, companyId: number, opportunityId?: number | null): Promise<Opportunity | null> {
  if (opportunityId) {
    const o = await store.getOpportunity(opportunityId);
    if (o && o.closedAt === null) return o;
  }
  return store.getOpenOpportunity(companyId);
}

/** El espejo apunta al paso: texto y fecha. Solo pasos (tipos de contacto) con empresa y oportunidad abierta. */
export async function setMirror(store: PortalStore, action: Pick<NextAction, "companyId" | "opportunityId" | "tipo" | "esPaso" | "nota" | "dueAt">, texto?: string | null): Promise<Opportunity | null> {
  if (!action.esPaso || action.companyId === null) return null;
  const opp = await openOpp(store, action.companyId, action.opportunityId);
  if (!opp) return null;
  const proximaAccion = texto?.trim() || mirrorText(action.tipo, action.nota);
  if (opp.proximaAccion === proximaAccion && opp.proximaAccionAt?.getTime() === action.dueAt.getTime()) return opp;
  return store.updateOpportunity(opp.id, { proximaAccion, proximaAccionAt: action.dueAt });
}

/** Cerrado el paso sin otro: el espejo se borra solo si todavía apuntaba a él (misma fecha), como hacía `cita cancelar`. */
export async function clearMirror(store: PortalStore, action: Pick<NextAction, "companyId" | "opportunityId" | "esPaso" | "dueAt">): Promise<void> {
  if (!action.esPaso || action.companyId === null) return;
  const opp = await openOpp(store, action.companyId, action.opportunityId);
  if (opp && opp.proximaAccionAt?.getTime() === action.dueAt.getTime()) await store.updateOpportunity(opp.id, { proximaAccion: null, proximaAccionAt: null });
}

/** Cita realizada por otro camino (reporte de visita): su tarea pendiente queda hecha (resultado realizada). */
export async function closeVisitRowsForAppointment(store: PortalStore, appointmentId: number, opts: { userId: number | null; at: Date; activityId?: number | null }): Promise<NextAction[]> {
  const rows = await store.listNextActions({ appointmentIds: [appointmentId], estado: "pendiente" });
  const out: NextAction[] = [];
  for (const r of rows) {
    const done = await store.updateNextAction(r.id, { estado: "hecha", resultado: "realizada", doneAt: opts.at, doneBy: opts.userId }, { onlyIfEstado: "pendiente" });
    if (done) out.push(done);
  }
  alCambiarTareas(store, out.map((a) => a.id)); // corrida S: cancela su correo programado
  return out;
}

/** El bot movió la cita (misma cita, otra hora): la tarea pendiente la sigue. */
export async function followAppointmentMove(store: PortalStore, appointmentId: number, startsAt: Date): Promise<void> {
  const rows = await store.listNextActions({ appointmentIds: [appointmentId], estado: "pendiente" });
  for (const r of rows) await store.updateNextAction(r.id, { dueAt: startsAt, conHora: true }, { onlyIfEstado: "pendiente" });
  alCambiarTareas(store, rows.map((r) => r.id)); // corrida S: mueve (PATCH) su correo programado
}

/** El bot canceló la cita: la tarea pendiente queda cancelada (el espejo ya lo maneja `cita cancelar`). */
export async function cancelRowsForAppointment(store: PortalStore, appointmentId: number, opts: { userId: number | null; at: Date }): Promise<void> {
  const rows = await store.listNextActions({ appointmentIds: [appointmentId], estado: "pendiente" });
  for (const r of rows) await store.updateNextAction(r.id, { estado: "cancelada", doneAt: opts.at, doneBy: opts.userId }, { onlyIfEstado: "pendiente" });
  alCambiarTareas(store, rows.map((r) => r.id)); // corrida S: cancela su correo programado
}
