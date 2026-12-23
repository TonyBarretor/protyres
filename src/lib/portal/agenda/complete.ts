/**
 * Corrida M — hacer y registrar ("¿Cómo te fue?" con un toque).
 *
 * completeNextAction:
 *  - Cierra la tarea pendiente con su resultado (los de config por tipo; las tareas sin resultados quedan "hecha"). Dos
 *    toques seguidos no la cierran dos veces (`ya_cerrada`).
 *  - Deja la actividad de la línea de tiempo (llamada | whatsapp | correo | visita | nota) con
 *    `data = { nextActionId, resultado, intento, motivo }`.
 *  - Propone el siguiente paso según `proximaAccion.siguiente` (proponerSiguiente) y, si viene `siguiente`, lo agenda en
 *    el mismo paso (la empresa no se queda sin próximo paso).
 *  - Contador de intentos: el intento sin respuesta n.º `maxIntentos` (o más) trae `sugerencia` (cambiar de canal o
 *    soltar la empresa). Nunca lo hace solo: soltar es otra acción (soltarEmpresa) que el vendedor elige.
 *  - "Sin interés" (y "Perdido"): pide el motivo (motivosPerdida), lo guarda en la oportunidad y la cierra como perdida.
 *  - Visita "Realizada": la cita queda realizada, las visitas de Match Venta de esa cita quedan reportadas con esta
 *    actividad (avance de Match) y la oportunidad avanza a Visita realizada (solo hacia adelante). "No me recibieron":
 *    la cita queda no realizada (reschedule.ts para "No fui" y "Reprogramar").
 *  - Tareas derivadas (cita sin fila, próxima acción antigua, cotización…): al completarlas se crea su fila y se cierra.
 */
import { calendarioTrasCambio } from "./calendario";
import { stageIndex, stageLabel } from "../stages";
import type { Activity, NextAction, NextActionInput, NextActionTipo, Opportunity, PortalStore } from "../store/types";
import { markMatchVisitsReported } from "../match/schedule";
import { isPaso, motivoLabel, resultadoLabel, resultadosDe, tipoLabel, type OpcionElegir, type ProximaAccionConfig } from "./config";
import { agendaConfig } from "./settings";
import { inDays } from "./fechas";
import { clearMirror } from "./sync";
import { scheduleNextAction, type AgendaCanal, type AgendaUser, type ScheduleNextActionResult } from "./schedule";
import { alCambiarTareas } from "../avisos/disparador/programados";
import { repetirPedirOc } from "../order/sin-oc";
import { formatLimaDay } from "../ui/time";

/** Tarea que la Agenda muestra sin fila propia (select.ts); al completarla, posponerla o reprogramarla se crea la fila. */
export interface DerivedRef {
  tipo: NextActionTipo;
  companyId: number | null;
  opportunityId?: number | null;
  appointmentId?: number | null;
  dueAt: Date;
  conHora?: boolean;
  nota?: string | null;
  origen?: string;
  origenRef?: string | null;
}

/** Siguiente paso propuesto (ya elegido, editable con un toque). */
export type Propuesta =
  | { kind: "paso"; tipo: NextActionTipo; dueAt: Date; conHora: false; enDias: number; intento: number; texto: string }
  | { kind: "elegir"; opciones: OpcionElegir[]; texto: string }
  | { kind: "ninguna" };

/** Tras `maxIntentos` sin respuesta: sugerir otro canal o soltar la empresa (nunca automático). */
export interface Sugerencia {
  intentos: number;
  canales: NextActionTipo[];
  soltar: true;
  texto: string;
}

const ORDINAL = (n: number) => `${n}.${n === 1 || n === 3 ? "er" : n === 2 ? "do" : n === 7 || n === 10 ? "mo" : n === 8 ? "vo" : n === 9 ? "no" : "to"}`;

/** "3.er intento de llamada sin respuesta". */
export function intentoTexto(cfg: ProximaAccionConfig, tipo: string, intento: number): string {
  const what = tipo === "llamar" ? "llamada" : tipo === "whatsapp" ? "WhatsApp" : tipo === "correo" ? "correo" : tipoLabel(cfg, tipo).toLowerCase();
  return `${ORDINAL(intento)} intento de ${what} sin respuesta`;
}

/** El siguiente paso según la regla del resultado (puro). */
export function proponerSiguiente(cfg: ProximaAccionConfig, action: Pick<NextAction, "tipo" | "intento">, resultado: string, now: Date): Propuesta {
  const regla = cfg.siguiente[resultado];
  if (!regla) return { kind: "ninguna" };
  if (regla === "elegir") return { kind: "elegir", opciones: cfg.opcionesElegir, texto: "¿Qué sigue?" };
  const tipo = (regla.tipo === "mismo" ? action.tipo : regla.tipo) as NextActionTipo;
  const sinResp = cfg.sinRespuesta.includes(resultado);
  const intento = sinResp && tipo === action.tipo ? action.intento + 1 : 1;
  const { dueAt } = inDays(now, regla.enDias, cfg.horaSinHora);
  const cuando = regla.enDias === 0 ? "hoy" : regla.enDias === 1 ? "mañana" : `en ${regla.enDias} días`;
  const verbo = tipo === "llamar" && action.tipo === "llamar" ? "Volver a llamar" : tipo === action.tipo && tipo === "visita" ? "Volver a visitar" : resultado === "enviado" ? "Revisar respuesta" : tipoLabel(cfg, tipo);
  return { kind: "paso", tipo, dueAt, conHora: false, enDias: regla.enDias, intento, texto: `${verbo} ${cuando}` };
}

/** Sugerencia tras `maxIntentos` intentos sin respuesta del mismo canal (o null). */
export function sugerenciaIntentos(cfg: ProximaAccionConfig, tipo: string, intento: number, resultado: string): Sugerencia | null {
  if (!cfg.sinRespuesta.includes(resultado) || intento < cfg.maxIntentos) return null;
  const canales = (["llamar", "whatsapp", "correo", "visita"] as NextActionTipo[]).filter((t) => t !== tipo);
  return {
    intentos: intento,
    canales,
    soltar: true,
    texto: `Van ${intento} intentos sin respuesta. Prueba otro canal (${canales.map((c) => tipoLabel(cfg, c)).join(", ")}) o marca la empresa como "sin respuesta" y suéltala.`,
  };
}

const ACTIVITY_TIPO: Record<string, string> = { llamar: "llamada", whatsapp: "whatsapp", correo: "correo", visita: "visita", encuesta: "llamada" };

export interface CompleteNextActionInput {
  /** La tarea; o `derived` para una tarea sin fila (se crea y se cierra). */
  actionId?: number;
  derived?: DerivedRef;
  user: AgendaUser;
  /** Resultado de un toque (config.resultados[tipo]); en tareas sin resultados se omite ("hecha"). */
  resultado?: string | null;
  /** Motivo (Sin interés / Perdido: motivosPerdida). */
  motivo?: string | null;
  nota?: string | null;
  /** "Sin interés": guarda el motivo en la oportunidad y la cierra como perdida. */
  sinInteres?: boolean;
  /** El siguiente paso, agendado en el mismo paso (lo propuesto o lo que eligió el vendedor). */
  siguiente?: { tipo: NextActionTipo; dueAt: Date; conHora?: boolean; nota?: string | null; contactId?: number | null } | null;
  now?: Date;
  canal?: AgendaCanal;
  cfg?: ProximaAccionConfig;
  /**
   * La actividad que ya cuenta este contacto (el reporte del bot: "llamé a Ancro, no contestó"): no se crea otra. Quien
   * llama la guardó con `data = { nextActionId, tipoAccion, resultado, intento }`.
   */
  activity?: Activity | null;
}

export type CompleteNextActionResult =
  | {
      ok: true;
      action: NextAction;
      activity: Activity;
      /** Intento de este registro (en la racha del canal). */
      intento: number;
      /** Contestó / Respondió / Realizada: ofrecer completar el sondeo (nunca obligatorio). */
      efectivo: boolean;
      propuesta: Propuesta;
      sugerencia: Sugerencia | null;
      siguiente: ScheduleNextActionResult | null;
      opportunity: Opportunity | null;
      text: string;
    }
  | { ok: false; reason: "no_existe" | "ya_cerrada" | "sin_permiso" | "resultado_invalido" | "falta_motivo" | "otro_dueno" | "tipo_invalido"; text: string };

/** Crea la fila de una tarea derivada (la cita sin fila, la próxima acción antigua, la cotización pendiente…). */
export async function materialize(store: PortalStore, d: DerivedRef, user: AgendaUser, now: Date): Promise<NextAction> {
  if (d.appointmentId) {
    const [linked] = await store.listNextActions({ appointmentIds: [d.appointmentId], estado: "pendiente" });
    if (linked) return linked;
  }
  const company = d.companyId !== null ? await store.getCompany(d.companyId) : null;
  const input: NextActionInput = {
    companyId: d.companyId,
    opportunityId: d.opportunityId ?? null,
    userId: company?.ownerUserId ?? user.id,
    tipo: d.tipo,
    dueAt: d.dueAt,
    conHora: d.conHora ?? false,
    nota: d.nota ?? null,
    origen: d.origen ?? "sistema",
    origenRef: d.origenRef ?? null,
    appointmentId: d.appointmentId ?? null,
    createdBy: user.id,
    at: now,
  };
  // una derivada nunca reemplaza el paso pendiente de la empresa: si ya hay uno (p. ej. una cita de antes y una llamada
  // agendada), la derivada queda como tarea aparte (no es "el" paso)
  const first = await store.createNextAction(input, { replacePending: false });
  if (first.action) return first.action;
  const second = await store.createNextAction({ ...input, esPaso: false }, { replacePending: false });
  return second.action!;
}

function canTouch(user: AgendaUser, a: NextAction): boolean {
  if (user.rol === "supervisor" || user.rol === "admin") return true;
  if (user.rol === "vendedor") return a.userId === user.id || a.userId === null;
  return false;
}

/** La oportunidad de una tarea: la suya o, si no tiene o ya se cerró, la abierta de su empresa. */
export async function oportunidadDe(store: PortalStore, action: Pick<NextAction, "companyId" | "opportunityId">): Promise<Opportunity | null> {
  if (action.companyId === null) return null;
  const own = action.opportunityId ? await store.getOpportunity(action.opportunityId) : null;
  return own && !own.closedAt ? own : store.getOpenOpportunity(action.companyId);
}

/**
 * El siguiente paso de una tarea ya registrada (`action` cerrada con `resultado`): misma empresa, contacto, origen y
 * oportunidad abierta; el intento sigue la racha si el resultado fue sin respuesta y el paso es del mismo canal. Lo usa
 * completeNextAction (en el mismo toque) y el enlace de un toque del correo (después de registrar: avisos/resolver.ts).
 */
export async function agendarSiguiente(
  store: PortalStore,
  input: {
    action: NextAction;
    resultado: string;
    opportunity: Opportunity | null;
    siguiente: NonNullable<CompleteNextActionInput["siguiente"]>;
    user: AgendaUser;
    now: Date;
    canal: AgendaCanal;
    cfg: ProximaAccionConfig;
  },
): Promise<ScheduleNextActionResult> {
  const { action, siguiente, opportunity, cfg } = input;
  const sameStreak = cfg.sinRespuesta.includes(input.resultado) && siguiente.tipo === action.tipo;
  return scheduleNextAction(store, {
    companyId: action.companyId,
    tipo: siguiente.tipo,
    user: input.user,
    dueAt: siguiente.dueAt,
    conHora: siguiente.conHora ?? false,
    nota: siguiente.nota ?? null,
    contactId: siguiente.contactId ?? action.contactId,
    opportunityId: opportunity && !opportunity.closedAt ? opportunity.id : null,
    origen: action.origen,
    origenRef: action.origenRef,
    intento: sameStreak ? action.intento + 1 : isPaso(siguiente.tipo) ? undefined : 1,
    now: input.now,
    canal: input.canal,
    cfg,
  });
}

export async function completeNextAction(store: PortalStore, input: CompleteNextActionInput): Promise<CompleteNextActionResult> {
  const cfg = input.cfg ?? agendaConfig();
  const now = input.now ?? new Date();
  const canal = input.canal ?? "portal";
  const { user } = input;
  let action = input.actionId ? await store.getNextAction(input.actionId) : input.derived ? await materialize(store, input.derived, user, now) : null;
  if (!action) return { ok: false, reason: "no_existe", text: "No encuentro esa tarea." };
  if (action.estado !== "pendiente") return { ok: false, reason: "ya_cerrada", text: "Esa tarea ya estaba registrada." };
  if (!canTouch(user, action)) return { ok: false, reason: "sin_permiso", text: "Esa tarea es de otro vendedor." };

  const opciones = resultadosDe(cfg, action.tipo);
  const resultado = input.resultado?.trim() || (opciones.length ? null : "hecha");
  if (!resultado || (opciones.length && !opciones.some((o) => o.id === resultado))) return { ok: false, reason: "resultado_invalido", text: `¿Cómo te fue? Elige: ${opciones.map((o) => o.etiqueta).join(" · ")}.` };
  const sinInteres = !!input.sinInteres;
  const motivo = input.motivo?.trim() || null;
  if (sinInteres && !motivo) return { ok: false, reason: "falta_motivo", text: `¿Por qué no le interesa? ${cfg.motivosPerdida.map((m) => m.etiqueta).join(" · ")}.` };

  const noRealizada = action.tipo === "visita" && resultado === "no_me_recibieron";
  const closed = await store.updateNextAction(
    action.id,
    { estado: noRealizada ? "no_realizada" : "hecha", resultado, motivo: noRealizada ? (motivo ?? "no_me_recibieron") : motivo, doneAt: now, doneBy: user.id, ...(input.nota?.trim() ? { nota: [action.nota, input.nota.trim()].filter(Boolean).join(" · ") } : {}) },
    { onlyIfEstado: "pendiente" },
  );
  if (!closed) return { ok: false, reason: "ya_cerrada", text: "Esa tarea ya estaba registrada." };
  action = closed;
  alCambiarTareas(store, [closed.id]); // corrida S: cancela su correo programado si tenía
  // corrida T (A): "Pedir OC" se repite hasta que llega el n° de OC (pedido aprobado por correo)
  const repetida = await repetirPedirOc(store, closed, now).catch(() => null);

  const efectivo = cfg.efectivos.includes(resultado);
  const intento = action.intento;
  const sinResp = cfg.sinRespuesta.includes(resultado);
  const label = tipoLabel(cfg, action.tipo);
  const resLabel = opciones.length ? resultadoLabel(cfg, action.tipo, resultado) : "Hecho";
  const motivoTxt = motivoLabel(sinInteres ? cfg.motivosPerdida : cfg.motivosNoFui, motivo);

  let opportunity = await oportunidadDe(store, action);

  let activity: Activity | null = input.activity ?? null;
  if (action.companyId !== null && !activity) {
    const texto = [
      `${label}: ${resLabel}${sinResp ? ` (${intentoTexto(cfg, action.tipo, intento)})` : ""}.`,
      sinInteres ? `Sin interés${motivoTxt ? `: ${motivoTxt}` : ""}.` : null,
      input.nota?.trim() || null,
    ]
      .filter(Boolean)
      .join(" ");
    activity = await store.addActivity({
      companyId: action.companyId,
      opportunityId: opportunity?.id ?? action.opportunityId,
      userId: user.id,
      tipo: ACTIVITY_TIPO[action.tipo] ?? "nota",
      texto,
      canal,
      occurredAt: now,
      data: { nextActionId: action.id, tipoAccion: action.tipo, resultado, intento, motivo, ...(action.appointmentId ? { appointmentId: action.appointmentId } : {}) },
    });
  }

  // visita: la cita y el avance de Match Venta
  if (action.tipo === "visita" && action.appointmentId) {
    if (resultado === "realizada") {
      const visits = await store.listMatchVisits({ appointmentIds: [action.appointmentId], pending: true });
      if (visits.length && activity) await markMatchVisitsReported(store, visits, activity.id, now);
      await store.updateAppointment(action.appointmentId, { estado: "realizada" });
    } else if (noRealizada) await store.updateAppointment(action.appointmentId, { estado: "no_realizada" });
  }
  if (opportunity && action.tipo === "visita" && resultado === "realizada" && stageIndex(opportunity.etapa) < stageIndex("visita_realizada")) {
    opportunity = (await store.moveStage(opportunity.id, "visita_realizada", user.id, now)) ?? opportunity;
  }
  if (opportunity && sinInteres) {
    opportunity = (await store.updateOpportunity(opportunity.id, { motivoPerdida: motivo })) ?? opportunity;
    if (!opportunity.closedAt) opportunity = (await store.moveStage(opportunity.id, "cerrado_perdido", user.id, now)) ?? opportunity;
  }

  const propuesta = sinInteres ? ({ kind: "ninguna" } as const) : proponerSiguiente(cfg, action, resultado, now);
  const sugerencia = sugerenciaIntentos(cfg, action.tipo, intento, resultado);

  let siguiente: ScheduleNextActionResult | null = null;
  if (input.siguiente && !sinInteres) siguiente = await agendarSiguiente(store, { action, resultado, opportunity, siguiente: input.siguiente, user, now, canal, cfg });
  if (!siguiente?.ok && action.esPaso) await clearMirror(store, action);
  // corrida S: la invitación por correo de una llamada o tarea con hora se cancela al completarla
  if (action.tipo !== "visita" && action.conHora) await calendarioTrasCambio(store, [action.userId], now);

  const lines = [
    `✔ ${label}: *${resLabel}*${sinResp ? ` — ${intentoTexto(cfg, action.tipo, intento)}` : ""}.`,
    sinInteres && opportunity ? `Oportunidad: *${stageLabel(opportunity.etapa)}*${motivoTxt ? ` (motivo: ${motivoTxt})` : ""}.` : null,
    siguiente?.ok ? siguiente.text : propuesta.kind !== "ninguna" ? `Siguiente: ${propuesta.texto}.` : null,
    sugerencia?.texto ?? null,
    repetida ? `La OC sigue sin llegar: la vuelvo a agendar para el ${formatLimaDay(repetida.dueAt)}.` : null,
  ].filter(Boolean);
  return { ok: true, action, activity: activity!, intento, efectivo, propuesta, sugerencia, siguiente, opportunity, text: lines.join("\n") };
}

/**
 * "Sin respuesta, soltar": lo que el vendedor elige tras la sugerencia de intentos (nunca automático). Libera la empresa
 * (atómico: solo si sigue siendo suya), cancela su paso pendiente y deja la actividad.
 */
export async function soltarEmpresa(store: PortalStore, input: { companyId: number; user: AgendaUser; now?: Date; canal?: AgendaCanal }): Promise<{ ok: boolean; text: string }> {
  const now = input.now ?? new Date();
  const company = await store.getCompany(input.companyId);
  if (!company) return { ok: false, text: "No encuentro esa empresa." };
  const owner = company.ownerUserId;
  if (owner === null) return { ok: false, text: "La empresa ya no tiene dueño." };
  if (input.user.rol === "vendedor" && owner !== input.user.id) return { ok: false, text: "Esa empresa es de otro vendedor." };
  const released = await store.setOwner(company.id, null, { onlyIfOwner: owner });
  if (!released) return { ok: false, text: "No pude soltarla (cambió de dueño entretanto)." };
  const afectados: (number | null)[] = [];
  for (const p of await store.listNextActions({ companyId: company.id, estado: "pendiente" })) {
    const c = await store.updateNextAction(p.id, { estado: "cancelada", motivo: "sin_respuesta", doneAt: now, doneBy: input.user.id }, { onlyIfEstado: "pendiente" });
    if (c) await clearMirror(store, c);
    alCambiarTareas(store, [c?.id]);
    if (c && c.tipo !== "visita" && c.conHora) afectados.push(c.userId);
  }
  await calendarioTrasCambio(store, afectados, now);
  await store.addActivity({ companyId: company.id, userId: input.user.id, tipo: "nota", texto: `Sin respuesta: ${input.user.nombre} soltó la empresa.`, canal: input.canal ?? "portal", occurredAt: now, data: { evento: "soltar", motivo: "sin_respuesta", previousOwnerUserId: owner } });
  return { ok: true, text: `Solté *${company.razonSocial}*: queda sin dueño.` };
}

/**
 * "Cambiar etapa" a Perdido (o "Sin interés" fuera de una tarea): pide el motivo (motivosPerdida), lo guarda en la
 * oportunidad y la cierra; deja la actividad. Sin motivo no cierra (`falta_motivo`).
 */
export async function perderOportunidad(
  store: PortalStore,
  input: { opportunityId: number; user: AgendaUser; motivo: string | null; now?: Date; canal?: AgendaCanal; cfg?: ProximaAccionConfig },
): Promise<{ ok: true; opportunity: Opportunity; text: string } | { ok: false; reason: "no_existe" | "falta_motivo"; text: string }> {
  const cfg = input.cfg ?? agendaConfig();
  const now = input.now ?? new Date();
  const motivo = input.motivo?.trim() || null;
  if (!motivo) return { ok: false, reason: "falta_motivo", text: `¿Por qué se perdió? ${cfg.motivosPerdida.map((m) => m.etiqueta).join(" · ")}.` };
  let opp = await store.getOpportunity(input.opportunityId);
  if (!opp) return { ok: false, reason: "no_existe", text: "Oportunidad no encontrada." };
  const from = opp.etapa;
  opp = (await store.updateOpportunity(opp.id, { motivoPerdida: motivo })) ?? opp;
  opp = (await store.moveStage(opp.id, "cerrado_perdido", input.user.id, now)) ?? opp;
  const label = motivoLabel(cfg.motivosPerdida, motivo);
  await store.addActivity({
    companyId: opp.companyId,
    opportunityId: opp.id,
    userId: input.user.id,
    tipo: "etapa",
    texto: `Etapa: ${stageLabel(from)} → ${stageLabel("cerrado_perdido")} (motivo: ${label}).`,
    canal: input.canal ?? "portal",
    occurredAt: now,
    data: { motivoPerdida: motivo },
  });
  return { ok: true, opportunity: opp, text: `Oportunidad perdida (motivo: ${label}).` };
}
