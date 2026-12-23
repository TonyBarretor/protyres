/**
 * Corrida M (bot) — el reporte del bot ("llamé a Ancro, no contestó", "le escribí a Civa y respondió…") cierra el paso
 * pendiente de la empresa con completeNextAction (agenda/complete.ts) dentro del flujo de reporte de siempre
 * (bot/report.ts, saveFull): no hay un flujo paralelo.
 *
 *  - planCierre (antes de guardar la actividad del reporte): el canal del contacto (canalDeReporte), el resultado de un
 *    toque (resultadoDeReporte) y qué tarea cierra: el paso pendiente si es del mismo canal; si no, una tarea nueva del
 *    canal creada y cerrada en el acto (materialize), para que el contador de intentos y la línea de tiempo cuenten
 *    también los contactos que no estaban agendados. Un reporte de visita solo cierra una visita pendiente.
 *  - La actividad del reporte ES la del contacto (`data = { nextActionId, tipoAccion, resultado, intento }`): no se
 *    crea una segunda (completeNextAction con `activity`).
 *  - cerrarDelReporte: cierra, y "sin interés" con su motivo dicho cierra la oportunidad como perdida (perderOportunidad);
 *    sin motivo, quien llama lo pide con un toque (pedirMotivoPerdida).
 *  - ofrecerSiguiente: el siguiente paso propuesto (proximaAccion.siguiente) con botones *Sí, agendar* / *Otra fecha* /
 *    *No, por ahora* (o *Soltar empresa* tras maxIntentos sin respuesta); con "elegir", la lista de opcionesElegir más
 *    *Completar sondeo* si al sondeo le faltan claves (corrida P; nunca obligatorio). Las respuestas (también por voz) las
 *    atiende bot/commands/agenda.ts.
 */
import { agendaConfig } from "../agenda/settings";
import { completeNextAction, intentoTexto, materialize, perderOportunidad, type CompleteNextActionResult } from "../agenda/complete";
import { intentoDe } from "../agenda/schedule";
import { motivoLabel, resultadoLabel, tipoLabel } from "../agenda/config";
import { cargarSondeo } from "../sondeo/service";
import { etapaDeEmpresa } from "../companies/etapa";
import { canEditCentro } from "../centro/permisos";
import type { Activity, Company, NextAction, PortalStore, PortalUser } from "../store/types";
import { formatLimaDateTime } from "../ui/time";
import { canalDeReporte, motivoPerdidaDe, resultadoDeReporte, sinInteresDe, type CanalContacto } from "./agenda-text";
import { shortName } from "./companies";
import { replyButtons, replyList, type PortalContext } from "./registry";
import { setPending, type PendingStep } from "./state";

export interface CierrePlan {
  action: NextAction;
  canal: CanalContacto;
  resultado: string;
  intento: number;
  /** El paso pendiente de la empresa es de otro canal (sigue pendiente; no se propone otro). */
  otroPendiente: NextAction | null;
  sinInteres: boolean;
  /** Motivo de "sin interés" dicho en el reporte (id de motivosPerdida) o null. */
  motivo: string | null;
  /** Para la actividad del reporte. */
  data: Record<string, unknown>;
}

const ACTIVITY_TIPO: Record<CanalContacto, string> = { llamar: "llamada", whatsapp: "whatsapp", correo: "correo", visita: "visita" };

/** El tipo de la actividad del reporte cuando cierra un contacto (un WhatsApp o un correo dejan de ser "nota"). */
export function activityTipoDe(plan: Pick<CierrePlan, "canal">, tipoReporte: string): string {
  return plan.canal === "whatsapp" || plan.canal === "correo" ? ACTIVITY_TIPO[plan.canal] : tipoReporte;
}

const canTouch = (user: Pick<PortalUser, "id" | "rol">, a: NextAction) => user.rol === "supervisor" || user.rol === "admin" || (user.rol === "vendedor" && (a.userId === user.id || a.userId === null));

/** Qué cierra el reporte (null = nada: una nota sin canal, una visita sin visita pendiente, una tarea de otro). */
export async function planCierre(
  store: PortalStore,
  input: { company: Company; opportunityId: number | null; user: Pick<PortalUser, "id" | "nombre" | "rol">; text: string; tipoReporte: string; at: Date; now: Date },
): Promise<CierrePlan | null> {
  const cfg = agendaConfig();
  const canal = canalDeReporte(input.text, input.tipoReporte);
  if (!canal) return null;
  const [pending] = await store.listNextActions({ companyId: input.company.id, estado: "pendiente", esPaso: true });
  let action: NextAction | null = null;
  let otroPendiente: NextAction | null = null;
  if (pending && pending.tipo === canal) {
    if (!canTouch(input.user, pending)) return null;
    action = pending;
  } else if (canal === "visita") {
    return null; // una visita sin visita agendada: el reporte de siempre (sin tarea)
  } else {
    otroPendiente = pending ?? null;
    const closed = await store.listNextActions({ companyId: input.company.id, estado: ["hecha", "no_realizada"] });
    const intento = intentoDe(closed, canal, cfg);
    const made = await materialize(store, { tipo: canal, companyId: input.company.id, opportunityId: input.opportunityId, dueAt: input.at, conHora: true, origen: "bot" }, input.user, input.now);
    action = made.intento === intento ? made : ((await store.updateNextAction(made.id, { intento }, { onlyIfEstado: "pendiente" })) ?? made);
  }
  const resultado = resultadoDeReporte(input.text, canal);
  const sinInteres = sinInteresDe(input.text);
  const motivo = sinInteres ? motivoPerdidaDe(input.text, cfg.motivosPerdida) : null;
  return {
    action,
    canal,
    resultado,
    intento: action.intento,
    otroPendiente,
    sinInteres,
    motivo,
    data: { nextActionId: action.id, tipoAccion: canal, resultado, intento: action.intento, ...(motivo ? { motivo } : {}) },
  };
}

export interface CierreHecho {
  lines: string[];
  result: CompleteNextActionResult | null;
  /** Ofrecer el siguiente paso (no había otro pendiente ni lo dijo el reporte). */
  ofrecer: boolean;
  /** "Sin interés" sin motivo dicho: pedirlo con un toque. */
  pedirMotivo: { opportunityId: number } | null;
}

/** Cierra la tarea con la actividad del reporte y arma las líneas del "✔ Guardado". Nunca lanza. */
export async function cerrarDelReporte(ctx: PortalContext, plan: CierrePlan, activity: Activity, opts: { proximaDicha: boolean; voz: boolean }): Promise<CierreHecho> {
  const cfg = agendaConfig();
  const out: CierreHecho = { lines: [], result: null, ofrecer: false, pedirMotivo: null };
  try {
    const r = await completeNextAction(ctx.store, { actionId: plan.action.id, user: ctx.user, resultado: plan.resultado, activity, now: ctx.now, canal: opts.voz ? "voz" : "whatsapp" });
    out.result = r;
    if (!r.ok) {
      ctx.log(`portal: el reporte no cerró la tarea ${plan.action.id}: ${r.text}`);
      return out;
    }
    const sinResp = cfg.sinRespuesta.includes(plan.resultado);
    out.lines.push(`• ${tipoLabel(cfg, plan.canal)}: *${resultadoLabel(cfg, plan.canal, plan.resultado)}*${sinResp ? ` — ${intentoTexto(cfg, plan.canal, r.intento)}` : ""}`);
    if (r.sugerencia) out.lines.push(`💡 ${r.sugerencia.texto}`);
    if (plan.otroPendiente) out.lines.push(`• Sigue pendiente: ${tipoLabel(cfg, plan.otroPendiente.tipo)} · ${formatLimaDateTime(plan.otroPendiente.dueAt)}`);
    if (plan.sinInteres) {
      const opp = r.opportunity && !r.opportunity.closedAt ? r.opportunity : plan.action.companyId !== null ? await ctx.store.getOpenOpportunity(plan.action.companyId) : null;
      if (opp && plan.motivo) {
        const p = await perderOportunidad(ctx.store, { opportunityId: opp.id, user: ctx.user, motivo: plan.motivo, now: ctx.now, canal: opts.voz ? "voz" : "whatsapp" });
        out.lines.push(`• ${p.text}`);
      } else if (opp) out.pedirMotivo = { opportunityId: opp.id };
      else out.lines.push(`• Sin interés${plan.motivo ? ` (${motivoLabel(cfg.motivosPerdida, plan.motivo)})` : ""}: no tenía oportunidad abierta.`);
      return out;
    }
    out.ofrecer = !plan.otroPendiente && !opts.proximaDicha && r.propuesta.kind !== "ninguna";
  } catch (err) {
    ctx.log(`portal: no pude cerrar la tarea del reporte: ${(err as Error).message}`);
  }
  return out;
}

// ── el siguiente paso, con un toque ──

export const AGENDA_SIGUIENTE = "agenda_siguiente";
export const AGENDA_MOTIVO = "agenda_motivo";

export interface PropuestaStep {
  kind: "paso" | "elegir";
  tipo?: string;
  /** ISO. */
  dueAt?: string;
  intento?: number;
  texto?: string;
  /** Opciones de "elegir" (ids de opcionesElegir y "sondeo"). */
  opciones?: string[];
}

export interface AgendaSiguienteStep extends PendingStep {
  kind: typeof AGENDA_SIGUIENTE;
  companyId: number;
  /** La tarea que se acaba de cerrar (su tipo da el intento si se vuelve a intentar por el mismo canal). */
  actionId: number;
  tipo: string;
  intento: number;
  sinRespuesta: boolean;
  propuesta: PropuestaStep;
  /** Tras maxIntentos sin respuesta: se ofrece soltar la empresa. */
  soltar?: boolean;
  /** Eligió *Otra fecha*: se espera la fecha. */
  askDate?: boolean;
}

export interface AgendaMotivoStep extends PendingStep {
  kind: typeof AGENDA_MOTIVO;
  companyId: number;
  opportunityId: number;
}

const cuando = (d: Date) => formatLimaDateTime(d).replace(/,\s*\d{1,2}:\d{2}$/, "");

/** ¿Al sondeo de la empresa le faltan preguntas y el vendedor puede completarlo? (opción *Completar sondeo*). */
async function sondeoPendiente(ctx: PortalContext, company: Company): Promise<boolean> {
  try {
    if (!canEditCentro(ctx.user, company)) return false;
    const v = await cargarSondeo(ctx.store, ctx.user, company.id);
    return !!v && v.estado.faltan.some((p) => p.esClave);
  } catch {
    return false;
  }
}

/**
 * Corrida T (2d-bis): lo que ya se sabe de la empresa, en una línea, para proponer el siguiente paso con eso y no con una
 * respuesta genérica: su etapa en el proceso, los intentos sin respuesta y lo que falta del sondeo. "" si no hay nada.
 */
export async function contextoEmpresaLinea(ctx: PortalContext, company: Company, r: Pick<Extract<CompleteNextActionResult, { ok: true }>, "intento" | "action">): Promise<string> {
  const cfg = agendaConfig();
  const parts: string[] = [];
  const etapa = await etapaDeEmpresa(ctx.store, company, { now: ctx.now }).catch(() => null);
  if (etapa) parts.push(`etapa *${etapa.label}*`);
  if (cfg.sinRespuesta.includes(r.action.resultado ?? "") && r.intento > 1) parts.push(`${r.intento} intentos sin respuesta`);
  try {
    if (canEditCentro(ctx.user, company)) {
      const v = await cargarSondeo(ctx.store, ctx.user, company.id);
      const claves = v?.estado.faltan.filter((p) => p.esClave) ?? [];
      if (claves.length) parts.push(`al sondeo le faltan ${claves.length} clave (${claves.slice(0, 2).map((p) => p.texto).join(", ")}${claves.length > 2 ? "…" : ""})`);
    }
  } catch {
    // solo es contexto
  }
  return parts.length ? `📌 ${shortName(company.razonSocial)}: ${parts.join(" · ")}.` : "";
}

/** Pregunta el siguiente paso (botones o lista). `prefix` va antes (p. ej. nada: el "✔ Guardado" ya salió). */
export async function ofrecerSiguiente(ctx: PortalContext, company: Company, r: Extract<CompleteNextActionResult, { ok: true }>, prefix = ""): Promise<void> {
  const cfg = agendaConfig();
  const name = shortName(company.razonSocial);
  const sinRespuesta = cfg.sinRespuesta.includes(r.action.resultado ?? "");
  const base = { kind: AGENDA_SIGUIENTE, companyId: company.id, actionId: r.action.id, tipo: r.action.tipo, intento: r.intento, sinRespuesta, ...(r.sugerencia ? { soltar: true } : {}) } as const;
  const contexto = await contextoEmpresaLinea(ctx, company, r);
  const head = `${prefix ? `${prefix}\n\n` : ""}${contexto ? `${contexto}\n` : ""}`;
  if (r.propuesta.kind === "paso") {
    const p = r.propuesta;
    const step: Omit<AgendaSiguienteStep, "createdAt"> = { ...base, propuesta: { kind: "paso", tipo: p.tipo, dueAt: p.dueAt.toISOString(), intento: p.intento, texto: p.texto } };
    await setPending(ctx.store, ctx.from, step, ctx.now);
    const body = `${head}¿Qué sigue con *${name}*? Propongo: *${p.texto}* (${cuando(p.dueAt)}).`;
    const buttons = [
      { id: "sí", title: "Sí, agendar" },
      { id: "otra fecha", title: "Otra fecha" },
      r.sugerencia ? { id: "soltar", title: "Soltar empresa" } : { id: "no", title: "No, por ahora" },
    ];
    await replyButtons(ctx, body, buttons, { fallback: `${body}\nResponde *sí*, otra fecha (p. ej. *el viernes*)${r.sugerencia ? ", *soltar*" : ""} o *no*.` });
    return;
  }
  if (r.propuesta.kind !== "elegir") return;
  const opciones = r.propuesta.opciones.map((o) => ({ id: o.id, title: o.etiqueta }));
  if (await sondeoPendiente(ctx, company)) opciones.push({ id: "sondeo", title: "Completar sondeo" });
  const step: Omit<AgendaSiguienteStep, "createdAt"> = { ...base, propuesta: { kind: "elegir", opciones: opciones.map((o) => o.id) } };
  await setPending(ctx.store, ctx.from, step, ctx.now);
  const body = `${head}¿Qué sigue con *${name}*?\n${opciones.map((o, i) => `*${i + 1}.* ${o.title}`).join("\n")}\n_O dímelo: «llamar el lunes», «WhatsApp el viernes»._`;
  await replyList(ctx, body, "Elegir", opciones.map((o, i) => ({ id: String(i + 1), title: o.title.slice(0, 24) })), { fallback: body });
}

/** "¿Por qué no le interesa?" con un toque (motivosPerdida). */
export async function pedirMotivoPerdida(ctx: PortalContext, company: Company, opportunityId: number, prefix = ""): Promise<void> {
  const cfg = agendaConfig();
  const step: Omit<AgendaMotivoStep, "createdAt"> = { kind: AGENDA_MOTIVO, companyId: company.id, opportunityId };
  await setPending(ctx.store, ctx.from, step, ctx.now);
  const body = `${prefix ? `${prefix}\n\n` : ""}¿Por qué no le interesa a *${shortName(company.razonSocial)}*?\n${cfg.motivosPerdida.map((m, i) => `*${i + 1}.* ${m.etiqueta}`).join("\n")}`;
  await replyList(ctx, body, "Motivo", cfg.motivosPerdida.map((m, i) => ({ id: String(i + 1), title: m.etiqueta.slice(0, 24) })), { fallback: body });
}
