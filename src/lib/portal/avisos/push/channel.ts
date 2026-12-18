/**
 * Corrida S, parte 4 — notificaciones del teléfono (Web Push con VAPID). El portal instalado en la pantalla de inicio
 * (PWA) recibe los avisos sin costo de Meta.
 *
 * Dependencia `web-push`: firma VAPID (JWT ES256, RFC 8292) y cifrado del contenido (aes128gcm, RFC 8291). Hacerlo a mano
 * es delicado y ninguna dependencia existente lo hace.
 *
 * Claves: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY (npm run portal:vapid-keys) y VAPID_SUBJECT ("mailto:…" o "https://…"; si
 * falta, la dirección https del portal). Sin claves el canal queda apagado sin error: notifyUser cae al correo y
 * /api/health lo dice (`push`).
 *
 * Al enviar: 404/410 del servicio de push = la suscripción ya no existe (desinstaló, quitó el permiso): se borra. Otro
 * error queda en last_error del dispositivo; un envío bueno, en last_ok_at.
 *
 * En pruebas y en el simulador configurePushSender() reemplaza el envío: nunca sale un push real.
 *
 * Corrida U: solo una respuesta 2xx del servicio de push cuenta como enviada (aunque el envío no lance); el código de
 * cada dispositivo vuelve en `status` ("201", "201 · 410") y queda en reminder_sends.provider_status. Sin `Topic`: un
 * Topic igual hace que el servicio de push reemplace un aviso aún no entregado por otro (y la etiqueta, por tarea, hacía
 * que en el teléfono uno nuevo reemplazara al anterior sin sonar); cada aviso va por su cuenta. 2xx solo dice que el
 * servicio lo aceptó: que el teléfono lo mostró lo confirma el service worker (avisos/mostrado.ts).
 */
import type { PortalStore, PortalUser, PushSubscriptionRow } from "../../store/types";
import type { PushChannel, PushPayload } from "../notify";

type Env = Record<string, string | undefined>;

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export type PushStatus = { ready: true; keys: VapidKeys } | { ready: false; reason: string };

const B64URL = /^[A-Za-z0-9_-]+$/;

/** Dirección "https://…" del portal (para VAPID_SUBJECT por defecto), o null. */
function httpsBase(env: Env): string | null {
  const explicit = (env.PORTAL_BASE_URL ?? "").trim();
  if (explicit.startsWith("https://")) return explicit.replace(/\/+$/, "");
  const vercel = (env.VERCEL_PROJECT_PRODUCTION_URL ?? "").trim();
  return vercel ? `https://${vercel.replace(/^https?:\/\//, "").replace(/\/+$/, "")}` : null;
}

/** ¿Hay claves VAPID válidas? (no las verifica criptográficamente: solo forma y largo). */
export function pushStatus(env: Env = process.env): PushStatus {
  const publicKey = (env.VAPID_PUBLIC_KEY ?? "").trim();
  const privateKey = (env.VAPID_PRIVATE_KEY ?? "").trim();
  if (!publicKey || !privateKey) return { ready: false, reason: "faltan las claves VAPID (pública y privada)" };
  // clave pública P-256 sin comprimir: 65 bytes = 87 caracteres base64url; privada: 32 bytes = 43
  if (!B64URL.test(publicKey) || Buffer.from(publicKey, "base64url").length !== 65) return { ready: false, reason: "la clave VAPID pública no tiene la forma correcta" };
  if (!B64URL.test(privateKey) || Buffer.from(privateKey, "base64url").length !== 32) return { ready: false, reason: "la clave VAPID privada no tiene la forma correcta" };
  const subject = (env.VAPID_SUBJECT ?? "").trim() || httpsBase(env) || "";
  if (!/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(subject)) return { ready: false, reason: "falta el sujeto VAPID (mailto:correo o la dirección https del portal)" };
  return { ready: true, keys: { publicKey, privateKey, subject } };
}

/** Clave pública para el navegador (pushManager.subscribe), o null si el canal está apagado. */
export function vapidPublicKey(env: Env = process.env): string | null {
  const s = pushStatus(env);
  return s.ready ? s.keys.publicKey : null;
}

/** Un envío a un dispositivo. Lanza con `statusCode` si el servicio de push lo rechaza (como web-push). */
export type PushSender = (sub: Pick<PushSubscriptionRow, "endpoint" | "p256dh" | "auth">, body: string, opts: { keys: VapidKeys; ttl: number; urgency: "high" | "normal"; topic?: string }) => Promise<{ statusCode: number }>;

let senderOverride: PushSender | null = null;

/** Pruebas y simulador: reemplaza el envío real (null = web-push). */
export function configurePushSender(s: PushSender | null): void {
  senderOverride = s;
}

const realSender: PushSender = async (sub, body, opts) => {
  const webpush = (await import("web-push")).default;
  const r = await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, body, {
    vapidDetails: { subject: opts.keys.subject, publicKey: opts.keys.publicKey, privateKey: opts.keys.privateKey },
    TTL: opts.ttl,
    urgency: opts.urgency,
    ...(opts.topic ? { topic: opts.topic } : {}),
    timeout: 8000,
  });
  return { statusCode: r.statusCode };
};

/** Vida del aviso en el servicio de push si el teléfono está apagado: un aviso "en 10 minutos" no sirve horas después. */
export const PUSH_TTL_SEC = 30 * 60;

/** Lo que viaja al service worker (public/sw.js lee estos campos). Solo texto corto: sin costos ni datos sensibles. */
export function pushBody(p: PushPayload): string {
  return JSON.stringify({
    title: p.title,
    body: p.body,
    url: p.url,
    ...(p.tag ? { tag: p.tag } : {}),
    ...(p.actions?.length ? { actions: p.actions.slice(0, 2) } : {}),
    ...(p.ack ? { ack: p.ack } : {}),
  });
}

const ok2xx = (code: number) => code >= 200 && code < 300;

const statusOf = (err: unknown): number | null => {
  const c = (err as { statusCode?: unknown })?.statusCode;
  return typeof c === "number" ? c : null;
};

export interface PushSendReport {
  delivered: number;
  removed: number;
  failed: number;
  error?: string;
  /** Corrida U: código del servicio de push por dispositivo, en el orden de los dispositivos ("201 · 410"). */
  status?: string;
}

/** Envía a todos los dispositivos del usuario. 404/410: borra la suscripción. Nunca lanza. */
export async function sendPushToUser(store: PortalStore, user: Pick<PortalUser, "id">, payload: PushPayload, env: Env = process.env, now: Date = new Date()): Promise<PushSendReport> {
  const status = pushStatus(env);
  if (!status.ready) return { delivered: 0, removed: 0, failed: 0, error: status.reason };
  const subs = await store.listPushSubscriptions({ userId: user.id });
  if (!subs.length) return { delivered: 0, removed: 0, failed: 0, error: "sin dispositivos" };
  const send = senderOverride ?? realSender;
  const body = pushBody(payload);
  const out: PushSendReport = { delivered: 0, removed: 0, failed: 0 };
  const errors: string[] = [];
  const codes: (number | null)[] = subs.map(() => null);
  await Promise.all(
    subs.map(async (s, i) => {
      try {
        const r = await send(s, body, { keys: status.keys, ttl: PUSH_TTL_SEC, urgency: "high" });
        codes[i] = r.statusCode;
        if (!ok2xx(r.statusCode)) throw Object.assign(new Error(`HTTP ${r.statusCode}`), { statusCode: r.statusCode });
        out.delivered++;
        await store.markPushSubscription(s.endpoint, { lastOkAt: now, lastError: null }).catch(() => undefined);
      } catch (err) {
        const code = statusOf(err);
        codes[i] = code;
        if (code === 404 || code === 410) {
          out.removed++;
          await store.deletePushSubscription(s.endpoint).catch(() => undefined);
          errors.push(`dispositivo dado de baja (${code})`);
          return;
        }
        out.failed++;
        const msg = `${code ? `HTTP ${code}: ` : ""}${(err as Error)?.message ?? String(err)}`.slice(0, 300);
        errors.push(msg);
        await store.markPushSubscription(s.endpoint, { lastError: msg }).catch(() => undefined);
      }
    }),
  );
  if (errors.length && !out.delivered) out.error = errors.join("; ");
  out.status = codes.map((c) => (c === null ? "sin respuesta" : String(c))).join(" · ");
  return out;
}

/** El canal que usa notifyUser (avisos/notify.ts lo carga solo si nadie registró otro). */
export const webPushChannel: PushChannel = {
  available: (env) => pushStatus(env).ready,
  send: async (store, user, payload, env) => {
    const r = await sendPushToUser(store, user, payload, env);
    return { delivered: r.delivered, ...(r.error ? { error: r.error } : {}), ...(r.status ? { status: r.status } : {}) };
  },
};
