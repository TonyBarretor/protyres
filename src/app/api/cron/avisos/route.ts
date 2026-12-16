import { createHash, timingSafeEqual } from "node:crypto";
import { checkRateLimit, clientIp } from "@/lib/portal/auth/rate-limit";
import { correrDisparador } from "@/lib/portal/avisos/disparador/core";
import { runCierre } from "@/lib/portal/avisos/correos/cierre";
import { getPortalStore } from "@/lib/portal/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Corrida S, parte 4 — disparador de avisos (src/lib/portal/avisos/disparador/core.ts): lo que vence en los próximos
 * minutos sale por notifyUser. Lo llama cada 5 minutos el pg_cron de Supabase (npm run portal:avisos-cron) con
 * `Authorization: Bearer $CRON_SECRET`; GET o POST. Idempotente: cada aviso sale una vez (reminder_sends).
 * Prueba sin enviar nada:
 *   curl -H "Authorization: Bearer $CRON_SECRET" "http://localhost:3000/api/cron/avisos?dry=1"
 */
const sameSecret = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

async function handle(req: Request): Promise<Response> {
  // límite por IP antes de mirar el secreto (frena a quien intente adivinarlo)
  const limit = await checkRateLimit({ store: getPortalStore }, "cronAvisos", { ip: clientIp(req.headers) });
  if (!limit.ok) return Response.json({ ok: false, error: "Demasiados intentos; vuelva a intentarlo más tarde" }, { status: 429, headers: { "retry-after": String(limit.retryAfterSec) } });
  const secret = process.env.CRON_SECRET;
  if (!secret) return Response.json({ ok: false, error: "CRON_SECRET no está configurado" }, { status: 500 });
  if (!sameSecret(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  const dryRun = new URL(req.url).searchParams.get("dry") === "1";
  const log = (m: string) => console.log(`[cron avisos] ${m}`);
  try {
    const store = await getPortalStore();
    const r = await correrDisparador(store, { now: new Date(), env: process.env, dryRun, origen: "cron", log });
    // el correo de cierre "¿Cómo te fue hoy?" sale a avisos.horaCierre (su dedupeKey del día evita duplicarlo con el cron de las 18:00)
    const cierre = await runCierre({ store, now: new Date(), dryRun, env: process.env, log, respetarHora: true }).catch((err: unknown) => (log(`cierre: ${(err as Error).message}`), null));
    if (!dryRun) await store.flush();
    return Response.json({ ...r, dryRun, avisos: r.avisos.length, detalle: r.avisos.map((a) => ({ tipo: a.tipo, canales: a.canales })), cierre: cierre ? { antesDeHora: !!cierre.antesDeHora } : null });
  } catch (err) {
    return Response.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
