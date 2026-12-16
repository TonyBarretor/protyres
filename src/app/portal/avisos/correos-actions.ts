"use server";
/**
 * Corrida S — tarjeta "Correos" de Avisos: cada usuario guarda sus preferencias de correo; el administrador, además, los
 * valores generales (interruptor general, hora del cierre, topes, días para resaltar un atraso, semanal y las
 * preferencias por defecto). Validan setPrefs / setAvisosGenerales (esquema de avisos/config.ts).
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { generalesDesdeForm, prefsCorreoDesdeForm } from "@/lib/portal/avisos/correos/form";
import { setAvisosGenerales, setPrefs } from "@/lib/portal/avisos/prefs";
import { getPortalStore } from "@/lib/portal/store";

const back = (kind: "correos_ok" | "correos_error", msg: string): never => redirect(`/portal/avisos?${kind}=${encodeURIComponent(msg)}#correos`);

export async function guardarPrefsCorreoAction(form: FormData): Promise<void> {
  const user = await requireUser();
  const store = await getPortalStore();
  let error: string | null = null;
  try {
    await setPrefs(store, user.id, prefsCorreoDesdeForm(form));
    await store.flush();
  } catch (err) {
    error = (err as Error).message;
  }
  if (error) back("correos_error", error);
  revalidatePath("/portal/avisos");
  back("correos_ok", "Listo: guardé tus preferencias de correo.");
}

export async function guardarGeneralesAction(form: FormData): Promise<void> {
  const user = await requireUser();
  if (!(user.activo && user.rol === "admin")) back("correos_error", "Solo el administrador cambia los valores generales.");
  const store = await getPortalStore();
  let error: string | null = null;
  try {
    await setAvisosGenerales(store, generalesDesdeForm(form), user.id);
    await store.flush();
  } catch (err) {
    error = (err as Error).message;
  }
  if (error) back("correos_error", error);
  revalidatePath("/portal/avisos");
  back("correos_ok", "Listo: guardé los valores generales de los avisos.");
}
