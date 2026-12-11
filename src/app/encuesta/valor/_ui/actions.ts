"use server";
/**
 * Corrida N — server action de la encuesta de valor (enlace personal y general; sin sesión). Cada pantalla es un
 * formulario que llega aquí y vuelve con redirect (funciona sin JavaScript). op: "empezar" (inicio o paso 0 del general),
 * "paso" (guardar una pregunta: dir = siguiente/atras/saltar), "nueva" (otra persona de la misma empresa).
 * Límite de intentos y Content-Length: src/proxy.ts (survey/valor/gate.ts); aquí el tamaño real del formulario.
 * Corrida M: al completarse, aviso de respuesta nueva (onSurveyCompleted) después de responder al navegador.
 */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { SESSION_COOKIE } from "@/lib/portal/auth/constants";
import { getPortalStore } from "@/lib/portal/store";
import { notifySurveyCompletedSafe, valorEvent } from "@/lib/portal/survey/notify";
import { isSurveyTokenShape } from "@/lib/portal/survey/tokens";
import { resumeStep, valorFormTooLarge } from "@/lib/portal/survey/valor/questions";
import {
  parseStepDir,
  RESPONDENT_COOKIE,
  respondentCookie,
  saveValueStep,
  startValueResponse,
  valorPath,
  valorStepUrl,
  type ValorLinkRef,
} from "@/lib/portal/survey/valor/service";
import { VALUE_SURVEY_PATH } from "@/lib/portal/survey/valor/tokens";

function refOf(v: FormDataEntryValue | null): ValorLinkRef | null {
  if (v === "general") return { kind: "general" };
  return typeof v === "string" && isSurveyTokenShape(v) ? { kind: "empresa", token: v } : null;
}

export async function valorAction(formData: FormData): Promise<void> {
  const ref = refOf(formData.get("link"));
  // el token solo tiene [A-Za-z0-9_-]: la ruta de vuelta no puede salir de /encuesta
  if (!ref) redirect(`${VALUE_SURVEY_PATH}/invalido`);
  const prueba = formData.get("prueba") === "1";
  const pasoRaw = Number(formData.get("paso"));
  const paso = Number.isInteger(pasoRaw) && pasoRaw >= 0 && pasoRaw <= 11 ? pasoRaw : undefined;
  if (valorFormTooLarge(formData)) redirect(valorStepUrl(ref, { p: paso || undefined, error: ["tamano"], prueba }));

  const jar = await cookies();
  const cookieValue = jar.get(RESPONDENT_COOKIE)?.value ?? null;
  const sessionCookie = jar.get(SESSION_COOKIE)?.value ?? null;
  const store = await getPortalStore();
  const op = formData.get("op");

  if (op === "nueva" && ref.kind === "general") {
    // el general vuelve a pedir la empresa: se olvida la respuesta de este teléfono (queda guardada) y se empieza de cero
    jar.delete({ name: RESPONDENT_COOKIE, path: valorPath(ref) });
    redirect(valorStepUrl(ref, { prueba }));
  }
  if (op === "empezar" || op === "nueva") {
    const r = await startValueResponse(store, { ref, cookieValue, nueva: op === "nueva", form: formData, sessionCookie, pruebaParam: prueba });
    if (!r.ok) redirect(r.reason === "invalido" ? valorPath(ref) : valorStepUrl(ref, { error: r.errors, prueba }));
    await store.flush();
    if (r.created) {
      const c = respondentCookie(r.cookieValue, ref);
      jar.set(c.name, c.value, c.options);
    }
    redirect(valorStepUrl(ref, { p: resumeStep(r.response), prueba }));
  }

  const r = await saveValueStep(store, { ref, cookieValue, step: paso ?? 1, dir: parseStepDir(formData.get("dir")), form: formData });
  await store.flush();
  if (!r.ok) {
    if (r.reason === "datos") redirect(valorStepUrl(ref, { p: r.step, error: r.errors, prueba }));
    // enlace revocado o sin respuesta en este teléfono (cookie borrada): al inicio del enlace
    redirect(valorStepUrl(ref, { prueba }));
  }
  if (r.next === "fin") {
    // corrida M: aviso de respuesta nueva (las de prueba solo dejan una línea en el registro)
    if (r.completed) after(() => notifySurveyCompletedSafe(store, () => valorEvent(store, r.response)));
    redirect(valorPath(ref));
  }
  redirect(valorStepUrl(ref, { p: r.next, prueba }));
}
