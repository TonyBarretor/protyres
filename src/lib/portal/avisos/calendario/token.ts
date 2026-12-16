/**
 * Corrida S, parte 3 — la dirección privada del calendario de cada usuario (/api/calendario/<token>.ics).
 *
 * Token: 32 bytes (43 caracteres base64url) = HMAC-SHA256(PORTAL_SESSION_SECRET, "calendario:<usuario>:<creado en ms>").
 * En calendar_feeds solo va sha256(token) y la fecha de creación: la base sola no da la dirección (hace falta el secreto),
 * pero el portal puede volver a mostrarla en "Avisos" sin guardarla en claro (como los enlaces de acceso: auth/tokens.ts).
 * Regenerar = otra fecha de creación = otro token; la fila se reemplaza y la dirección anterior deja de servir.
 * `cerrar portal` (revokeAccess) borra la fila.
 */
import { createHmac } from "node:crypto";
import { portalBaseUrl, sessionSecret, sha256 } from "../../auth/tokens";
import type { CalendarFeed, PortalStore } from "../../store/types";

type Env = Record<string, string | undefined>;
type FeedStore = Pick<PortalStore, "getCalendarFeed" | "getCalendarFeedByHash" | "setCalendarFeed" | "deleteCalendarFeed">;

export const FEED_PATH = "/api/calendario";

/** Forma de un token (43 caracteres base64url); lo demás ni se busca. */
export const FEED_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** El token de una fila (lanza PortalAuthConfigError sin secreto). */
export function feedTokenFor(feed: Pick<CalendarFeed, "userId" | "createdAt">, env: Env = process.env): string {
  return createHmac("sha256", sessionSecret(env)).update(`calendario:${feed.userId}:${feed.createdAt.getTime()}`).digest("base64url");
}

/** El token vigente del usuario, o null si no tiene dirección (o el secreto cambió: hay que regenerarla). */
export async function feedTokenDe(store: FeedStore, userId: number, env: Env = process.env): Promise<string | null> {
  const feed = await store.getCalendarFeed(userId);
  if (!feed) return null;
  const token = feedTokenFor(feed, env);
  return sha256(token) === feed.tokenHash ? token : null;
}

/** Crea o regenera la dirección: la anterior deja de servir. Devuelve el token nuevo. */
export async function regenerarFeed(store: FeedStore, userId: number, opts: { env?: Env; now?: Date } = {}): Promise<string> {
  const env = opts.env ?? process.env;
  let at = new Date(Math.floor((opts.now ?? new Date()).getTime()));
  const prev = await store.getCalendarFeed(userId);
  // dos regeneraciones en el mismo milisegundo darían el mismo token
  if (prev && prev.createdAt.getTime() >= at.getTime()) at = new Date(prev.createdAt.getTime() + 1);
  const token = feedTokenFor({ userId, createdAt: at }, env);
  await store.setCalendarFeed(userId, sha256(token), at);
  return token;
}

/** Quita la dirección (nadie puede volver a leerla). */
export async function borrarFeed(store: FeedStore, userId: number): Promise<boolean> {
  const had = await store.getCalendarFeed(userId);
  await store.deleteCalendarFeed(userId);
  return !!had;
}

/** "abc….ics" o "abc…" → el usuario dueño, o null (forma inválida o token desconocido). */
export async function feedUserIdDe(store: FeedStore, raw: string): Promise<number | null> {
  const token = raw.replace(/\.ics$/i, "");
  if (!FEED_TOKEN_RE.test(token)) return null;
  const feed = await store.getCalendarFeedByHash(sha256(token));
  return feed ? feed.userId : null;
}

export interface FeedUrls {
  https: string;
  webcal: string;
  google: string;
  outlookPersonal: string;
  outlookTrabajo: string;
}

/**
 * Las direcciones y los enlaces directos de suscripción (no documentados oficialmente por los proveedores, observados al
 * 16/12/2026; si uno deja de servir, los pasos escritos siguen valiendo): Google `calendar/r?cid=<webcal://…>`, Outlook
 * personal (outlook.live.com) y de trabajo o escuela (outlook.office.com) `calendar/0/addfromweb?url=…&name=…`.
 */
export function feedUrls(token: string, nombre: string, env: Env = process.env): FeedUrls {
  const https = `${portalBaseUrl(env)}${FEED_PATH}/${token}.ics`;
  const webcal = https.replace(/^https?:\/\//, "webcal://");
  const name = encodeURIComponent(calendarName(nombre));
  return {
    https,
    webcal,
    google: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`,
    outlookPersonal: `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(https)}&name=${name}`,
    outlookTrabajo: `https://outlook.office.com/calendar/0/addfromweb?url=${encodeURIComponent(https)}&name=${name}`,
  };
}

/** "Agenda 360 Tyres · Frank Pérez". */
export function calendarName(nombre: string): string {
  const n = nombre.replace(/\s+/g, " ").trim().slice(0, 60);
  return n ? `Agenda 360 Tyres · ${n}` : "Agenda 360 Tyres";
}
