/**
 * Corrida M, punto 8 — visita que no se hizo, reprogramar y posponer.
 *
 *  - noFui: la tarea queda `no_realizada` con el motivo (motivosNoFui), la cita `no_realizada`, y la actividad de la
 *    línea de tiempo. Con `nuevaFecha`, crea en el mismo paso la nueva visita (como reprogramar).
 *  - reprogramarVisita: la cita vieja queda `reprogramada` (no se borra: historial), se crea otra (mismo lugar, técnico,
 *    notas y oportunidad; su visita de Match Venta si la tenía), la tarea vieja queda `reprogramada` y la nueva pendiente.
 *    La etapa de la oportunidad NO retrocede (no se toca). La invitación de calendario la actualiza quien llama con el
 *    contexto del correo: `calendar` (opcional) recibe la cita vieja y la nueva (cita.ts: calendarHookFor manda la
 *    cancelación de la vieja y la invitación de la nueva) y sus líneas vuelven en `calendarLines`.
 *  - posponer: cualquier tarea a otra fecha (mañana / próxima semana / elegida). Una visita con cita se reprograma.
 *  - Todas aceptan una tarea derivada (cita sin fila, próxima acción antigua…): se crea su fila primero.
 */
import { calendarioTrasCambio } from "./calendario";
import { formatLimaDateTime } from "../ui/time";
import type { Activity, Appointment, Company, NextAction, PortalStore } from "../store/types";
import { motivoLabel, type ProximaAccionConfig } from "./config";
import { agendaConfig } from "./settings";
import { materialize, type DerivedRef } from "./complete";
import { setMirror } from "./sync";
import type { AgendaCanal, AgendaUser } from "./schedule";
import { alCambiarTareas } from "../avisos/disparador/programados";

/** Cambio de cita para la invitación de calendario (la manda quien tiene el contexto del correo). */
export interface CalendarChange {
  kind: "reprogramar" | "cancelar";
  company: Company;
  anterior: Appointment;
  nueva: Appointment | null;
}
export type CalendarHook = (change: CalendarChange) => Promise<string[]>;

export type RescheduleResult =
  | { ok: true; anterior: NextAction; action: NextAction | null; appointment: Appointment | null; previousAppointment: Appointment | null; activity: Activity | null; calendarLines: string[]; text: string }
  | { ok: false; reason: "no_existe" | "ya_cerrada" | "sin_permiso" | "no_es_visita" | "falta_motivo" | "fecha_invalida"; text: string };

interface Base {
  actionId?: number;
  /** Una visita por su cita (bot: "no fui a Prisma"): la tarea de esa cita, o se crea. */
  appointmentId?: number;
  derived?: DerivedRef;
  user: AgendaUser;
  now?: Date;
  canal?: AgendaCanal;
  calendar?: CalendarHook;
  cfg?: ProximaAccionConfig;
}

async function resolve(store: PortalStore, b: Base, now: Date): Promise<NextAction | null> {
  if (b.actionId) return store.getNextAction(b.actionId);
  if (b.appointmentId) {
    const [row] = await store.listNextActions({ appointmentIds: [b.appointmentId], estado: "pendiente" });
    if (row) return row;
    const appt = await store.getAppointment(b.appointmentId);
    if (!appt || appt.estado !== "programada") return null;
    return materialize(store, { tipo: "visita", companyId: appt.companyId, opportunityId: appt.opportunityId, appointmentId: appt.id, dueAt: appt.startsAt, conHora: true, nota: appt.notas, origen: "sistema" }, b.user, now);
  }
  if (b.derived) return materialize(store, b.derived, b.user, now);
  return null;
}

function canTouch(user: AgendaUser, a: NextAction): boolean {
  if (user.rol === "supervisor" || user.rol === "admin") return true;
  return user.rol === "vendedor" && (a.userId === user.id || a.userId === null);
}

async function guard(store: PortalStore, b: Base, now: Date): Promise<{ ok: true; action: NextAction } | { ok: false; reason: "no_existe" | "ya_cerrada" | "sin_permiso"; text: string }> {
  const action = await resolve(store, b, now);
  if (!action) return { ok: false, reason: "no_existe", text: "No encuentro esa tarea." };
  if (action.estado !== "pendiente") return { ok: false, reason: "ya_cerrada", text: "Esa tarea ya estaba registrada." };
  if (!canTouch(b.user, action)) return { ok: false, reason: "sin_permiso", text: "Esa tarea es de otro vendedor." };
  return { ok: true, action };
}

/** La nueva cita (copia de la anterior a otra hora) y su visita de Match Venta si la tenía. */
async function moveAppointment(store: PortalStore, old: Appointment, startsAt: Date, notas?: string | null): Promise<Appointment> {
  const nueva = await store.addAppointment({ companyId: old.companyId, opportunityId: old.opportunityId, userId: old.userId, startsAt, lugar: old.lugar, conTecnico: old.conTecnico, notas: notas ?? old.notas, estado: "programada" });
  const [mv] = await store.listMatchVisits({ appointmentIds: [old.id] });
  if (mv) await store.addMatchVisit({ appointmentId: nueva.id, companyId: mv.companyId, userId: mv.userId, productCode: mv.productCode, motivo: mv.motivo });
  return nueva;
}

async function calendarLines(b: Base, store: PortalStore, change: Omit<CalendarChange, "company"> & { companyId: number }): Promise<string[]> {
  if (!b.calendar) return [];
  const company = await store.getCompany(change.companyId);
  if (!company) return [];
  try {
    return await b.calendar({ kind: change.kind, company, anterior: change.anterior, nueva: change.nueva });
  } catch {
    return [];
  }
}

/**
 * Cierra la tarea `old` con `estado` y crea la nueva pendiente en `dueAt` (misma empresa, tipo, nota, contacto, origen).
 * La nueva hereda el intento (no es un intento nuevo: es el mismo contacto en otra fecha).
 */
async function replaceWith(store: PortalStore, old: NextAction, patch: Partial<NextAction>, dueAt: Date, conHora: boolean, appointmentId: number | null, user: AgendaUser, now: Date, nota?: string | null): Promise<{ closed: NextAction; created: NextAction }> {
  const closed = (await store.updateNextAction(old.id, { ...patch, doneAt: now, doneBy: user.id }, { onlyIfEstado: "pendiente" })) ?? old;
  const { action } = await store.createNextAction(
    { companyId: old.companyId, opportunityId: old.opportunityId, contactId: old.contactId, userId: old.userId, tipo: old.tipo, esPaso: old.esPaso, dueAt, conHora, nota: nota ?? old.nota, origen: old.origen, origenRef: old.origenRef, appointmentId, intento: old.intento, createdBy: user.id, at: now },
    { replacePending: true },
  );
  alCambiarTareas(store, [closed.id, action?.id], { now }); // corrida S (U: aviso previo con el reloj de quien reprograma): correo programado (cancela el de la vieja, programa el de la nueva)
  return { closed, created: action! };
}

/** "No fui" a la visita: motivo de un toque y, opcional, la nueva fecha (reprograma en el mismo paso). */
export async function noFui(store: PortalStore, input: Base & { motivo: string | null; nuevaFecha?: { dueAt: Date; conHora?: boolean } | null }): Promise<RescheduleResult> {
  const cfg = input.cfg ?? agendaConfig();
  const now = input.now ?? new Date();
  const g = await guard(store, input, now);
  if (!g.ok) return g;
  const action = g.action;
  if (action.tipo !== "visita") return { ok: false, reason: "no_es_visita", text: "Eso no es una visita." };
  const motivo = input.motivo?.trim() || null;
  if (!motivo) return { ok: false, reason: "falta_motivo", text: `¿Qué pasó? ${cfg.motivosNoFui.map((m) => m.etiqueta).join(" · ")}.` };
  const label = motivoLabel(cfg.motivosNoFui, motivo);
  const old = action.appointmentId ? await store.getAppointment(action.appointmentId) : null;
  if (old) await store.updateAppointment(old.id, { estado: "no_realizada" });
  let closed: NextAction;
  let created: NextAction | null = null;
  let nueva: Appointment | null = null;
  if (input.nuevaFecha) {
    if (old) nueva = await moveAppointment(store, old, input.nuevaFecha.dueAt);
    const r = await replaceWith(store, action, { estado: "no_realizada", resultado: "no_fui", motivo }, input.nuevaFecha.dueAt, nueva ? true : (input.nuevaFecha.conHora ?? false), nueva?.id ?? null, input.user, now);
    closed = r.closed;
    created = r.created;
    await setMirror(store, created);
  } else {
    closed = (await store.updateNextAction(action.id, { estado: "no_realizada", resultado: "no_fui", motivo, doneAt: now, doneBy: input.user.id }, { onlyIfEstado: "pendiente" })) ?? action;
    alCambiarTareas(store, [closed.id], { now });
  }
  const activity =
    action.companyId !== null
      ? await store.addActivity({
          companyId: action.companyId,
          opportunityId: action.opportunityId ?? old?.opportunityId ?? null,
          userId: input.user.id,
          tipo: "visita",
          texto: `Visita no realizada (${label})${old ? ` del ${formatLimaDateTime(old.startsAt)}` : ""}.${nueva ? ` Nueva fecha: ${formatLimaDateTime(nueva.startsAt)}.` : ""}`,
          canal: input.canal ?? "portal",
          occurredAt: now,
          data: { nextActionId: action.id, tipoAccion: "visita", resultado: "no_fui", motivo, intento: action.intento, ...(old ? { appointmentId: old.id } : {}), ...(nueva ? { nuevaCitaId: nueva.id } : {}) },
        })
      : null;
  const cal = old && action.companyId !== null ? await calendarLines(input, store, { kind: nueva ? "reprogramar" : "cancelar", companyId: action.companyId, anterior: old, nueva }) : [];
  const text = [`✔ Visita no realizada: *${label}*.`, created ? `Nueva visita: *${formatLimaDateTime(created.dueAt)}*.` : null, ...cal].filter(Boolean).join("\n");
  return { ok: true, anterior: closed, action: created, appointment: nueva, previousAppointment: old, activity, calendarLines: cal, text };
}

/** "Reprogramar" la visita: la nueva fecha y hora (corrida U: y, si se cambió en el formulario, la nota). */
export async function reprogramarVisita(store: PortalStore, input: Base & { dueAt: Date; conHora?: boolean; nota?: string | null }): Promise<RescheduleResult> {
  const now = input.now ?? new Date();
  const g = await guard(store, input, now);
  if (!g.ok) return g;
  const action = g.action;
  if (action.tipo !== "visita") return { ok: false, reason: "no_es_visita", text: "Eso no es una visita." };
  if (Number.isNaN(input.dueAt.getTime())) return { ok: false, reason: "fecha_invalida", text: "Fecha no válida." };
  const old = action.appointmentId ? await store.getAppointment(action.appointmentId) : null;
  let nueva: Appointment | null = null;
  if (old) {
    await store.updateAppointment(old.id, { estado: "reprogramada" });
    nueva = await moveAppointment(store, old, input.dueAt, input.nota?.trim() || null);
  }
  const { closed, created } = await replaceWith(store, action, { estado: "reprogramada", resultado: "reprogramada" }, input.dueAt, nueva ? true : (input.conHora ?? false), nueva?.id ?? null, input.user, now, input.nota?.trim() || null);
  await setMirror(store, created);
  const activity =
    action.companyId !== null
      ? await store.addActivity({
          companyId: action.companyId,
          opportunityId: action.opportunityId ?? old?.opportunityId ?? null,
          userId: input.user.id,
          tipo: "cita",
          texto: `Visita reprogramada del ${formatLimaDateTime(action.dueAt)} al ${formatLimaDateTime(created.dueAt)}.`,
          canal: input.canal ?? "portal",
          occurredAt: now,
          data: { nextActionId: action.id, reprogramada: true, antes: action.dueAt.toISOString(), startsAt: created.dueAt.toISOString(), ...(old ? { appointmentId: nueva!.id, citaAnteriorId: old.id } : {}) },
        })
      : null;
  const cal = old && action.companyId !== null ? await calendarLines(input, store, { kind: "reprogramar", companyId: action.companyId, anterior: old, nueva }) : [];
  const text = [`🔁 Visita reprogramada al *${formatLimaDateTime(created.dueAt)}*.`, ...cal].join("\n");
  return { ok: true, anterior: closed, action: created, appointment: nueva, previousAppointment: old, activity, calendarLines: cal, text };
}

/**
 * Posponer cualquier tarea (mañana / próxima semana / otra fecha): la misma tarea con otra fecha (sin historial nuevo:
 * no se hizo nada todavía). Una visita con cita se reprograma (la cita es historial).
 */
export async function posponer(store: PortalStore, input: Base & { dueAt: Date; conHora?: boolean; nota?: string | null }): Promise<RescheduleResult> {
  const now = input.now ?? new Date();
  const g = await guard(store, input, now);
  if (!g.ok) return g;
  const action = g.action;
  if (action.tipo === "visita" && action.appointmentId) return reprogramarVisita(store, { ...input, actionId: action.id, appointmentId: undefined, derived: undefined });
  if (Number.isNaN(input.dueAt.getTime())) return { ok: false, reason: "fecha_invalida", text: "Fecha no válida." };
  const nota = input.nota?.trim() || null; // corrida U: la nota editada en el formulario de "Otra fecha"
  const moved = (await store.updateNextAction(action.id, { dueAt: input.dueAt, conHora: input.conHora ?? false, ...(nota ? { nota } : {}) }, { onlyIfEstado: "pendiente" })) ?? action;
  alCambiarTareas(store, [moved.id], { now }); // corrida S (U: rearma el aviso previo y el posterior): mueve (PATCH) o cancela su correo programado
  await setMirror(store, moved);
  // corrida S: mueve (mismo UID, SEQUENCE mayor) o cancela la invitación por correo de una llamada o tarea con hora
  if (moved.tipo !== "visita") await calendarioTrasCambio(store, [moved.userId], now);
  return { ok: true, anterior: action, action: moved, appointment: null, previousAppointment: null, activity: null, calendarLines: [], text: `⏭️ Pospuesta al *${formatLimaDateTime(moved.dueAt)}*.` };
}
