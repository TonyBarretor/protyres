"use server";
/** Corrida U — guarda el interruptor del aviso semanal de empresas sin contactar (prefs.sinContactar de cada usuario). */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { setPrefs } from "@/lib/portal/avisos/prefs";
import { getPortalStore } from "@/lib/portal/store";

export async function guardarSinContactarAction(form: FormData): Promise<void> {
  const user = await requireUser();
  const store = await getPortalStore();
  const on = form.get("sinContactar") === "1";
  await setPrefs(store, user.id, { sinContactar: on });
  await store.flush();
  revalidatePath("/portal/avisos");
  redirect(`/portal/avisos?sincontactar_ok=${encodeURIComponent(on ? "Listo: te aviso una vez por semana." : "Listo: ya no te aviso de las empresas sin contactar.")}#sin-contactar`);
}
