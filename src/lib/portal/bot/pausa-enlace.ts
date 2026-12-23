/**
 * Corrida T (parte D) — enlace firmado del correo "un proceso en pausa se descarta pronto" (bot/pausa-vence.ts). Mismo
 * patrón que los enlaces de un toque de la Agenda (avisos/enlaces.ts) y la misma página pública /r/<token> (sin sesión,
 * con su puerta de límite de intentos), pero con su propia clave: un enlace de la Agenda no sirve aquí ni al revés.
 *
 * Token: `<payload base64url>.<firma base64url>`. payload = { t: "pz", u: usuario, r: referencia del proceso, p: hora de la
 * pausa (identifica el proceso: una referencia se reutiliza y la prórroga cambia la hora), e: vencimiento en segundos }.
 * Abrirlo no cambia nada; los botones (Guardar 48 h más, Descartar) son un POST. Continuar abre el chat del bot con
 * `continuar <ref>` escrito (las preguntas siguen por WhatsApp).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { portalBaseUrl, sessionSecret } from "../auth/tokens";
import { ENLACE_PATH } from "../avisos/enlaces";

type Env = Record<string, string | undefined>;

export interface PausaEnlacePayload {
  t: "pz";
  u: number;
  r: string;
  p: string;
  e: number;
}

function key(env: Env): Buffer {
  return createHmac("sha256", sessionSecret(env)).update("protyres:pausa:enlace:v1").digest();
}

const sign = (body: string, env: Env) => createHmac("sha256", key(env)).update(body).digest("base64url");

export function firmarEnlacePausa(p: { userId: number; ref: string; pausedAt: string; vence: Date }, env: Env = process.env): string {
  const payload: PausaEnlacePayload = { t: "pz", u: p.userId, r: p.ref, p: p.pausedAt, e: Math.floor(p.vence.getTime() / 1000) };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${body}.${sign(body, env)}`;
}

export type EnlacePausaLeido = { ok: true; payload: PausaEnlacePayload } | { ok: false; motivo: "forma" | "firma" | "vencido" };

/** Verifica forma, firma (tiempo constante) y vencimiento. No toca la base. */
export function leerEnlacePausa(token: string | null | undefined, now: Date = new Date(), env: Env = process.env): EnlacePausaLeido {
  if (!token || token.length > 400 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return { ok: false, motivo: "forma" };
  const [body, sig] = token.split(".");
  let want: Buffer;
  try {
    want = Buffer.from(sign(body, env));
  } catch {
    return { ok: false, motivo: "firma" }; // sin PORTAL_SESSION_SECRET
  }
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, motivo: "firma" };
  let p: PausaEnlacePayload;
  try {
    p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as PausaEnlacePayload;
  } catch {
    return { ok: false, motivo: "forma" };
  }
  if (p.t !== "pz" || !Number.isSafeInteger(p.u) || typeof p.r !== "string" || typeof p.p !== "string" || !Number.isFinite(p.e)) return { ok: false, motivo: "forma" };
  if (p.e * 1000 <= now.getTime()) return { ok: false, motivo: "vencido" };
  return { ok: true, payload: p };
}

/** Dirección completa del enlace (vence cuando vence el proceso más la prórroga posible: después no hay qué hacer). */
export function enlacePausa(o: { userId: number; ref: string; pausedAt: string; vence: Date; env?: Env }): string {
  const env = o.env ?? (process.env as Env);
  return `${portalBaseUrl(env)}${ENLACE_PATH}/${firmarEnlacePausa(o, env)}`;
}
