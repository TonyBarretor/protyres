/**
 * Corrida M — GET /portal/encuestas/nuevas -> { count }: respuestas de encuesta sin ver por el usuario de la sesión (el
 * globo junto a "Encuestas" en el menú). Lo pide el menú desde el navegador después de pintar la página: así el globo no
 * suma consultas al render de ninguna sección (presupuesto de la corrida R). Sin sesión o sin permiso: 0.
 */
import { getCurrentUser } from "@/lib/portal/auth/session";
import { getPortalStore } from "@/lib/portal/store";
import { canSeeSurveyNotices, unseenSurveyResponses } from "@/lib/portal/survey/seen";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const user = await getCurrentUser().catch(() => null);
  const count = user && canSeeSurveyNotices(user) ? (await unseenSurveyResponses(await getPortalStore(), user)).count : 0;
  return Response.json({ count }, { headers: { "cache-control": "no-store" } });
}
