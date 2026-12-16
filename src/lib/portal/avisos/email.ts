/**
 * Corrida S — envío de los correos de recordatorio (al vendedor, nunca a clientes). Mismo remitente y servicio que la
 * invitación de calendario y la encuesta: Resend con RESEND_API_KEY y EMAIL_FROM (dominio propio verificado; nunca
 * @360tyres.pe), con nombre visible "Agenda 360 Tyres". EMAIL_REDIRECT_TO (modo prueba) desvía todo a esa dirección.
 *
 * `scheduledAt` (ISO 8601): envío programado de Resend (aviso a la hora; ver avisos/programados si se usa). Devuelve el id
 * para cancelarlo o reprogramarlo.
 *
 * En pruebas y en el simulador configureAvisosMailer() reemplaza el envío: nunca sale un correo real.
 */
import { calendarEmailStatus } from "../calendar/mail";
import { fromWithName, isEmail, surveyRedirectTo } from "../survey/email";

type Env = Record<string, string | undefined>;

export const AVISOS_FROM_NAME = "Agenda 360 Tyres";

export interface AvisoEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Envío programado (Resend scheduledAt). */
  scheduledAt?: Date | null;
  /** Cabeceras extra (p. ej. List-Unsubscribe hacia "Avisos"). */
  headers?: Record<string, string>;
}

export interface AvisoEmailResult {
  sent: boolean;
  /** Destino real (EMAIL_REDIRECT_TO si está). */
  to: string;
  id?: string;
  error?: string;
}

export type AvisosMailer = (mail: AvisoEmail & { from: string }, env: Env) => Promise<{ sent: boolean; id?: string; error?: string }>;

/** Cancelar un correo programado (Resend: POST /emails/:id/cancel). */
export type AvisosCanceler = (id: string, env: Env) => Promise<{ ok: boolean; error?: string }>;

/** Reprogramar un correo programado (Resend: PATCH /emails/:id con scheduled_at). */
export type AvisosRescheduler = (id: string, at: Date, env: Env) => Promise<{ ok: boolean; error?: string }>;

let override: AvisosMailer | null = null;
let cancelOverride: AvisosCanceler | null = null;
let rescheduleOverride: AvisosRescheduler | null = null;

/** Pruebas y simulador: reemplaza el envío, la cancelación y la reprogramación (null = los reales). */
export function configureAvisosMailer(m: AvisosMailer | null, c: AvisosCanceler | null = null, r: AvisosRescheduler | null = null): void {
  override = m;
  cancelOverride = c;
  rescheduleOverride = r;
}

export type AvisosEmailStatus = { ready: true; from: string } | { ready: false; reason: string };

/** ¿Se pueden mandar los correos de recordatorio? Con un mailer de prueba puesto, siempre. */
export function avisosEmailStatus(env: Env = process.env): AvisosEmailStatus {
  if (override) return { ready: true, from: (env.EMAIL_FROM ?? "").trim() || `${AVISOS_FROM_NAME} <avisos@ejemplo.pe>` };
  const s = calendarEmailStatus(env);
  return s.ready ? { ready: true, from: fromWithName(s.from, AVISOS_FROM_NAME) } : { ready: false, reason: s.reason };
}

export async function sendAvisoEmail(mail: AvisoEmail, env: Env = process.env): Promise<AvisoEmailResult> {
  const to = surveyRedirectTo(env) ?? mail.to.trim();
  const status = avisosEmailStatus(env);
  if (!status.ready) return { sent: false, to, error: status.reason };
  if (!isEmail(to)) return { sent: false, to, error: "correo no válido" };
  const full = { ...mail, to, from: status.from };
  if (override) {
    const r = await override(full, env);
    return { ...r, to };
  }
  try {
    const { Resend } = await import("resend");
    const resend = new Resend(env.RESEND_API_KEY);
    const { data, error } = await resend.emails.send({
      from: status.from,
      to: [to],
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      headers: mail.headers,
      ...(mail.scheduledAt ? { scheduledAt: mail.scheduledAt.toISOString() } : {}),
    });
    if (error) return { sent: false, to, error: error.message };
    return { sent: true, to, id: data?.id };
  } catch (err) {
    return { sent: false, to, error: (err as Error).message };
  }
}

/** Cancela un correo programado. Ya enviado o inexistente: { ok: false, error }. */
export async function cancelAvisoEmail(id: string, env: Env = process.env): Promise<{ ok: boolean; error?: string }> {
  if (cancelOverride) return cancelOverride(id, env);
  if (override) return { ok: true };
  if (!avisosEmailStatus(env).ready) return { ok: false, error: "correo no configurado" };
  try {
    const { Resend } = await import("resend");
    const resend = new Resend(env.RESEND_API_KEY);
    const { error } = await resend.emails.cancel(id);
    return error ? { ok: false, error: error.message } : { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * Mueve un correo programado a otra hora (Resend `emails.update`: PATCH /emails/:id { scheduled_at }). Un correo ya
 * enviado o cancelado no se puede mover: { ok: false, error } (quien llama programa uno nuevo).
 */
export async function rescheduleAvisoEmail(id: string, at: Date, env: Env = process.env): Promise<{ ok: boolean; error?: string }> {
  if (rescheduleOverride) return rescheduleOverride(id, at, env);
  if (override) return { ok: true };
  if (!avisosEmailStatus(env).ready) return { ok: false, error: "correo no configurado" };
  try {
    const { Resend } = await import("resend");
    const resend = new Resend(env.RESEND_API_KEY);
    const { error } = await resend.emails.update({ id, scheduledAt: at.toISOString() });
    return error ? { ok: false, error: error.message } : { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
