/**
 * Corrida M — configuración de los avisos y la firma de las encuestas (`encuestas` en config/portal.json) y la firma
 * vigente (la que guardó el administrador en la base, o la de config).
 *
 * La firma de toda encuesta es del área de postventa ("Dpto. de Postventa · 360 Tyres"), nunca del vendedor ni de quien
 * tenga la sesión: el cliente debe poder opinar sin sentir que le responde a su vendedor. Cada encuesta enviada guarda
 * la línea de la firma con que salió (surveys.firma, value_survey_invites.firma) para comparar la tasa de respuesta.
 *
 * Variables de entorno:
 *   SURVEY_NOTIFY_TO  correos (separados por coma o punto y coma) que reciben el aviso de cada respuesta; se suman a
 *                     `encuestas.avisarA`.
 *   SURVEY_REPLY_TO   dirección de respuesta de los correos de encuesta (Reply-To). Sin ella, la primera de la lista de
 *                     avisos; sin ninguna, el pie del correo dice que el buzón no recibe respuestas y da el WhatsApp.
 */
import { z } from "zod";
import { loadPortalConfig } from "../config";
import type { PortalStore } from "../store/types";
import { isEmail } from "./email";

type Env = Record<string, string | undefined>;

import { DEFAULT_FIRMA, type SurveyFirma } from "./firma";

export { DEFAULT_FIRMA, firmaLine, firmaSubject, type SurveyFirma } from "./firma";
export const FIRMA_SETTING = "encuestas.firma";
export const FIRMA_MAX = 60;

const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\r\n<>]*$/);

const FirmaSchema = z.object({ nombre: line(FIRMA_MAX), area: z.string().trim().max(FIRMA_MAX).regex(/^[^\r\n<>]*$/).default(""), remitente: line(FIRMA_MAX) });

const EncuestasSchema = z.looseObject({
  firma: FirmaSchema.default(DEFAULT_FIRMA),
  avisarA: z.array(z.string()).default([]),
  avisos: z.looseObject({ correo: z.boolean().default(true), whatsapp: z.boolean().default(true) }).prefault({}),
  whatsappRespuestas: z.string().regex(/^\d*$/).default(""),
  diasAviso: z.number().int().min(1).max(365).default(30),
});

export type EncuestasConfig = z.infer<typeof EncuestasSchema>;

export function loadEncuestasConfig(): EncuestasConfig {
  const raw = (loadPortalConfig() as Record<string, unknown>).encuestas ?? {};
  const parsed = EncuestasSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`config/portal.json (encuestas) inválido: ${parsed.error.message}`);
  return parsed.data;
}

/** Valida lo que escribe el administrador (una línea cada campo, sin < >). */
export function parseFirma(input: { nombre?: unknown; area?: unknown; remitente?: unknown }): { ok: true; firma: SurveyFirma } | { ok: false; error: string } {
  const r = FirmaSchema.safeParse({ nombre: input.nombre ?? "", area: input.area ?? "", remitente: input.remitente ?? "" });
  if (!r.success) return { ok: false, error: `Revisa la firma: nombre y remitente son obligatorios, una línea de hasta ${FIRMA_MAX} caracteres, sin < ni >.` };
  return { ok: true, firma: r.data };
}

/** La firma vigente: la guardada por el administrador (si es válida) o la de config. Si la base falla, la de config. */
export async function loadSurveyFirma(store: Pick<PortalStore, "getPortalSetting">, cfg: Pick<EncuestasConfig, "firma"> = loadEncuestasConfig()): Promise<SurveyFirma> {
  const saved = await store.getPortalSetting(FIRMA_SETTING).catch(() => null);
  if (saved && saved.value && typeof saved.value === "object") {
    const p = parseFirma(saved.value as Record<string, unknown>);
    if (p.ok) return p.firma;
  }
  return cfg.firma;
}

export async function saveSurveyFirma(store: Pick<PortalStore, "setPortalSetting">, firma: SurveyFirma, userId: number | null, at: Date = new Date()): Promise<void> {
  await store.setPortalSetting(FIRMA_SETTING, firma, userId, at);
}

/** Correos de una lista "a@x.pe, b@y.pe; c@z.pe" (sin repetir, solo los válidos). */
export function emailList(...parts: (string | string[] | undefined | null)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const items = Array.isArray(p) ? p : String(p ?? "").split(/[,;\s]+/);
    for (const raw of items) {
      const e = raw.trim();
      if (!isEmail(e) || seen.has(e.toLowerCase())) continue;
      seen.add(e.toLowerCase());
      out.push(e);
    }
  }
  return out;
}

/** Destinatarios del aviso por correo: SURVEY_NOTIFY_TO + encuestas.avisarA. Vacío = no se envía. */
export function surveyNotifyRecipients(env: Env = process.env, cfg: Pick<EncuestasConfig, "avisarA"> = loadEncuestasConfig()): string[] {
  return emailList(env.SURVEY_NOTIFY_TO, cfg.avisarA);
}

export type ReplyTo = { kind: "reply_to"; email: string; origen: "SURVEY_REPLY_TO" | "avisos" } | { kind: "sin_buzon"; pie: string };

/** Número de WhatsApp para el pie "este buzón no recibe respuestas" (encuestas.whatsappRespuestas, si no el del bot). */
export function surveyWhatsappNumber(env: Env = process.env, cfg: Pick<EncuestasConfig, "whatsappRespuestas"> = loadEncuestasConfig()): string | null {
  const n = (cfg.whatsappRespuestas || (env.PORTAL_BOT_WHATSAPP ?? "").trim() || loadPortalConfig().access.botWhatsapp || "").replace(/\D/g, "");
  return n || null;
}

/** "51987654321" -> "+51 987 654 321" */
export function formatWhatsapp(n: string): string {
  const d = n.replace(/\D/g, "");
  const m = /^51(9\d{2})(\d{3})(\d{3})$/.exec(d);
  return m ? `+51 ${m[1]} ${m[2]} ${m[3]}` : `+${d}`;
}

/**
 * Dirección de respuesta de los correos de encuesta: SURVEY_REPLY_TO; si no, la primera de los avisos; si tampoco, un pie
 * "Este buzón no recibe respuestas; escríbanos por WhatsApp al <número>".
 */
export function surveyReplyTo(env: Env = process.env, cfg: EncuestasConfig = loadEncuestasConfig()): ReplyTo {
  const own = emailList(env.SURVEY_REPLY_TO)[0];
  if (own) return { kind: "reply_to", email: own, origen: "SURVEY_REPLY_TO" };
  const first = surveyNotifyRecipients(env, cfg)[0];
  if (first) return { kind: "reply_to", email: first, origen: "avisos" };
  const n = surveyWhatsappNumber(env, cfg);
  return { kind: "sin_buzon", pie: n ? `Este buzón no recibe respuestas; escríbanos por WhatsApp al ${formatWhatsapp(n)}.` : "Este buzón no recibe respuestas; escríbanos por WhatsApp a 360 Tyres." };
}
