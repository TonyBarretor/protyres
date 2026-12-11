"use server";
/**
 * Respuesta de la encuesta pública (sin sesión: el token del enlace es la credencial). Valida en el servidor, guarda una
 * sola vez y vuelve a la página con el resultado (funciona sin JavaScript: formulario + redirect).
 *
 * Corrida M: con la respuesta guardada, avisa (onSurveyCompleted: portal, correo y WhatsApp) después de responder al
 * navegador (`after`). Con sesión del portal o ?prueba=1 es una respuesta de prueba: no cuenta y no avisa afuera.
 */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { SESSION_COOKIE } from "@/lib/portal/auth/constants";
import { getPortalStore } from "@/lib/portal/store";
import { entregaEvent, notifySurveyCompletedSafe } from "@/lib/portal/survey/notify";
import { submitSurvey } from "@/lib/portal/survey/service";
import { surveyFormTooLarge } from "@/lib/portal/survey/questions";
import { isSurveyTokenShape, SURVEY_PATH } from "@/lib/portal/survey/tokens";
import { pruebaMotivo } from "@/lib/portal/survey/valor/service";

export async function submitSurveyAction(formData: FormData): Promise<void> {
  const raw = formData.get("token");
  const token = typeof raw === "string" && isSurveyTokenShape(raw) ? raw : null;
  // el token solo tiene [A-Za-z0-9_-]: la ruta de vuelta no puede salir de /encuesta
  const back = token ? `${SURVEY_PATH}/${token}` : `${SURVEY_PATH}/invalido`;
  if (!token) redirect(back);
  const prueba = formData.get("prueba") === "1";
  const q = prueba ? "&prueba=1" : "";
  // límite de intentos y Content-Length: src/proxy.ts (src/lib/portal/survey/gate.ts); aquí el tamaño real del formulario
  if (surveyFormTooLarge(formData)) redirect(`${back}?error=tamano${q}`);
  const store = await getPortalStore();
  const sessionCookie = (await cookies()).get(SESSION_COOKIE)?.value ?? null;
  const motivo = await pruebaMotivo(store, { sessionCookie, pruebaParam: prueba });
  const r = await submitSurvey(store, token, formData, new Date(), { pruebaMotivo: motivo });
  if (r.ok) {
    await store.flush();
    after(() => notifySurveyCompletedSafe(store, () => entregaEvent(store, r.survey, r.answer)));
    redirect(`${back}?r=ok${q}`);
  }
  if (r.reason === "datos") redirect(`${back}?error=${r.errors.join(",")}${q}`);
  if (r.reason === "respondida") redirect(`${back}?r=ya${q}`);
  redirect(back);
}
