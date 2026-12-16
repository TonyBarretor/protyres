/**
 * Corrida S — enlaces de un toque de los correos de recordatorio ("Sí, fui", "Hecho", "Mañana"…): firmados, de un solo
 * propósito y sin sesión.
 *
 * Token: `<payload base64url>.<firma base64url>`. payload = { u: usuario, k: clave de la tarea (AgendaTask.key), a: acción,
 * j: identificador único del enlace (idempotencia: reminder_link_uses), e: vencimiento en segundos }. Firma: HMAC-SHA256
 * con una clave derivada de PORTAL_SESSION_SECRET solo para esto (un enlace de aviso no sirve como enlace de entrada ni al
 * revés). Vence a las `avisos.enlaceHoras` (72 h por defecto).
 *
 * Abrir el enlace no registra nada: la página (/r/<token>) muestra la tarea y un botón de confirmación (los escáneres de
 * enlaces de los servidores de correo y las vistas previas abren los enlaces). Solo permite registrar esa acción sobre
 * esa tarea de ese usuario; no da sesión ni acceso al resto del portal.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { portalBaseUrl, sessionSecret } from "../auth/tokens";

type Env = Record<string, string | undefined>;

export const ENLACE_PATH = "/r";

/** Acciones de un toque, por tipo de tarea. */
export const ACCIONES_ENLACE = ["fui", "no_fui", "reprogramar", "hecho", "sin_respuesta", "manana"] as const;
export type AccionEnlace = (typeof ACCIONES_ENLACE)[number];

export const ACCION_LABEL: Record<AccionEnlace, string> = {
  fui: "Sí, fui",
  no_fui: "No fui",
  reprogramar: "Reprogramar",
  hecho: "Hecho",
  sin_respuesta: "No contestó / sin respuesta",
  manana: "Mañana",
};

/** Botones del correo según el tipo de la tarea (visita; llamada, WhatsApp y correo; el resto son tareas). */
export function accionesDe(tipo: string): AccionEnlace[] {
  if (tipo === "visita") return ["fui", "no_fui", "reprogramar"];
  if (tipo === "llamar" || tipo === "whatsapp" || tipo === "correo") return ["hecho", "sin_respuesta", "manana"];
  return ["hecho", "manana"];
}

export interface EnlacePayload {
  /** Usuario. */
  u: number;
  /** Clave de la tarea (AgendaTask.key: "na:55", "cita:12", …). */
  k: string;
  a: AccionEnlace;
  /** Identificador único del enlace. */
  j: string;
  /** Vence (segundos desde 1970). */
  e: number;
}

function key(env: Env): Buffer {
  return createHmac("sha256", sessionSecret(env)).update("protyres:avisos:enlace:v1").digest();
}

const sign = (body: string, env: Env) => createHmac("sha256", key(env)).update(body).digest("base64url");

export function firmarEnlace(p: Omit<EnlacePayload, "j" | "e"> & { j?: string; vence: Date }, env: Env = process.env): string {
  const payload: EnlacePayload = { u: p.u, k: p.k, a: p.a, j: p.j ?? randomBytes(9).toString("base64url"), e: Math.floor(p.vence.getTime() / 1000) };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${body}.${sign(body, env)}`;
}

export type EnlaceLeido = { ok: true; payload: EnlacePayload } | { ok: false; motivo: "forma" | "firma" | "vencido" };

/** Verifica forma, firma (tiempo constante) y vencimiento. No toca la base. */
export function leerEnlace(token: string | null | undefined, now: Date = new Date(), env: Env = process.env): EnlaceLeido {
  if (!token || token.length > 400 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return { ok: false, motivo: "forma" };
  const [body, sig] = token.split(".");
  const want = Buffer.from(sign(body, env));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, motivo: "firma" };
  let p: EnlacePayload;
  try {
    p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as EnlacePayload;
  } catch {
    return { ok: false, motivo: "forma" };
  }
  if (!Number.isSafeInteger(p.u) || typeof p.k !== "string" || !ACCIONES_ENLACE.includes(p.a) || typeof p.j !== "string" || !Number.isFinite(p.e)) return { ok: false, motivo: "forma" };
  if (p.e * 1000 <= now.getTime()) return { ok: false, motivo: "vencido" };
  return { ok: true, payload: p };
}

/** Dirección completa del enlace de una acción sobre una tarea. */
export function enlaceTarea(o: { userId: number; taskKey: string; accion: AccionEnlace; now: Date; horas: number; env?: Env }): string {
  const env = o.env ?? (process.env as Env);
  const token = firmarEnlace({ u: o.userId, k: o.taskKey, a: o.accion, vence: new Date(o.now.getTime() + o.horas * 3600_000) }, env);
  return `${portalBaseUrl(env)}${ENLACE_PATH}/${token}`;
}
