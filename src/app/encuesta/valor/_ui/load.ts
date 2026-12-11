/**
 * Corrida N — lo común de las dos páginas de la encuesta de valor: cookies (respondiente y sesión del portal), ?p=,
 * ?prueba=1, ?error= y el user-agent (las vistas previas de enlaces no cuentan como apertura).
 */
import { cookies, headers } from "next/headers";
import { SESSION_COOKIE } from "@/lib/portal/auth/constants";
import { getPortalStore } from "@/lib/portal/store";
import { firmaLine, loadSurveyFirma } from "@/lib/portal/survey/encuestas-config";
import { isValorFieldError, type ValorFieldError } from "@/lib/portal/survey/valor/questions";
import { RESPONDENT_COOKIE, valueSurveyView, type ValorLinkRef, type ValorView } from "@/lib/portal/survey/valor/service";

export type SearchParams = Record<string, string | string[] | undefined>;

const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export const VALOR_METADATA = { title: "Encuesta · 360 Tyres", robots: { index: false, follow: false } };

export async function loadValorScreen(ref: ValorLinkRef, sp: SearchParams): Promise<{ view: ValorView; errors: ValorFieldError[]; pruebaParam: boolean; firma: string }> {
  const jar = await cookies();
  const h = await headers();
  const pRaw = str(sp.p);
  const requestedStep = pRaw && /^\d{1,2}$/.test(pRaw) ? Number(pRaw) : null;
  const pruebaParam = str(sp.prueba) === "1";
  const store = await getPortalStore();
  // corrida M: la encuesta la firma postventa (firma vigente), nunca el vendedor
  const firmaP = loadSurveyFirma(store).then(firmaLine);
  const view = await valueSurveyView(store, {
    ref,
    cookieValue: jar.get(RESPONDENT_COOKIE)?.value ?? null,
    sessionCookie: jar.get(SESSION_COOKIE)?.value ?? null,
    pruebaParam,
    requestedStep,
    userAgent: h.get("user-agent"),
  });
  const errors = [...new Set((str(sp.error) ?? "").split(",").filter(isValorFieldError))];
  // los errores son de la pantalla que los produjo: en otra pregunta (la URL se adelantó) no se muestran
  const shown = view.status === "paso" && requestedStep !== null && view.step !== requestedStep ? [] : errors;
  return { view, errors: shown, pruebaParam, firma: await firmaP };
}
