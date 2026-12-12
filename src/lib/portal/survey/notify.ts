/**
 * Corrida M — aviso cuando un cliente completa una encuesta (de entrega o de valor). Punto de enganche único:
 * `onSurveyCompleted`, que llaman las server actions de las dos encuestas después de guardar la respuesta.
 *
 * Tres canales, cada uno configurable (`encuestas.avisos` en config/portal.json) y con fallo silencioso: si uno falla, la
 * respuesta del cliente ya está guardada y los demás canales siguen; el fallo queda en el registro (log).
 *   1. Portal: el globo junto a "Encuestas" y la tarjeta en la Agenda salen de las respuestas sin ver (seen.ts); aquí no
 *      hay nada que escribir.
 *   2. Correo, al instante, a SURVEY_NOTIFY_TO + encuestas.avisarA, con el remitente de siempre (EMAIL_FROM) y el nombre
 *      visible de la firma. Lista vacía = no se envía (y /portal/datos lo dice).
 *   3. WhatsApp al supervisor y al administrador (no al vendedor: la calificación de su atención es anónima para él; él se
 *      entera por el globo, la Agenda y el resumen diario, sin la nota de su atención). Ventana de 24 h: si WhatsApp no
 *      deja escribir ahora (error 131047), el aviso queda como aviso pendiente del usuario (se le entrega en cuanto escriba
 *      al bot, como el resumen diario) y además la respuesta sale en la sección "Encuestas respondidas" del resumen diario.
 *
 * Detractor (0–6) o atención del asesor 1–2: el aviso lleva "Atender hoy" y se crea la tarea de llamada (ver más abajo).
 *
 * Respuestas de prueba (sesión del portal o ?prueba=1): no disparan avisos externos; solo una línea en el registro.
 */
import { createEncuestaTask } from "../agenda/encuesta-task";
import { portalBaseUrl } from "../auth/tokens";
import { isWindowError } from "../bot/commands/cita";
import { addNotice } from "../bot/state";
import type { PortalStore, PortalUser, Survey, SurveyAnswer, ValueSurveyResponse } from "../store/types";
import { formatLimaShort, formatLimaTime } from "../ui/time";
import type { WhatsAppClient } from "../../whatsapp/client";
import { ATENCION_LABELS, atencionBaja, destacaLabel, mejorarLabel } from "./atencion";
import { sendSurveyEmail, surveyEmailReady, type SurveyEmailSender } from "./email";
import { loadEncuestasConfig, loadSurveyFirma, surveyNotifyRecipients, type EncuestasConfig, type SurveyFirma } from "./encuestas-config";
import { SATISFACCION_LABELS, valoraLabel } from "./questions";
import { npsGroup } from "./summary";
import { atributoLabel, loadValorConfig } from "./valor/config";

type Env = Record<string, string | undefined>;

export const SURVEY_RESPONSE_NOTICE_KIND = "encuesta_respuesta";

export interface SurveyCompletedEvent {
  kind: "entrega" | "valor";
  responseId: number;
  companyId: number | null;
  empresa: string;
  /** Recomendación 0–10 (null si no la respondió). */
  nps: number | null;
  /** Lo más valorado (etiquetas). */
  valora: string[];
  /** Satisfacción con la última entrega 1–5 (solo entrega). */
  satisfaccion: number | null;
  atencion: number | null;
  atencionTemas: string[];
  comentario: string | null;
  /** Vendedor al que se atribuye la atención. */
  vendedorId: number | null;
  /** null = respuesta real; "sesion" / "parametro" = de prueba. */
  prueba: string | null;
  at: Date;
}

export type ChannelStatus = "enviado" | "aviso_pendiente" | "sin_destinatarios" | "apagado" | "no_configurado" | "error";

export interface ChannelResult {
  canal: "portal" | "correo" | "whatsapp";
  status: ChannelStatus;
  to?: string;
  detalle?: string;
}

export interface SurveyNotifyReport {
  prueba: boolean;
  atenderHoy: boolean;
  canales: ChannelResult[];
}

/** Lo que crea la tarea "Llamar a <empresa>: respondió con nota baja" (la conecta la Agenda; ver CALL_TASK_HOOK). */
export type CallTaskCreator = (input: { event: SurveyCompletedEvent; texto: string; supervisores: PortalUser[]; now: Date }) => Promise<void>;

export interface SurveyNotifyDeps {
  store: PortalStore;
  env?: Env;
  /** null/undefined = sin WhatsApp (canal "no_configurado"). */
  whatsapp?: Pick<WhatsAppClient, "sendText"> | null;
  sendEmail?: SurveyEmailSender;
  config?: EncuestasConfig;
  firma?: SurveyFirma;
  now?: Date;
  log?: (m: string) => void;
  /** Tarea de llamada por nota baja; por defecto la de la Agenda (agenda/encuesta-task.ts). */
  createCallTask?: CallTaskCreator;
}

export function eventAtenderHoy(e: Pick<SurveyCompletedEvent, "nps" | "atencion">): boolean {
  return (e.nps !== null && npsGroup(e.nps) === "detractor") || atencionBaja(e.atencion);
}

export function callTaskText(empresa: string): string {
  return `Llamar a ${empresa}: respondió con nota baja`;
}

export function fichaUrl(companyId: number | null, env: Env): string {
  const base = portalBaseUrl(env);
  return companyId === null ? `${base}/portal/encuestas?tab=resultados` : `${base}/portal/empresas/${companyId}#encuestas`;
}

const tipoLabel = (k: SurveyCompletedEvent["kind"]) => (k === "valor" ? "encuesta de valor" : "encuesta de entrega");

/** Correo del aviso (asunto "Nueva respuesta de encuesta: <empresa> · recomendación 9/10"). */
export function notifyEmail(e: SurveyCompletedEvent, env: Env): { subject: string; text: string; html: string } {
  const atender = eventAtenderHoy(e);
  const subject = `${atender ? "[Atender hoy] " : ""}Nueva respuesta de encuesta: ${e.empresa}${e.nps !== null ? ` · recomendación ${e.nps}/10` : ""}`;
  const rows: [string, string][] = [["Encuesta", tipoLabel(e.kind)]];
  if (e.nps !== null) rows.push(["Recomendación", `${e.nps}/10 (${npsGroup(e.nps)})`]);
  if (e.satisfaccion !== null) rows.push(["Última entrega", `${e.satisfaccion}/5 (${SATISFACCION_LABELS[e.satisfaccion] ?? ""})`]);
  if (e.valora.length) rows.push(["Lo más valorado", e.valora.join(", ")]);
  if (e.atencion !== null) rows.push(["Atención del asesor", `${e.atencion}/5 (${ATENCION_LABELS[e.atencion] ?? ""})${e.atencionTemas.length ? ` · ${e.atencionTemas.join(", ")}` : ""}`]);
  if (e.comentario) rows.push(["Comentario", e.comentario]);
  rows.push(["Respondió", `${formatLimaShort(e.at)} ${formatLimaTime(e.at)}`]);
  const url = fichaUrl(e.companyId, env);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const text = [...(atender ? ["ATENDER HOY", ""] : []), `${e.empresa} respondió la ${tipoLabel(e.kind)}.`, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", `Ver la ficha: ${url}`].join("\n");
  const html = [
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#16181c;max-width:560px">`,
    atender ? `<p style="display:inline-block;background:#fde8e8;color:#a61b1b;font-weight:bold;padding:4px 10px;border-radius:6px">Atender hoy</p>` : "",
    `<p><strong>${esc(e.empresa)}</strong> respondió la ${tipoLabel(e.kind)}.</p>`,
    `<table style="border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#5f6570">${esc(k)}</td><td style="padding:4px 0"><strong>${esc(v)}</strong></td></tr>`).join("")}</table>`,
    `<p><a href="${esc(url)}">Ver la ficha</a></p>`,
    `</div>`,
  ]
    .filter(Boolean)
    .join("\n");
  return { subject, text, html };
}

/** WhatsApp corto para supervisor y administrador (con la atención: ellos sí la ven). */
export function notifyWhatsappText(e: SurveyCompletedEvent, env: Env): string {
  const parts: string[] = [];
  if (e.nps !== null) parts.push(`recomendación *${e.nps}/10*`);
  if (e.valora.length) parts.push(`valora ${e.valora[0]}`);
  if (e.atencion !== null) parts.push(`atención del asesor ${e.atencion}/5`);
  return [`${eventAtenderHoy(e) ? "🔴 *Atender hoy* · " : ""}📝 *${e.empresa}* respondió la ${tipoLabel(e.kind)}${parts.length ? `: ${parts.join(", ")}` : "."}`, fichaUrl(e.companyId, env)].join("\n");
}

/** Supervisores y administradores activos con WhatsApp. */
export function notifyWhatsappRecipients(users: PortalUser[]): PortalUser[] {
  return users.filter((u) => u.activo && (u.rol === "supervisor" || u.rol === "admin") && !!u.whatsapp);
}

export async function onSurveyCompleted(deps: SurveyNotifyDeps, event: SurveyCompletedEvent): Promise<SurveyNotifyReport> {
  const env = deps.env ?? process.env;
  const log = deps.log ?? ((m: string) => console.log(m));
  const now = deps.now ?? new Date();
  const atenderHoy = eventAtenderHoy(event);
  const tag = `encuestas: ${event.empresa} respondió la ${tipoLabel(event.kind)} (#${event.responseId})`;
  if (event.prueba) {
    log(`${tag}: respuesta de prueba (${event.prueba}); sin avisos externos.`);
    return { prueba: true, atenderHoy, canales: [] };
  }
  let cfg: EncuestasConfig | null = deps.config ?? null;
  try {
    cfg ??= loadEncuestasConfig();
  } catch (err) {
    log(`${tag}: no pude leer la configuración de avisos: ${(err as Error).message}`);
  }
  const canales: ChannelResult[] = [{ canal: "portal", status: "enviado", detalle: "globo de Encuestas y Agenda" }];

  // 2. correo
  if (cfg && !cfg.avisos.correo) canales.push({ canal: "correo", status: "apagado" });
  else {
    try {
      const to = surveyNotifyRecipients(env, cfg ?? { avisarA: [] });
      if (!to.length) canales.push({ canal: "correo", status: "sin_destinatarios" });
      else if (!surveyEmailReady(env)) canales.push({ canal: "correo", status: "no_configurado", detalle: "Resend sin remitente verificado" });
      else {
        const firma = deps.firma ?? (await loadSurveyFirma(deps.store, cfg ?? undefined));
        const msg = notifyEmail(event, env);
        for (const addr of to) {
          try {
            const r = await (deps.sendEmail ?? sendSurveyEmail)({ ...msg, to: addr, fromName: firma.remitente }, env);
            canales.push({ canal: "correo", status: r.sent ? "enviado" : "error", to: r.to, ...(r.error ? { detalle: r.error } : {}) });
            if (!r.sent) log(`${tag}: no pude enviar el aviso por correo a ${addr}: ${r.error}`);
          } catch (err) {
            canales.push({ canal: "correo", status: "error", to: addr, detalle: (err as Error).message });
            log(`${tag}: el aviso por correo a ${addr} falló: ${(err as Error).message}`);
          }
        }
      }
    } catch (err) {
      canales.push({ canal: "correo", status: "error", detalle: (err as Error).message });
      log(`${tag}: aviso por correo: ${(err as Error).message}`);
    }
  }

  // 3. WhatsApp a supervisor y administrador
  let supervisores: PortalUser[] = [];
  try {
    supervisores = notifyWhatsappRecipients(await deps.store.listUsers());
  } catch (err) {
    log(`${tag}: no pude leer los usuarios: ${(err as Error).message}`);
  }
  if (cfg && !cfg.avisos.whatsapp) canales.push({ canal: "whatsapp", status: "apagado" });
  else if (!deps.whatsapp) canales.push({ canal: "whatsapp", status: "no_configurado" });
  else if (!supervisores.length) canales.push({ canal: "whatsapp", status: "sin_destinatarios" });
  else {
    const text = notifyWhatsappText(event, env);
    for (const u of supervisores) {
      const to = u.whatsapp!;
      try {
        await deps.whatsapp.sendText(to, text);
        canales.push({ canal: "whatsapp", status: "enviado", to });
      } catch (err) {
        if (isWindowError(err)) {
          // fuera de la ventana de 24 h: aviso pendiente (se entrega cuando escriba al bot) y línea del resumen diario
          try {
            await addNotice(deps.store, to, { text, createdAt: now.toISOString(), kind: SURVEY_RESPONSE_NOTICE_KIND });
            canales.push({ canal: "whatsapp", status: "aviso_pendiente", to });
            log(`${tag}: ${u.nombre} (${to}) fuera de la ventana de 24 h; queda como aviso pendiente y en el resumen diario`);
          } catch (e2) {
            canales.push({ canal: "whatsapp", status: "error", to, detalle: (e2 as Error).message });
          }
        } else {
          canales.push({ canal: "whatsapp", status: "error", to, detalle: (err as Error).message });
          log(`${tag}: el aviso por WhatsApp a ${u.nombre} (${to}) falló: ${(err as Error).message}`);
        }
      }
    }
  }

  // ── CALL_TASK_HOOK: tarea "Llamar a <empresa>: respondió con nota baja" ──
  // Detractor (0–6) o atención del asesor 1–2: tarea tipo "encuesta" en la Agenda del supervisor, origen "sistema",
  // origen_ref = `${event.kind}:${event.responseId}` (no se duplica si el aviso se repite). Un fallo no rompe nada.
  const createCallTask: CallTaskCreator =
    deps.createCallTask ??
    (async ({ event: e, texto, now: at }) => void (await createEncuestaTask(deps.store, { kind: e.kind, responseId: e.responseId, companyId: e.companyId, texto, now: at })));
  if (atenderHoy) {
    try {
      await createCallTask({ event, texto: callTaskText(event.empresa), supervisores, now });
    } catch (err) {
      log(`${tag}: no pude crear la tarea de llamada: ${(err as Error).message}`);
    }
  }

  log(`${tag}: avisos ${canales.map((c) => `${c.canal} ${c.status}${c.to ? ` (${c.to})` : ""}`).join(", ")}${atenderHoy ? " · atender hoy" : ""}`);
  return { prueba: false, atenderHoy, canales };
}

// ── armar el evento ──

export async function entregaEvent(store: PortalStore, survey: Survey, answer: SurveyAnswer): Promise<SurveyCompletedEvent> {
  const company = await store.getCompany(survey.companyId).catch(() => null);
  const temas = (answer.atencion ?? 0) >= 4 ? (answer.atencionDestaca ?? []).map(destacaLabel) : (answer.atencionMejorar ?? []).map(mejorarLabel);
  const comentario = [answer.mejorar?.trim(), answer.atencionComentario?.trim() ? `Sobre el asesor: ${answer.atencionComentario.trim()}` : ""].filter(Boolean).join(" · ") || null;
  return {
    kind: "entrega",
    responseId: answer.id,
    companyId: survey.companyId,
    empresa: company?.razonSocial ?? `empresa ${survey.companyId}`,
    nps: answer.nps,
    valora: answer.valora.map(valoraLabel),
    satisfaccion: answer.satisfaccionEntrega,
    atencion: answer.atencion ?? null,
    atencionTemas: temas,
    comentario,
    vendedorId: survey.vendedorId ?? null,
    prueba: answer.esPrueba ? (answer.pruebaMotivo ?? "prueba") : null,
    at: answer.createdAt,
  };
}

export async function valorEvent(store: PortalStore, r: ValueSurveyResponse): Promise<SurveyCompletedEvent> {
  const company = r.companyId === null ? null : await store.getCompany(r.companyId).catch(() => null);
  const a = r.answers;
  const cfg = loadValorConfig();
  const temas = (a.atencion ?? 0) >= 4 ? (a.atencionDestaca ?? []).map(destacaLabel) : (a.atencionMejorar ?? []).map(mejorarLabel);
  const comentario = [a.npsPorque?.trim(), a.atencionComentario?.trim() ? `Sobre el asesor: ${a.atencionComentario.trim()}` : ""].filter(Boolean).join(" · ") || null;
  return {
    kind: "valor",
    responseId: r.id,
    companyId: r.companyId,
    empresa: company?.razonSocial ?? (r.empresaTexto?.trim() || "Sin empresa"),
    nps: typeof a.nps === "number" ? a.nps : null,
    valora: (a.mas ?? []).map((id) => atributoLabel(id, cfg)),
    satisfaccion: null,
    atencion: typeof a.atencion === "number" ? a.atencion : null,
    atencionTemas: temas,
    comentario,
    vendedorId: a.atencionUserId ?? null,
    prueba: r.esPrueba ? (r.pruebaMotivo ?? "prueba") : null,
    at: r.completedAt ?? r.updatedAt,
  };
}

/** Evento de prueba para el botón "Enviar aviso de prueba" de /portal/datos. */
export function sampleSurveyEvent(now: Date): SurveyCompletedEvent {
  return {
    kind: "entrega",
    responseId: 0,
    companyId: null,
    empresa: "EMPRESA DE PRUEBA S.A.C. (aviso de prueba)",
    nps: 9,
    valora: ["Rapidez de atención"],
    satisfaccion: 5,
    atencion: 5,
    atencionTemas: ["Responde rápido"],
    comentario: null,
    vendedorId: null,
    prueba: null,
    at: now,
  };
}

/** Cliente de WhatsApp del entorno (null sin credenciales). */
export async function envWhatsapp(): Promise<Pick<WhatsAppClient, "sendText"> | null> {
  const { GraphWhatsAppClient, graphConfigFromEnv } = await import("../../whatsapp/client");
  const cfg = graphConfigFromEnv();
  return cfg ? new GraphWhatsAppClient(cfg) : null;
}

/**
 * Lo que llaman las server actions después de guardar: arma el evento y avisa. Nunca lanza (la respuesta ya está guardada).
 */
export async function notifySurveyCompletedSafe(store: PortalStore, build: () => Promise<SurveyCompletedEvent>, deps: Omit<SurveyNotifyDeps, "store"> = {}): Promise<SurveyNotifyReport | null> {
  try {
    const event = await build();
    const whatsapp = deps.whatsapp !== undefined ? deps.whatsapp : event.prueba ? null : await envWhatsapp();
    const report = await onSurveyCompleted({ ...deps, store, whatsapp }, event);
    await store.flush().catch(() => undefined);
    return report;
  } catch (err) {
    (deps.log ?? console.error)(`encuestas: el aviso de respuesta falló: ${(err as Error).message}`);
    return null;
  }
}
