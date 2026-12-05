"use server";
/**
 * Corrida N — acciones de la pestaña Resultados de la encuesta de valor: agrupar por temas (modelo, al pulsar), anotar la
 * próxima acción de una oportunidad y agendar la inspección gratuita. Cada una vuelve a /portal/encuestas con los mismos
 * parámetros (pestaña y filtros) y un aviso en `raviso` / `rerror` (propios, para no chocar con los de la página).
 */
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { canUseValueInvites } from "@/lib/portal/survey/valor/invites";
import { getPortalStore } from "@/lib/portal/store";
import { loadValorConfig } from "@/lib/portal/survey/valor/config";
import { loadValorDataset } from "@/lib/portal/survey/valor/dataset";
import { applyValorFollowUp, OPPORTUNITY_KINDS, scheduleValorInspection, type ValorOpportunityKind } from "@/lib/portal/survey/valor/opportunities";
import { openAnswers } from "@/lib/portal/survey/valor/themes";
import { parseLimaLocal } from "@/lib/portal/ui/time";
import { llmAvailable } from "@/lib/llm/available";
import type { UsageSink } from "@/lib/guard/usage";

const RESULTADOS_BASE = "/portal/encuestas";

/** Solo se vuelve a /portal/encuestas (o el resumen); cualquier otra cosa -> la página base. */
function safeBack(raw: FormDataEntryValue | null): string {
  const v = typeof raw === "string" ? raw : "";
  if (!v.startsWith(RESULTADOS_BASE) || v.startsWith("//") || /[\r\n]/.test(v)) return RESULTADOS_BASE;
  const rest = v.slice(RESULTADOS_BASE.length);
  return rest === "" || rest.startsWith("?") || rest.startsWith("#") || rest.startsWith("/resumen") ? v : RESULTADOS_BASE;
}

function done(back: string, kind: "raviso" | "rerror", msg: string, hash: string): never {
  const url = new URL(back, "http://x");
  url.searchParams.delete("raviso");
  url.searchParams.delete("rerror");
  url.searchParams.set(kind, msg);
  redirect(`${url.pathname}${url.search}${hash}`);
}

export async function groupThemesAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const back = safeBack(formData.get("back"));
  if (!canUseValueInvites(user)) done(back, "rerror", "Tu rol no ve la encuesta de valor.", "");
  const store = await getPortalStore();
  const cfg = loadValorConfig();
  const ds = await loadValorDataset(store, user);
  const answers = openAnswers(ds.items, cfg);
  // el consumo del modelo se registra (y se limita) como el del bot: por usuario y en total, en el store del cotizador
  let sink: UsageSink | null = null;
  if (llmAvailable()) {
    try {
      const { getStore } = await import("@/lib/store");
      sink = await getStore();
    } catch (err) {
      console.warn(`[encuesta-valor] sin registro de consumo: ${(err as Error).message}`);
    }
  }
  // corrida R: el cliente del modelo se carga al agrupar, no al abrir la pestaña de resultados
  const { groupThemes } = await import("@/lib/llm/survey-themes");
  const res = await groupThemes(store, answers, { userId: user.id, usage: { phone: user.whatsapp ?? `portal-${user.id}`, sink, log: (m) => console.warn(`[encuesta-valor] ${m}`) } });
  if (!res.ok) done(back, "rerror", res.message, "#palabras");
  done(back, "raviso", res.cached ? "Ya estaba agrupado por temas." : `Listo: ${res.themes.temas.length} temas.`, "#palabras");
}

function responseId(formData: FormData): number | null {
  const id = Number(formData.get("responseId"));
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export async function valueFollowUpAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const back = safeBack(formData.get("back"));
  if (!canUseValueInvites(user)) done(back, "rerror", "Tu rol no ve la encuesta de valor.", "");
  const id = responseId(formData);
  const kind = String(formData.get("kind") ?? "") as ValorOpportunityKind;
  if (!id || !OPPORTUNITY_KINDS.includes(kind)) done(back, "rerror", "Pedido no válido.", "#oportunidades");
  const res = await applyValorFollowUp(await getPortalStore(), { responseId: id, kind, user, cfg: loadValorConfig() });
  done(back, res.ok ? "raviso" : "rerror", res.text, "#oportunidades");
}

export async function scheduleInspectionAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const back = safeBack(formData.get("back"));
  if (!canUseValueInvites(user)) done(back, "rerror", "Tu rol no ve la encuesta de valor.", "");
  const id = responseId(formData);
  if (!id) done(back, "rerror", "Pedido no válido.", "#oportunidades");
  const at = parseLimaLocal(String(formData.get("startsAt") ?? ""));
  if (!at) done(back, "rerror", "Elige la fecha y la hora de la inspección.", "#oportunidades");
  const lugar = String(formData.get("lugar") ?? "").trim().slice(0, 200) || null;
  const res = await scheduleValorInspection(await getPortalStore(), { responseId: id, user, startsAt: at, lugar, cfg: loadValorConfig() });
  done(back, res.ok ? "raviso" : "rerror", res.text, "#oportunidades");
}
