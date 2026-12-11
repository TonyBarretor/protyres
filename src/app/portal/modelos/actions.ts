"use server";
/**
 * Corrida M (sección 12, punto 6) — tabla modelo -> medida de equipo original (supervisor y administrador): guardar
 * (crear o corregir) y quitar. Cada cambio recalcula el puntaje y Match Venta de las empresas con ese modelo.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { getPortalStore } from "@/lib/portal/store";
import { formId, formText } from "@/lib/portal/ui/labels";
import { borrarModeloMedida, guardarModeloMedida } from "@/lib/portal/vehiculo/service";
import { priceSizesSource } from "@/lib/store/price-sizes";

function volver(kind: "aviso" | "error", msg: string, ancla = "tabla"): never {
  redirect(`/portal/modelos?${new URLSearchParams({ [kind]: msg })}#${ancla}`);
}

export async function guardarModeloMedidaAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const store = await getPortalStore();
  const alternativas = formText(formData, "alternativas", 300)
    .split(/[,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const r = await guardarModeloMedida(
    store,
    user,
    { marca: formText(formData, "marca", 60), modelo: formText(formData, "modelo", 60), medidaOe: formText(formData, "medidaOe", 40), alternativas, fuente: formText(formData, "fuente", 300) || null },
    { prices: priceSizesSource },
  );
  if (!r.ok) volver("error", r.error, "sin-medida");
  await store.flush();
  revalidatePath("/portal", "layout");
  volver("aviso", r.mensaje);
}

export async function borrarModeloMedidaAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const store = await getPortalStore();
  const r = await borrarModeloMedida(store, user, formId(formData, "id") ?? 0, { prices: priceSizesSource });
  if (!r.ok) volver("error", r.error);
  await store.flush();
  revalidatePath("/portal", "layout");
  volver("aviso", r.mensaje);
}
