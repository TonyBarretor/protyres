import { checkRateLimit, clientIp } from "@/lib/portal/auth/rate-limit";
import { runCierre } from "@/lib/portal/avisos/correos";
import { getPortalStore } from "@/lib/portal/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Corrida S — segunda tarea diaria: "¿Cómo te fue hoy?" (vercel.json: "0 23 * * *" = 18:00 de Lima; el plan Hobby la
 * corre una vez al día con un desfase de hasta 59 minutos, entre las 18:00 y las 18:59). Mismo resguardo que
 * /api/cron/daily: límite de intentos por IP (ámbito `cron`) y `Authorization: Bearer $CRON_SECRET`. Solo correo (y la
 * notificación del teléfono por notifyUser); no usa WhatsApp. Prueba sin enviar nada:
 *   curl -H "Authorization: Bearer $CRON_SECRET" "http://localhost:3000/api/cron/cierre?dry=1"
 */
export async function GET(req: Request): Promise<Response> {
  const limit = await checkRateLimit({ store: getPortalStore }, "cron", { ip: clientIp(req.headers) });
  if (!limit.ok) return Response.json({ ok: false, error: "Demasiados intentos; vuelva a intentarlo más tarde" }, { status: 429, headers: { "retry-after": String(limit.retryAfterSec) } });
  const secret = process.env.CRON_SECRET;
  if (!secret) return Response.json({ ok: false, error: "CRON_SECRET no está configurado" }, { status: 500 });
  if ((req.headers.get("authorization") ?? "") !== `Bearer ${secret}`) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  const dryRun = new URL(req.url).searchParams.get("dry") === "1";
  const log = (m: string) => console.log(`[cron cierre] ${m}`);
  try {
    const store = await getPortalStore();
    const cierre = await runCierre({ store, now: new Date(), dryRun, env: process.env, log });
    if (!dryRun) await store.flush();
    return Response.json({ ok: true, dryRun, cierre });
  } catch (err) {
    return Response.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }
}
