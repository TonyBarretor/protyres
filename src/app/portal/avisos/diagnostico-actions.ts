"use server";
/**
 * Corrida U — "Mi correo" (cada usuario el suyo: el de la sesión, nunca lo que mande el formulario).
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { guardarMiCorreo } from "@/lib/portal/avisos/mi-correo";
import { getPortalStore } from "@/lib/portal/store";

export async function guardarMiCorreoAction(form: FormData): Promise<void> {
  const user = await requireUser();
  const store = await getPortalStore();
  const raw = form.get("email");
  const r = await guardarMiCorreo(store, user, typeof raw === "string" ? raw : "");
  if (r.ok) {
    await store.flush();
    revalidatePath("/portal/avisos");
  }
  redirect(`/portal/avisos?${r.ok ? "correo_ok" : "correo_error"}=${encodeURIComponent(r.text)}#mi-correo`);
}
