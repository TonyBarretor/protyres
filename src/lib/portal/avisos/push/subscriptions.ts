/**
 * Corrida S, parte 4 — suscripciones Web Push de cada usuario (una por dispositivo). El usuario sale SIEMPRE de la sesión
 * (la server action llama a requireUser), nunca de lo que mande el navegador.
 *
 * Seguridad: el servidor hace POST a la dirección (`endpoint`) que manda el navegador; para que no sirva para llamar a
 * cualquier sitio solo se aceptan https de los servicios de push conocidos (Apple, Google/FCM, Mozilla, Microsoft).
 */
import type { PortalStore, PushSubscriptionRow } from "../../store/types";

/** Servicios de push de los navegadores (Safari/iOS, Chrome/Android, Firefox, Edge). */
export const PUSH_HOSTS = /^(?:[a-z0-9-]+\.)*(?:push\.apple\.com|fcm\.googleapis\.com|android\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/i;

/** Dispositivos por usuario: al pasar el tope se borra el más antiguo. */
export const MAX_DISPOSITIVOS = 8;

export interface SubscriptionJson {
  endpoint?: unknown;
  keys?: { p256dh?: unknown; auth?: unknown } | null;
}

export type SubscriptionCheck = { ok: true; endpoint: string; p256dh: string; auth: string } | { ok: false; error: string };

const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

/** Valida lo que manda el navegador (PushSubscription.toJSON()). */
export function checkSubscription(sub: SubscriptionJson | null | undefined, hosts: RegExp = PUSH_HOSTS): SubscriptionCheck {
  const endpoint = typeof sub?.endpoint === "string" ? sub.endpoint.trim() : "";
  if (!endpoint || endpoint.length > 1000) return { ok: false, error: "suscripción sin dirección" };
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return { ok: false, error: "dirección de suscripción no válida" };
  }
  if (url.protocol !== "https:" || !hosts.test(url.hostname)) return { ok: false, error: "servicio de push no reconocido" };
  const p256dh = typeof sub?.keys?.p256dh === "string" ? sub.keys.p256dh.trim() : "";
  const auth = typeof sub?.keys?.auth === "string" ? sub.keys.auth.trim() : "";
  if (!B64URL.test(p256dh) || p256dh.length < 80 || p256dh.length > 100) return { ok: false, error: "clave del dispositivo no válida" };
  if (!B64URL.test(auth) || auth.length < 16 || auth.length > 32) return { ok: false, error: "clave del dispositivo no válida" };
  return { ok: true, endpoint, p256dh, auth };
}

/** Guarda (o actualiza) el dispositivo del usuario de la sesión. */
export async function guardarSuscripcion(
  store: PortalStore,
  userId: number,
  sub: SubscriptionJson | null | undefined,
  opts: { userAgent?: string | null; now?: Date; hosts?: RegExp } = {},
): Promise<{ ok: true; row: PushSubscriptionRow } | { ok: false; error: string }> {
  const c = checkSubscription(sub, opts.hosts);
  if (!c.ok) return c;
  const row = await store.upsertPushSubscription({ userId, endpoint: c.endpoint, p256dh: c.p256dh, auth: c.auth, userAgent: (opts.userAgent ?? "").slice(0, 300) || null, at: opts.now });
  const mine = await store.listPushSubscriptions({ userId });
  if (mine.length > MAX_DISPOSITIVOS) {
    const viejos = [...mine].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).slice(0, mine.length - MAX_DISPOSITIVOS);
    for (const v of viejos) if (v.endpoint !== row.endpoint) await store.deletePushSubscription(v.endpoint, userId);
  }
  return { ok: true, row };
}

/** Quita un dispositivo, solo si es del usuario (por id o por endpoint). */
export async function quitarDispositivo(store: PortalStore, userId: number, ref: { id?: number; endpoint?: string }): Promise<boolean> {
  const mine = await store.listPushSubscriptions({ userId });
  const row = mine.find((s) => (ref.id !== undefined && s.id === ref.id) || (ref.endpoint !== undefined && s.endpoint === ref.endpoint));
  if (!row) return false;
  return store.deletePushSubscription(row.endpoint, userId);
}

/** "iPhone · Safari", "Android · Chrome"… para la lista de dispositivos (sin mostrar el endpoint). */
export function nombreDispositivo(ua: string | null | undefined): string {
  const s = ua ?? "";
  const so = /iPhone/.test(s) ? "iPhone" : /iPad/.test(s) ? "iPad" : /Android/.test(s) ? "Android" : /Windows/.test(s) ? "Windows" : /Mac OS X|Macintosh/.test(s) ? "Mac" : /Linux/.test(s) ? "Linux" : "Dispositivo";
  const nav = /EdgA?\//.test(s) ? "Edge" : /SamsungBrowser/.test(s) ? "Samsung Internet" : /Firefox|FxiOS/.test(s) ? "Firefox" : /CriOS|Chrome\//.test(s) ? "Chrome" : /Safari\//.test(s) ? "Safari" : "";
  return nav ? `${so} · ${nav}` : so;
}

/** Versión de iOS del navegador ("iPhone OS 16_3" → 16.3), o null si no es iPhone/iPad. */
export function iosVersion(ua: string | null | undefined): number | null {
  const m = /(?:iPhone|iPad|iPod)[^)]*?OS (\d+)[_.](\d+)/.exec(ua ?? "");
  return m ? Number(m[1]) + Number(m[2]) / 100 : null;
}

/** Web Push en iPhone/iPad: iOS 16.4 o superior, y solo con el portal añadido a la pantalla de inicio. */
export const IOS_MIN_PUSH = 16.04;
