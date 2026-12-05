"use server";
/**
 * Corrida P — responder el sondeo desde la ficha: una respuesta a mano (origen "portal") o confirmar lo que el sistema
 * propone (origen "sistema"; la propuesta se vuelve a calcular aquí, no se confía en lo que manda el navegador). El permiso
 * lo verifica guardarRespuestas (canEditCentro). Si cambian las medidas o el volumen, Match Venta se recalcula como en
 * las acciones de Match Venta (recalcMatchSafely con el stock propio).
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { recalcMatchSafely } from "@/lib/portal/match/recalc";
import { propuestasSondeo } from "@/lib/portal/sondeo/propuestas";
import { cargarSondeo, guardarRespuestas } from "@/lib/portal/sondeo/service";
import { getPortalStore } from "@/lib/portal/store";
import type { PortalStore, SondeoOrigen, SondeoValor } from "@/lib/portal/store/types";
import { parseRespuestaForm } from "@/lib/portal/ui/centro";
import { formId } from "@/lib/portal/ui/labels";
import { ownStockSource } from "@/lib/store/own-stock";

function volver(companyId: number, kind: "aviso" | "error", msg: string, ancla = "sondeo"): never {
  redirect(`/portal/empresas/${companyId}?${new URLSearchParams({ [kind]: msg })}#${ancla}`);
}

async function ctx(formData: FormData) {
  const user = await requireUser();
  const store = await getPortalStore();
  const companyId = formId(formData, "companyId");
  const preguntaId = formId(formData, "preguntaId");
  if (!companyId || !(await store.getCompany(companyId))) redirect(`/portal?${new URLSearchParams({ error: "Empresa no encontrada." })}`);
  if (!preguntaId) volver(companyId, "error", "No encuentro esa pregunta del sondeo.");
  const pregunta = await store.getSondeoPregunta(preguntaId);
  if (!pregunta) volver(companyId, "error", "No encuentro esa pregunta del sondeo.");
  return { user, store, companyId, pregunta };
}

async function guardar(store: PortalStore, user: Awaited<ReturnType<typeof requireUser>>, companyId: number, preguntaId: number, valor: SondeoValor, origen: SondeoOrigen): Promise<never> {
  const r = await guardarRespuestas(store, user, companyId, [{ preguntaId, valor }], origen);
  if (!r.ok) volver(companyId, "error", r.error, `p-${preguntaId}`);
  if (r.cambioMatch) {
    const c = await store.getCompany(companyId);
    await recalcMatchSafely({ store, prices: ownStockSource(), why: `sondeo de ${c?.razonSocial ?? `#${companyId}`}` });
  }
  await store.flush();
  revalidatePath("/portal", "layout");
  volver(companyId, "aviso", r.guardadas.length ? "Respuesta guardada." : "Esa respuesta ya estaba así.", `p-${preguntaId}`);
}

export async function responderSondeoAction(formData: FormData): Promise<void> {
  const { user, store, companyId, pregunta } = await ctx(formData);
  const v = parseRespuestaForm(pregunta, formData);
  if (!v.ok) volver(companyId, "error", v.error, `p-${pregunta.id}`);
  await guardar(store, user, companyId, pregunta.id, v.valor, "portal");
}

/** Confirmar la propuesta n.º `idx` de esa pregunta (la recalcula con los datos de hoy). */
export async function confirmarPropuestaAction(formData: FormData): Promise<void> {
  const { user, store, companyId, pregunta } = await ctx(formData);
  const view = await cargarSondeo(store, user, companyId);
  if (!view) volver(companyId, "error", "Esa empresa es de otro vendedor: no puedes responder su sondeo.");
  const [flota, ventas] = await Promise.all([store.fleetByBrand(companyId), store.querySales({ companyRucs: [view.company.ruc], limit: 2000 })]);
  const props = propuestasSondeo(view.company, view.preguntas, view.respuestas, view.juego, { flota, ventas }).get(pregunta.id) ?? [];
  const idx = Number.parseInt(String(formData.get("idx") ?? "0"), 10);
  const p = props[Number.isSafeInteger(idx) && idx >= 0 ? idx : 0];
  if (!p) volver(companyId, "error", "Ya no hay nada que proponer para esa pregunta (quizá ya la respondieron).", `p-${pregunta.id}`);
  await guardar(store, user, companyId, pregunta.id, p.valor, "sistema");
}
