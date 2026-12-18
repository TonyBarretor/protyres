import { registrarEventoAviso } from "@/lib/portal/avisos/mostrado";
import { getPortalStore } from "@/lib/portal/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Corrida U — confirmación de entrega desde el service worker (public/sw.js): { t: "<id>.<firma>", ev: "mostrado" |
 * "abierto", visible? }. Sin sesión (el service worker no la manda): la firma (avisos/mostrado.ts) solo permite anotar
 * esas fechas en ese aviso. Idempotente. 204 bien; 400 cuerpo raro; 403 firma mala; 404 aviso que no existe o viejo.
 */
const MAX_BODY = 2000;

export async function POST(req: Request): Promise<Response> {
  const raw = await req.text().catch(() => "");
  if (!raw || raw.length > MAX_BODY) return new Response(null, { status: 400 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response(null, { status: 400 });
  }
  try {
    const store = await getPortalStore();
    const r = await registrarEventoAviso(store, body, { now: new Date(), env: process.env });
    if (!r.ok) return new Response(null, { status: r.status });
    await store.flush();
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.warn(`[avisos] confirmación del teléfono: ${(err as Error).message}`);
    return new Response(null, { status: 500 });
  }
}
