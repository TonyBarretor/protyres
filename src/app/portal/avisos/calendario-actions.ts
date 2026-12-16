"use server";
/**
 * Corrida S, parte 3 — server actions de la tarjeta "Calendario" de Avisos. Cada una vuelve a leer la sesión
 * (requireUser) y solo toca lo del propio usuario: su preferencia (setPrefs) y su dirección privada (calendar_feeds).
 * Al guardar, se concilian las invitaciones por correo de sus llamadas y tareas con hora: pasar a la suscripción (o a
 * "ninguno", o a "solo visitas") cancela las que tenía, para no ver los eventos dos veces.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { PortalAuthConfigError } from "@/lib/portal/auth/tokens";
import { getPortalStore } from "@/lib/portal/store";
import { prefsDe, setPrefs } from "@/lib/portal/avisos/prefs";
import { borrarFeed, feedTokenDe, regenerarFeed } from "@/lib/portal/avisos/calendario/token";
import { syncTaskInvites } from "@/lib/portal/avisos/calendario/invitaciones";
import { leerFormCalendario } from "@/lib/portal/avisos/calendario/ui";

const volver = (estado: string): never => redirect(`/portal/avisos?calendario=${estado}#calendario`);

export async function guardarCalendario(form: FormData): Promise<void> {
  const user = await requireUser();
  const store = await getPortalStore();
  const patch = leerFormCalendario(form);
  if (!patch) volver("invalido");
  let estado = "guardado";
  try {
    const prefs = await setPrefs(store, user.id, patch!);
    if (prefs.calendario === "suscripcion" && !(await feedTokenDe(store, user.id))) {
      await regenerarFeed(store, user.id);
      estado = "creada";
    }
    await syncTaskInvites(store, user.id);
  } catch (err) {
    estado = err instanceof PortalAuthConfigError ? "sin_secreto" : "error";
    console.warn(`[portal] calendario: no pude guardar la preferencia de ${user.id}: ${(err as Error).message}`);
  }
  await store.flush();
  revalidatePath("/portal/avisos");
  volver(estado);
}

/** Crea o regenera la dirección privada: la anterior deja de servir. */
export async function regenerarDireccion(): Promise<void> {
  const user = await requireUser();
  const store = await getPortalStore();
  let estado = "regenerada";
  try {
    const prefs = await prefsDe(store, user.id);
    await regenerarFeed(store, user.id);
    if (prefs.calendario !== "suscripcion") await setPrefs(store, user.id, { calendario: "suscripcion" });
    await syncTaskInvites(store, user.id);
  } catch (err) {
    estado = err instanceof PortalAuthConfigError ? "sin_secreto" : "error";
    console.warn(`[portal] calendario: no pude regenerar la dirección de ${user.id}: ${(err as Error).message}`);
  }
  await store.flush();
  revalidatePath("/portal/avisos");
  volver(estado);
}

/** Quita la dirección (el calendario suscrito deja de actualizarse) y deja "ninguno". */
export async function quitarDireccion(): Promise<void> {
  const user = await requireUser();
  const store = await getPortalStore();
  await borrarFeed(store, user.id);
  const prefs = await prefsDe(store, user.id);
  if (prefs.calendario === "suscripcion") await setPrefs(store, user.id, { calendario: "no" });
  await store.flush();
  revalidatePath("/portal/avisos");
  volver("quitada");
}
