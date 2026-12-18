/**
 * Corrida U — confirmación de entrega de las notificaciones del teléfono. Cada aviso push lleva `ack` = "<id>.<firma>"
 * (id de su fila en reminder_sends; firma HMAC-SHA256 con una clave derivada de PORTAL_SESSION_SECRET solo para esto).
 * El service worker (public/sw.js) lo devuelve a /api/avisos/mostrado al mostrar la notificación ("mostrado") y al
 * tocarla ("abierto"). Idempotente: cada fecha se anota la primera vez. La firma no da sesión ni acceso: solo permite
 * anotar esas dos fechas en ese aviso.
 *
 * Sin la confirmación a los 3 minutos sale el respaldo por correo (disparador/respaldo.ts).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { sessionSecret } from "../auth/tokens";
import type { PortalStore } from "../store/types";

type Env = Record<string, string | undefined>;

/** Confirmaciones más viejas que esto no se aceptan (el aviso ya se resolvió). */
export const ACK_MAX_DIAS = 7;

const key = (env: Env) => createHmac("sha256", sessionSecret(env)).update("protyres:avisos:mostrado:v1").digest();
const sign = (id: number, env: Env) => createHmac("sha256", key(env)).update(String(id)).digest("base64url").slice(0, 32);

export function firmarAck(id: number, env: Env = process.env): string {
  return `${id}.${sign(id, env)}`;
}

/** Sin PORTAL_SESSION_SECRET: el aviso sale sin confirmación (el respaldo por correo lo cubre). */
export function firmarAckSeguro(id: number, env: Env = process.env): string | undefined {
  try {
    return firmarAck(id, env);
  } catch {
    return undefined;
  }
}

/** El id del aviso si la firma es buena; null si no. Tiempo constante. */
export function leerAck(token: unknown, env: Env = process.env): number | null {
  if (typeof token !== "string" || token.length > 80) return null;
  const m = /^(\d{1,12})\.([A-Za-z0-9_-]{32})$/.exec(token);
  if (!m) return null;
  const id = Number(m[1]);
  if (!Number.isSafeInteger(id)) return null;
  let want: Buffer;
  try {
    want = Buffer.from(sign(id, env));
  } catch {
    return null;
  }
  const got = Buffer.from(m[2]);
  return want.length === got.length && timingSafeEqual(want, got) ? id : null;
}

export type EventoAviso = "mostrado" | "abierto";

export type EventoResultado = { ok: true; id: number } | { ok: false; status: 400 | 403 | 404 };

/** Anota lo que confirmó el teléfono. `visible: false` (no quedó a la vista) queda como motivo para el diagnóstico. */
export async function registrarEventoAviso(store: PortalStore, body: unknown, o: { now?: Date; env?: Env } = {}): Promise<EventoResultado> {
  const now = o.now ?? new Date();
  const env = o.env ?? (process.env as Env);
  const b = (body && typeof body === "object" ? body : {}) as { t?: unknown; ev?: unknown; visible?: unknown };
  if (b.ev !== "mostrado" && b.ev !== "abierto") return { ok: false, status: 400 };
  const id = leerAck(b.t, env);
  if (id === null) return { ok: false, status: 403 };
  const row = await store.getReminderSend(id);
  if (!row || row.canal !== "push" || now.getTime() - row.createdAt.getTime() > ACK_MAX_DIAS * 24 * 3600_000) return { ok: false, status: 404 };
  await store.markReminderSendEvento(id, b.ev, now);
  if (b.ev === "mostrado" && b.visible === false && !row.motivo) await store.updateReminderSend(id, { motivo: "no_visible" });
  return { ok: true, id };
}
