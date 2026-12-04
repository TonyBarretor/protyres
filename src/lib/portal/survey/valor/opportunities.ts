/**
 * Corrida N — oportunidades que deja la encuesta de valor:
 *   inspeccion:  pidió la inspección gratuita de su flota (nombre, celular y horario) -> "Agendar" crea la cita con el
 *                mecanismo existente (appointments, como Match Venta y el comando `cita`): con el Dpto. Técnico, etapa
 *                Cita agendada solo hacia adelante, próxima acción en la fecha de la cita y actividad `cita`.
 *   menos_mitad: nos da menos de la mitad de su compra de llantas (pregunta 7).
 *   detractor:   recomendación 0–6 (pregunta 9): llamar.
 * Parciales incluidas (quien pidió la inspección y no terminó sigue siendo un pedido). Sin las de prueba.
 *
 * "Anotar próxima acción" (applyValorFollowUp) usa la oportunidad abierta de la empresa (o la crea en Prospecto, sin
 * duplicar: openOrCreateOpportunity) y:
 *   - si no tiene próxima acción, la fija con hoy como fecha;
 *   - si su próxima acción la puso antes la encuesta (empieza con "Encuesta de valor:"), la reemplaza solo si la nueva es
 *     de igual o mayor prioridad (inspección > detractor > menos de la mitad);
 *   - si la escribió el vendedor, NO se pisa (como deliverToSeller de la encuesta de entrega): queda como tarea en la
 *     actividad y se avisa.
 * Siempre queda una actividad `tarea` con data.encuestaValor = { responseId, kind } (así la lista sabe qué ya se anotó).
 * Agendar sí fija la próxima acción aunque hubiera otra: es una cita con fecha (igual que Match Venta y `cita`).
 */
import { canEditCompany } from "../../auth/permissions";
import { stageIndex } from "../../stages";
import type { Activity, Appointment, Company, Opportunity, PortalStore, PortalUser } from "../../store/types";
import { addDays, formatLimaDateTime, limaStartOfDay } from "../../ui/time";
import { opcionLabel, type ValorConfig } from "./config";
import type { ValorItem } from "./dataset";
import { MENOS_DE_LA_MITAD } from "./metrics";
import { cargoDe, empresaDe } from "./themes";

export type ValorOpportunityKind = "inspeccion" | "detractor" | "menos_mitad";
export const OPPORTUNITY_KINDS: ValorOpportunityKind[] = ["inspeccion", "detractor", "menos_mitad"];
export const OPPORTUNITY_LABEL: Record<ValorOpportunityKind, string> = {
  inspeccion: "Pidieron la inspección gratuita",
  detractor: "Detractores (0 a 6) para llamar",
  menos_mitad: "Nos dan menos de la mitad de su compra",
};
const PRIORITY: Record<ValorOpportunityKind, number> = { inspeccion: 3, detractor: 2, menos_mitad: 1 };

export const VALOR_ACTION_PREFIX = "Encuesta de valor:";
const ACTION_START: Record<ValorOpportunityKind, string> = {
  inspeccion: `${VALOR_ACTION_PREFIX} agendar la inspección`,
  detractor: `${VALOR_ACTION_PREFIX} llamar`,
  menos_mitad: `${VALOR_ACTION_PREFIX} conversar`,
};
export const INSPECTION_NOTE_PREFIX = "Inspección gratuita (encuesta de valor)";

export interface ValorOpportunity {
  kind: ValorOpportunityKind;
  responseId: number;
  companyId: number | null;
  ownerUserId: number | null;
  empresa: string;
  cargo: string;
  estado: "parcial" | "completa";
  nombre: string | null;
  celular: string | null;
  horario: string | null;
  nps: number | null;
  porque: string | null;
  participacion: string | null;
  masCompra: string[];
  /** Texto de la próxima acción que se anotaría. */
  accion: string;
  updatedAt: Date;
}

/** Cierra la frase con punto sin duplicarlo ("… S.A.C." no lleva otro). */
const sentence = (s: string) => (s.endsWith(".") ? s : `${s}.`);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

export function valorActionText(kind: ValorOpportunityKind, o: Pick<ValorOpportunity, "nombre" | "celular" | "horario" | "nps" | "porque" | "participacion" | "masCompra">): string {
  if (kind === "inspeccion") {
    const quien = [o.nombre, o.celular].filter(Boolean).join(", ");
    return `${ACTION_START.inspeccion} gratuita que pidió${quien ? ` ${quien}` : ""}${o.horario ? ` (mejor horario: ${o.horario})` : ""}.`;
  }
  if (kind === "detractor") return `${ACTION_START.detractor}: nos dio ${o.nps}/10 en recomendación${o.porque ? ` («${clip(o.porque, 90)}»)` : ""}.`;
  const falta = o.masCompra.filter((x) => x !== "Ya les compro casi todo");
  return `${ACTION_START.menos_mitad} qué le falta para comprarnos más: nos compra ${(o.participacion ?? "menos de la mitad").toLowerCase()}${falta.length ? ` (pide: ${falta.join(", ").toLowerCase()})` : ""}.`;
}

/** Tipo de una próxima acción puesta por la encuesta (null si la escribió otra persona). */
export function valorActionKind(text: string | null | undefined): ValorOpportunityKind | null {
  if (!text) return null;
  return OPPORTUNITY_KINDS.find((k) => text.startsWith(ACTION_START[k])) ?? null;
}

export function listValorOpportunities(items: ValorItem[], cfg: ValorConfig): Record<ValorOpportunityKind, ValorOpportunity[]> {
  const out: Record<ValorOpportunityKind, ValorOpportunity[]> = { inspeccion: [], detractor: [], menos_mitad: [] };
  for (const it of items) {
    const a = it.r.answers;
    const base = {
      responseId: it.r.id,
      companyId: it.r.companyId,
      ownerUserId: it.company?.ownerUserId ?? null,
      empresa: empresaDe(it),
      cargo: cargoDe(it, cfg),
      estado: it.r.estado,
      nombre: a.inspeccionNombre?.trim() || null,
      celular: a.inspeccionCelular?.trim() || null,
      horario: a.inspeccionHorario?.trim() || null,
      nps: typeof a.nps === "number" ? a.nps : null,
      porque: a.npsPorque?.trim() || null,
      participacion: a.participacion ? opcionLabel("participacion", a.participacion, cfg) : null,
      masCompra: (a.masCompra ?? []).map((id) => (id === "otro" && a.masCompraOtro?.trim() ? a.masCompraOtro.trim() : opcionLabel("masCompra", id, cfg))),
      updatedAt: it.r.updatedAt,
    };
    const add = (kind: ValorOpportunityKind) => out[kind].push({ kind, ...base, accion: valorActionText(kind, base) });
    if (a.inspeccion === "si") add("inspeccion");
    if (base.nps !== null && base.nps <= 6) add("detractor");
    if (a.participacion && MENOS_DE_LA_MITAD.has(a.participacion)) add("menos_mitad");
  }
  for (const k of OPPORTUNITY_KINDS) out[k].sort((x, y) => (k === "detractor" ? (x.nps ?? 0) - (y.nps ?? 0) : 0) || y.updatedAt.getTime() - x.updatedAt.getTime());
  return out;
}

/** Claves `${responseId}:${kind}` ya anotadas (actividad con data.encuestaValor). */
export function notedFollowUps(activities: Pick<Activity, "data">[]): Set<string> {
  const out = new Set<string>();
  for (const a of activities) {
    const ev = (a.data as { encuestaValor?: { responseId?: unknown; kind?: unknown } } | null)?.encuestaValor;
    if (ev && typeof ev.responseId === "number" && typeof ev.kind === "string") out.add(`${ev.responseId}:${ev.kind}`);
  }
  return out;
}

type Actor = Pick<PortalUser, "id" | "nombre" | "rol" | "activo">;

/** Puede anotar o agendar: quien puede editar la empresa, o un vendedor si la empresa no tiene dueño. */
export function canActOnValor(user: Actor, company: Pick<Company, "ownerUserId">): boolean {
  if (canEditCompany(user, company)) return true;
  return user.activo && user.rol === "vendedor" && company.ownerUserId === null;
}

async function loadTarget(store: PortalStore, responseId: number, user: Actor): Promise<{ ok: true; item: ValorItem; company: Company } | { ok: false; text: string }> {
  const r = await store.getValueResponse(responseId);
  if (!r || r.esPrueba) return { ok: false, text: "No encuentro esa respuesta." };
  if (r.companyId === null) return { ok: false, text: "La respuesta vino del enlace general sin empresa: enlázala a una empresa primero." };
  const company = await store.getCompany(r.companyId);
  if (!company) return { ok: false, text: "No encuentro la empresa de esa respuesta." };
  if (!canActOnValor(user, company)) return { ok: false, text: "Esa empresa es de otro vendedor." };
  return { ok: true, item: { r, company }, company };
}

export type FollowUpResult =
  | { ok: true; status: "creada" | "actualizada" | "conservada" | "igual"; opportunity: Opportunity; text: string }
  | { ok: false; text: string };

export async function applyValorFollowUp(
  store: PortalStore,
  input: { responseId: number; kind: ValorOpportunityKind; user: Actor; cfg: ValorConfig; now?: Date },
): Promise<FollowUpResult> {
  const now = input.now ?? new Date();
  const t = await loadTarget(store, input.responseId, input.user);
  if (!t.ok) return t;
  const opp = listValorOpportunities([t.item], input.cfg)[input.kind][0];
  if (!opp) return { ok: false, text: "Esa respuesta ya no corresponde a esta oportunidad." };
  const { opportunity: open } = await store.openOrCreateOpportunity({ companyId: t.company.id, ownerUserId: t.company.ownerUserId ?? input.user.id, etapa: "prospecto", createdBy: input.user.id, at: now });
  let opportunity = open;
  const prevKind = valorActionKind(open.proximaAccion);
  let status: "creada" | "actualizada" | "conservada" | "igual";
  if (open.proximaAccion === opp.accion) status = "igual";
  else if (!open.proximaAccion) status = "creada";
  else if (prevKind && PRIORITY[input.kind] >= PRIORITY[prevKind]) status = "actualizada";
  else status = "conservada";
  if (status === "creada" || status === "actualizada") opportunity = (await store.updateOpportunity(open.id, { proximaAccion: opp.accion, proximaAccionAt: now })) ?? open;
  if (status !== "igual") {
    await store.addActivity({
      companyId: t.company.id,
      opportunityId: opportunity.id,
      userId: input.user.id,
      tipo: "tarea",
      texto: opp.accion,
      canal: "portal",
      occurredAt: now,
      data: { encuestaValor: { responseId: input.responseId, kind: input.kind } },
    });
  }
  const text =
    status === "conservada"
      ? `${t.company.razonSocial} ya tenía otra próxima acción («${clip(open.proximaAccion ?? "", 80)}»): no la cambié; quedó anotada como tarea.`
      : status === "igual"
        ? `${t.company.razonSocial} ya tenía esa próxima acción.`
        : sentence(`Próxima acción ${status === "creada" ? "anotada" : "actualizada"} en ${t.company.razonSocial}`);
  return { ok: true, status, opportunity, text };
}

export type ScheduleInspectionResult =
  | { ok: true; appointment: Appointment; opportunity: Opportunity; duplicate: boolean; assigned: boolean; text: string }
  | { ok: false; text: string };

/** Fecha por defecto del formulario Agendar: el próximo día hábil (lunes a sábado) a las 9:00 de Lima. */
export function defaultInspectionDate(now: Date): Date {
  let d = addDays(limaStartOfDay(now), 1);
  if (new Date(d.getTime() + 12 * 3600_000).getUTCDay() === 0) d = addDays(d, 1);
  return new Date(d.getTime() + 9 * 3600_000);
}

export async function scheduleValorInspection(
  store: PortalStore,
  input: { responseId: number; user: Actor; startsAt: Date; lugar?: string | null; cfg: ValorConfig; now?: Date },
): Promise<ScheduleInspectionResult> {
  const now = input.now ?? new Date();
  const t = await loadTarget(store, input.responseId, input.user);
  if (!t.ok) return t;
  const opp = listValorOpportunities([t.item], input.cfg).inspeccion[0];
  if (!opp) return { ok: false, text: "Esa respuesta no pidió la inspección gratuita." };
  if (input.user.rol === "tecnico") return { ok: false, text: "Tu rol no puede agendar visitas de venta." };
  let company = t.company;
  let assigned = false;
  if (company.ownerUserId === null) {
    // atómico, como Match Venta: de dos vendedores a la vez, solo uno la toma
    const claimed = await store.setOwner(company.id, input.user.id, { onlyIfOwner: null });
    if (claimed) {
      company = claimed;
      assigned = true;
      await store.addActivity({ companyId: company.id, userId: input.user.id, tipo: "nota", texto: `${input.user.nombre} se asignó la empresa (al agendar la inspección de la encuesta de valor).`, canal: "portal", occurredAt: now, data: { evento: "asignacion", ownerUserId: input.user.id, previousOwnerUserId: null } });
    } else {
      company = (await store.getCompany(company.id)) ?? company;
      if (!canEditCompany(input.user, company)) return { ok: false, text: `${company.razonSocial} ya es de otro vendedor.` };
    }
  }
  const { opportunity: open } = await store.openOrCreateOpportunity({ companyId: company.id, ownerUserId: company.ownerUserId ?? input.user.id, etapa: "prospecto", createdBy: input.user.id, at: now });
  let opportunity = open;
  const pending = await store.listAppointments({ companyId: company.id, estado: "programada", from: limaStartOfDay(now) });
  const dup = pending.find((a) => a.notas?.startsWith(INSPECTION_NOTE_PREFIX));
  if (dup) return { ok: true, appointment: dup, opportunity, duplicate: true, assigned, text: `${company.razonSocial} ya tiene la inspección agendada para el ${formatLimaDateTime(dup.startsAt)}.` };
  const quien = [opp.nombre, opp.celular, opp.horario ? `mejor horario: ${opp.horario}` : null].filter(Boolean).join(" · ");
  const notas = `${INSPECTION_NOTE_PREFIX}${quien ? `: ${quien}` : ""}`;
  const appointment = await store.addAppointment({ companyId: company.id, opportunityId: opportunity.id, userId: input.user.id, startsAt: input.startsAt, lugar: input.lugar ?? null, conTecnico: true, notas, estado: "programada" });
  if (stageIndex(opportunity.etapa) < stageIndex("cita_agendada")) opportunity = (await store.moveStage(opportunity.id, "cita_agendada", input.user.id, now)) ?? opportunity;
  opportunity = (await store.updateOpportunity(opportunity.id, { proximaAccion: `Inspección gratuita de la flota${quien ? ` (${quien})` : ""}`, proximaAccionAt: input.startsAt })) ?? opportunity;
  await store.addActivity({
    companyId: company.id,
    opportunityId: opportunity.id,
    userId: input.user.id,
    tipo: "cita",
    texto: `Inspección gratuita agendada para el ${formatLimaDateTime(input.startsAt)} (la pidió en la encuesta de valor${quien ? `: ${quien}` : ""}).`,
    canal: "portal",
    occurredAt: now,
    data: { appointmentId: appointment.id, startsAt: input.startsAt.toISOString(), encuestaValor: { responseId: input.responseId, kind: "inspeccion" } },
  });
  return { ok: true, appointment, opportunity, duplicate: false, assigned, text: `Inspección de ${company.razonSocial} agendada para el ${formatLimaDateTime(input.startsAt)}.${assigned ? " La empresa quedó asignada a ti." : ""}` };
}
