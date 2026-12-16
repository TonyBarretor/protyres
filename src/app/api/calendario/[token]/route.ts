import { handleCalendarFeed } from "@/lib/portal/avisos/calendario/feed";
import { getPortalStore } from "@/lib/portal/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Corrida S — suscripción al calendario: /api/calendario/<token>.ics (también como webcal://). Solo lectura de la Agenda
 * de ese usuario; el token se busca por su sha256 (calendar_feeds). Lógica y pruebas: src/lib/portal/avisos/calendario/feed.ts.
 */
export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await ctx.params;
  return handleCalendarFeed(req, token, { store: await getPortalStore(), log: (m) => console.log(`[portal] ${m}`) });
}
