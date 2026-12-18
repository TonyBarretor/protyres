"use server";
/**
 * Corrida U (4) — confirmar o cambiar el sector del cliente desde la ficha (sector=sin_clasificar lo vuelve a "sugerido").
 * El permiso lo verifica el servicio (sector/service.ts confirmarSector). Vuelve a la ficha con ?aviso= / ?error= y el
 * ancla #sector (funciona sin JavaScript).
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { confirmarSector } from "@/lib/portal/sector/service";
import { esSectorFiltro, SIN_CLASIFICAR, sectorLabel } from "@/lib/portal/sector/sector";
import { getPortalStore } from "@/lib/portal/store";
import { formId, formText } from "@/lib/portal/ui/labels";

function volver(companyId: number, kind: "aviso" | "error", msg: string): never {
  redirect(`/portal/empresas/${companyId}?${new URLSearchParams({ [kind]: msg })}#sector`);
}

export async function sectorAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const store = await getPortalStore();
  const companyId = formId(formData, "companyId");
  if (!companyId || !(await store.getCompany(companyId))) redirect(`/portal?${new URLSearchParams({ error: "Empresa no encontrada." })}`);
  const raw = formText(formData, "sector", 40);
  if (!esSectorFiltro(raw)) volver(companyId, "error", "Elige un sector de la lista.");
  const r = await confirmarSector(store, user, companyId, raw === SIN_CLASIFICAR ? null : raw);
  if (!r.ok) volver(companyId, "error", r.error);
  await store.flush();
  revalidatePath("/portal", "layout");
  volver(companyId, "aviso", raw === SIN_CLASIFICAR ? "Sector sin confirmar (se muestra el sugerido)." : `Sector guardado: ${sectorLabel(raw)}.`);
}
