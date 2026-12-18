/**
 * Corrida M — programar la próxima acción ("Agendar": tipo + fecha, hora y nota opcionales).
 *
 * scheduleNextAction:
 *  - Empresa sin dueño: se asigna a quien agenda (atómico: setOwner con onlyIfOwner = null, como `asignarme` y la visita
 *    de Match Venta; de dos vendedores a la vez solo uno la toma, el otro recibe `otro_dueno`). Un vendedor no agenda en
 *    empresas de otro; supervisor y administrador sí (la tarea queda del dueño de la empresa). El técnico no agenda.
 *  - Regla central: a lo más UN paso (contacto) pendiente por empresa. Programar otro REEMPLAZA al anterior (queda
 *    `reemplazada`, con `reemplazadaPor`; el resultado trae `replaced` para que la pantalla/bot lo digan: "Reemplaza:
 *    Llamar mañana"). Se eligió reemplazar y no preguntar: dos toques, y preguntar rompería el criterio de éxito.
 *    Si el reemplazado era una visita con cita, la cita NO se cancela sola (la invitación de calendario es del vendedor):
 *    `replaced.appointmentId` queda para ofrecer cancelarla.
 *  - Visita: conserva todo lo de antes. Con `productCode` (Match Venta) usa scheduleMatchVisit (motivo, match_visits,
 *    etapa Cita agendada solo hacia adelante); con `appointmentId` liga la cita que otro camino ya creó (comando `cita`);
 *    si no, crea la cita como `cita` (sin invitación: la manda quien llama, que tiene el contexto). `sinCita` (texto
 *    libre del reporte o de la ficha): visita sin cita, como antes.
 *  - El intento: n.º de intento en la racha sin respuesta del mismo canal (las últimas tareas cerradas de la empresa de
 *    ese tipo con resultado "sin respuesta", hasta la primera efectiva).
 *  - Espejo en la oportunidad abierta (sync.ts). No crea oportunidades para llamadas, WhatsApp ni correos (solo la visita,
 *    como antes): una empresa sin oportunidad tiene igual su paso en la Agenda.
 */
import { calendarioTrasCambio } from "./calendario";
import { formatLimaDateTime } from "../ui/time";
import { stageIndex } from "../stages";
import type { Appointment, Company, MatchVisit, NextAction, NextActionOrigen, NextActionTipo, Opportunity, PortalStore, PortalUser } from "../store/types";
import { scheduleMatchVisit } from "../match/schedule";
import { isPaso, tipoLabel, type ProximaAccionConfig } from "./config";
import { agendaConfig } from "./settings";
import { dueAtFor, inferTipo } from "./fechas";
import { mirrorText, setMirror } from "./sync";
import { alCambiarTareas } from "../avisos/disparador/programados";

export type AgendaUser = Pick<PortalUser, "id" | "nombre" | "rol">;

export interface ScheduleNextActionInput {
  /** null solo para una tarea libre sin empresa. */
  companyId: number | null;
  tipo: NextActionTipo;
  user: AgendaUser;
  dueAt: Date;
  /** false = sin hora (dueAt a las 09:00 de Lima; ver fechas.dueAtFor). */
  conHora?: boolean;
  nota?: string | null;
  contactId?: number | null;
  opportunityId?: number | null;
  origen: NextActionOrigen;
  origenRef?: string | null;
  /** Visita: cita ya creada por otro camino (comando `cita`). */
  appointmentId?: number | null;
  /** Visita desde Match Venta: el producto (crea la cita con scheduleMatchVisit). */
  productCode?: string | null;
  /** Visita nueva: lugar y técnico. */
  lugar?: string | null;
  conTecnico?: boolean;
  /** Visita sin cita (texto libre del reporte o de la ficha: antes no creaba cita y sigue sin crearla). */
  sinCita?: boolean;
  /** Texto del espejo (por defecto mirrorText); false = no tocar el espejo (quien llama ya lo escribió). */
  espejo?: string | null | false;
  /** No asignar la empresa sin dueño (caminos de texto de antes, que no asignaban). */
  sinAsignar?: boolean;
  /** Intento explícito (si no, se calcula de la racha). */
  intento?: number;
  now?: Date;
  canal?: AgendaCanal;
  cfg?: ProximaAccionConfig;
}

/** Por dónde se registró (actividad.canal). Corrida S: "correo" = desde un enlace de un toque de un aviso (/r/<token>). */
export type AgendaCanal = "portal" | "whatsapp" | "voz" | "correo";

export type ScheduleNextActionResult =
  | {
      ok: true;
      action: NextAction;
      /** El paso pendiente que reemplazó (o null). */
      replaced: NextAction | null;
      /** La empresa no tenía dueño y quedó asignada a quien agendó. */
      assigned: boolean;
      opportunity: Opportunity | null;
      appointment: Appointment | null;
      matchVisit: MatchVisit | null;
      /** Visita de Match ya agendada ese día por ese producto: no se creó otra cita. */
      duplicate: boolean;
      text: string;
    }
  | { ok: false; reason: "no_existe" | "otro_dueno" | "sin_permiso" | "tipo_invalido"; ownerUserId?: number | null; text: string };

/** Resultado de la asignación al agendar (compartido con Match y el bot). */
export type ClaimResult = { ok: true; company: Company; assigned: boolean } | { ok: false; reason: "no_existe" | "otro_dueno" | "sin_permiso"; ownerUserId?: number | null; text: string };

/**
 * La empresa para agendar: si no tiene dueño se asigna a `user` (atómico) y queda la actividad de asignación (hito de
 * las métricas, como `asignarme`). Un vendedor no puede con empresas de otro.
 */
export async function claimForSchedule(store: PortalStore, companyId: number, user: AgendaUser, opts: { now: Date; canal: string; motivo?: string }): Promise<ClaimResult> {
  if (user.rol === "tecnico") return { ok: false, reason: "sin_permiso", text: "Tu rol no puede agendar contactos de venta." };
  let company = await store.getCompany(companyId);
  if (!company) return { ok: false, reason: "no_existe", text: "No encuentro esa empresa." };
  let assigned = false;
  if (company.ownerUserId === null) {
    const claimed = await store.setOwner(company.id, user.id, { onlyIfOwner: null });
    if (claimed) {
      company = claimed;
      assigned = true;
    } else company = (await store.getCompany(company.id)) ?? company;
  }
  if (company.ownerUserId !== user.id && user.rol === "vendedor") {
    const owner = company.ownerUserId !== null ? await store.getUser(company.ownerUserId).catch(() => null) : null;
    return { ok: false, reason: "otro_dueno", ownerUserId: company.ownerUserId, text: `*${company.razonSocial}* ya es de ${owner?.nombre ?? "otro vendedor"}: no puedo agendártela.` };
  }
  if (assigned) {
    await store.addActivity({
      companyId: company.id,
      userId: user.id,
      tipo: "nota",
      texto: `${user.nombre} se asignó la empresa (${opts.motivo ?? "al agendar"}).`,
      canal: opts.canal,
      occurredAt: opts.now,
      data: { evento: "asignacion", ownerUserId: user.id, previousOwnerUserId: null },
    });
  }
  return { ok: true, company, assigned };
}

/**
 * N.º de intento del próximo `tipo` para la empresa: 1 + las últimas tareas cerradas de ese tipo con resultado sin
 * respuesta, seguidas (cuenta hacia atrás hasta una efectiva de cualquier tipo o una del mismo tipo que no fue sin respuesta).
 */
export function intentoDe(closed: Pick<NextAction, "tipo" | "estado" | "resultado" | "doneAt" | "id">[], tipo: string, cfg: ProximaAccionConfig): number {
  const sinResp = new Set(cfg.sinRespuesta);
  const efectivos = new Set(cfg.efectivos);
  const rows = closed.filter((r) => r.doneAt && r.resultado).sort((a, b) => b.doneAt!.getTime() - a.doneAt!.getTime() || b.id - a.id);
  let n = 0;
  for (const r of rows) {
    if (efectivos.has(r.resultado!)) break;
    if (r.tipo !== tipo) continue;
    if (!sinResp.has(r.resultado!)) break;
    n++;
  }
  return n + 1;
}

/** Texto corto de un paso: "Llamar · mié, 12 nov, 10:00" (sin hora: solo el día). */
export function actionShort(cfg: ProximaAccionConfig, a: Pick<NextAction, "tipo" | "dueAt" | "conHora">): string {
  const when = a.conHora ? formatLimaDateTime(a.dueAt) : formatLimaDateTime(a.dueAt).replace(/,\s*\d{1,2}:\d{2}$/, "");
  return `${tipoLabel(cfg, a.tipo)} · ${when}`;
}

export async function scheduleNextAction(store: PortalStore, input: ScheduleNextActionInput): Promise<ScheduleNextActionResult> {
  const cfg = input.cfg ?? agendaConfig();
  const now = input.now ?? new Date();
  const canal = input.canal ?? "portal";
  const { user } = input;
  if (!cfg.tipos.some((t) => t.id === input.tipo) && !isPaso(input.tipo)) return { ok: false, reason: "tipo_invalido", text: "Ese tipo de acción no existe." };
  if (input.companyId === null && isPaso(input.tipo)) return { ok: false, reason: "no_existe", text: "Falta la empresa." };

  let company: Company | null = null;
  let assigned = false;
  if (input.companyId !== null && input.sinAsignar) {
    company = await store.getCompany(input.companyId);
    if (!company) return { ok: false, reason: "no_existe", text: "No encuentro esa empresa." };
  } else if (input.companyId !== null) {
    const claim = await claimForSchedule(store, input.companyId, user, { now, canal });
    if (!claim.ok) return claim;
    company = claim.company;
    assigned = claim.assigned;
  } else if (user.rol === "tecnico") return { ok: false, reason: "sin_permiso", text: "Tu rol no puede agendar tareas de venta." };

  const ownerId = company?.ownerUserId ?? user.id;
  let opportunity: Opportunity | null = null;
  let appointment: Appointment | null = null;
  let matchVisit: MatchVisit | null = null;
  let duplicate = false;
  let nota = input.nota?.trim() || null;
  let origenRef = input.origenRef ?? null;
  let mirrorDone = input.espejo === false;

  if (company && input.tipo === "visita" && !input.sinCita) {
    if (input.productCode) {
      const r = await scheduleMatchVisit(store, { companyId: company.id, productCode: input.productCode, user, startsAt: input.dueAt, lugar: input.lugar ?? null, now, canal });
      if (!r.ok) return r;
      appointment = r.appointment;
      opportunity = r.opportunity;
      matchVisit = r.visit;
      duplicate = r.duplicate;
      nota = nota ?? r.motivo;
      origenRef = origenRef ?? r.visit.productCode;
      mirrorDone = true; // scheduleMatchVisit ya escribió "Visita: <motivo>"
      // scheduleMatchVisit ya creó la tarea de la cita (también la usan Planificar y el bot de Match)
      if (r.action) return { ok: true, action: r.action, replaced: r.replaced ?? null, assigned: assigned || r.assigned, opportunity, appointment, matchVisit, duplicate, text: r.text };
      const [existing] = await store.listNextActions({ appointmentIds: [appointment.id], estado: "pendiente" });
      if (existing) return { ok: true, action: existing, replaced: null, assigned: assigned || r.assigned, opportunity, appointment, matchVisit, duplicate, text: r.text };
    } else if (input.appointmentId) {
      appointment = await store.getAppointment(input.appointmentId);
      if (appointment) {
        const [existing] = await store.listNextActions({ appointmentIds: [appointment.id], estado: "pendiente" });
        if (existing) return { ok: true, action: existing, replaced: null, assigned, opportunity: null, appointment, matchVisit: null, duplicate: true, text: "" };
        opportunity = appointment.opportunityId ? await store.getOpportunity(appointment.opportunityId) : null;
      }
    } else {
      const made = await createVisitAppointment(store, company, { user, startsAt: input.dueAt, lugar: input.lugar ?? null, conTecnico: input.conTecnico ?? false, nota, now, canal });
      appointment = made.appointment;
      opportunity = made.opportunity;
      duplicate = made.duplicate;
      if (duplicate) {
        const [existing] = await store.listNextActions({ appointmentIds: [appointment.id], estado: "pendiente" });
        if (existing) return { ok: true, action: existing, replaced: null, assigned, opportunity, appointment, matchVisit: null, duplicate, text: "" };
      }
    }
  }

  const closed = company && isPaso(input.tipo) ? await store.listNextActions({ companyId: company.id, estado: ["hecha", "no_realizada"] }) : [];
  const intento = input.intento ?? (isPaso(input.tipo) ? intentoDe(closed, input.tipo, cfg) : 1);
  const { action, replaced } = await store.createNextAction(
    {
      companyId: company?.id ?? null,
      opportunityId: input.opportunityId ?? opportunity?.id ?? null,
      contactId: input.contactId ?? null,
      userId: ownerId,
      tipo: input.tipo,
      dueAt: appointment?.startsAt ?? input.dueAt,
      conHora: appointment ? true : (input.conHora ?? false),
      nota,
      origen: input.origen,
      origenRef,
      appointmentId: appointment?.id ?? null,
      intento,
      createdBy: user.id,
      at: now,
    },
    { replacePending: true },
  );
  const saved = action!;
  // corrida S: correo programado de respaldo del aviso a la hora (no espera ni lanza)
  alCambiarTareas(store, [saved.id, replaced?.id], { now }); // corrida U: y el aviso previo si ya entró en su ventana
  if (!mirrorDone) opportunity = (await setMirror(store, saved, typeof input.espejo === "string" ? input.espejo : null)) ?? opportunity;
  const label = tipoLabel(cfg, saved.tipo);
  const lines = [
    `🗓️ ${label}${company ? ` a *${company.razonSocial}*` : ""}: *${actionShort(cfg, saved).split(" · ")[1]}*${saved.nota && saved.tipo !== "visita" ? ` — ${saved.nota}` : ""}.`,
    replaced ? `Reemplaza: ${actionShort(cfg, replaced)}.` : null,
    assigned ? "La empresa quedó asignada a ti." : null,
  ].filter(Boolean);
  // corrida S: invitación por correo de llamadas y tareas con hora (y cancelación de la reemplazada)
  if (saved.tipo !== "visita" || (replaced && replaced.tipo !== "visita")) await calendarioTrasCambio(store, [saved.userId, replaced?.userId], now);
  return { ok: true, action: saved, replaced, assigned, opportunity, appointment, matchVisit, duplicate, text: lines.join("\n") };
}

/**
 * La cita de una visita agendada fuera de Match y del comando `cita` (Agenda, ficha): misma empresa y minuto = la misma
 * cita; si no, la crea como `cita` (oportunidad abierta o nueva, etapa Cita agendada solo hacia adelante, actividad
 * `cita`). La invitación de calendario la manda quien llama.
 */
export async function createVisitAppointment(
  store: PortalStore,
  company: Company,
  o: { user: AgendaUser; startsAt: Date; lugar: string | null; conTecnico: boolean; nota: string | null; now: Date; canal: string; opportunityId?: number | null },
): Promise<{ appointment: Appointment; opportunity: Opportunity; duplicate: boolean }> {
  const from = new Date(Math.floor(o.startsAt.getTime() / 60_000) * 60_000);
  const [dup] = await store.listAppointments({ companyId: company.id, estado: "programada", from, to: new Date(from.getTime() + 60_000) });
  const { opportunity: opp0 } = await store.openOrCreateOpportunity({ companyId: company.id, ownerUserId: company.ownerUserId ?? o.user.id, etapa: "prospecto", createdBy: o.user.id, at: o.now });
  let opportunity = opp0;
  if (dup) return { appointment: dup, opportunity, duplicate: true };
  const appointment = await store.addAppointment({ companyId: company.id, opportunityId: o.opportunityId ?? opportunity.id, userId: company.ownerUserId ?? o.user.id, startsAt: o.startsAt, lugar: o.lugar, conTecnico: o.conTecnico, notas: o.nota, estado: "programada" });
  if (stageIndex(opportunity.etapa) < stageIndex("cita_agendada")) opportunity = (await store.moveStage(opportunity.id, "cita_agendada", o.user.id, o.now)) ?? opportunity;
  await store.addActivity({
    companyId: company.id,
    opportunityId: opportunity.id,
    userId: o.user.id,
    tipo: "cita",
    texto: `Visita agendada para el ${formatLimaDateTime(o.startsAt)}${o.lugar ? ` en ${o.lugar}` : ""}${o.nota ? `: ${o.nota}` : ""}.`,
    canal: o.canal,
    occurredAt: o.now,
    data: { appointmentId: appointment.id, startsAt: o.startsAt.toISOString(), lugar: o.lugar, conTecnico: o.conTecnico },
  });
  return { appointment, opportunity, duplicate: false };
}

/**
 * Los caminos que escriben la próxima acción como TEXTO (reporte del bot, formulario de la ficha): crean o actualizan el
 * paso tipado con el tipo inferido del texto, sin tocar lo que ya escribieron en la oportunidad (espejo = su texto tal
 * cual). Sin fecha: hoy sin hora. Texto vacío: el paso pendiente queda cancelado. Una visita escrita así no crea cita
 * (antes tampoco). Nunca lanza hacia el camino de antes: si falla, lo devuelve como `error`.
 */
export async function scheduleFromText(
  store: PortalStore,
  input: { companyId: number; opportunityId?: number | null; user: AgendaUser; texto: string | null; dueAt: Date | null; origen: NextActionOrigen; now?: Date; canal?: AgendaCanal; cfg?: ProximaAccionConfig },
): Promise<{ action: NextAction | null; replaced: NextAction | null; cancelled: NextAction | null; error?: string }> {
  const now = input.now ?? new Date();
  const cfg = input.cfg ?? agendaConfig();
  try {
    const texto = input.texto?.trim() || null;
    if (!texto) {
      const [pending] = await store.listNextActions({ companyId: input.companyId, estado: "pendiente", esPaso: true });
      if (!pending) return { action: null, replaced: null, cancelled: null };
      const cancelled = await store.updateNextAction(pending.id, { estado: "cancelada", doneAt: now, doneBy: input.user.id }, { onlyIfEstado: "pendiente" });
      alCambiarTareas(store, [cancelled?.id]);
      if (cancelled && cancelled.tipo !== "visita") await calendarioTrasCambio(store, [cancelled.userId], now);
      return { action: null, replaced: null, cancelled };
    }
    const when = input.dueAt ? { dueAt: input.dueAt, conHora: true } : dueAtFor(now, null, cfg.horaSinHora)!;
    const r = await scheduleNextAction(store, {
      companyId: input.companyId,
      opportunityId: input.opportunityId ?? null,
      tipo: inferTipo(texto),
      user: input.user,
      dueAt: when.dueAt,
      conHora: when.conHora,
      nota: texto,
      origen: input.origen,
      sinCita: true,
      sinAsignar: true,
      espejo: false,
      now,
      canal: input.canal,
      cfg,
    });
    if (!r.ok) return { action: null, replaced: null, cancelled: null, error: r.text };
    return { action: r.action, replaced: r.replaced, cancelled: null };
  } catch (err) {
    return { action: null, replaced: null, cancelled: null, error: (err as Error).message };
  }
}

export { mirrorText };
