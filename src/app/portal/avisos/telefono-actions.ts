"use server";
/**
 * Corrida S, parte 4 — server actions de la tarjeta "Recibir avisos en este teléfono". Cada una vuelve a leer la sesión
 * (requireUser): el usuario sale SIEMPRE de la sesión, nunca de lo que manda el navegador.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { getPortalStore } from "@/lib/portal/store";
import { notifyUser } from "@/lib/portal/avisos/notify";
import { setPrefs } from "@/lib/portal/avisos/prefs";
import { guardarSuscripcion, quitarDispositivo, type SubscriptionJson } from "@/lib/portal/avisos/push/subscriptions";
import { pushStatus } from "@/lib/portal/avisos/push/channel";

export interface TelefonoRespuesta {
  ok: boolean;
  text: string;
}

/** Pruebas por hora (cada una manda un push real al teléfono). */
const PRUEBAS_POR_HORA = 5;

export async function guardarSuscripcionAction(sub: SubscriptionJson, userAgent: string): Promise<TelefonoRespuesta> {
  const user = await requireUser();
  const store = await getPortalStore();
  const r = await guardarSuscripcion(store, user.id, sub, { userAgent: typeof userAgent === "string" ? userAgent : null });
  if (!r.ok) return { ok: false, text: `No pude activar los avisos: ${r.error}.` };
  await store.flush();
  revalidatePath("/portal/avisos");
  return { ok: true, text: "Listo: los avisos llegan a este teléfono." };
}

export async function quitarDispositivoAction(id: number): Promise<TelefonoRespuesta> {
  const user = await requireUser();
  const store = await getPortalStore();
  const ok = Number.isSafeInteger(id) && (await quitarDispositivo(store, user.id, { id }));
  await store.flush();
  revalidatePath("/portal/avisos");
  return ok ? { ok: true, text: "Quitado: ese teléfono ya no recibe avisos." } : { ok: false, text: "Ese dispositivo ya no estaba." };
}

export async function enviarPruebaAction(): Promise<TelefonoRespuesta> {
  const user = await requireUser();
  const store = await getPortalStore();
  const now = new Date();
  const status = pushStatus();
  if (!status.ready) return { ok: false, text: "Las notificaciones del teléfono aún no están configuradas en el portal." };
  if (!(await store.listPushSubscriptions({ userId: user.id })).length) return { ok: false, text: "Primero toca Activar avisos en este teléfono." };
  const recientes = await store.listReminderSends({ userId: user.id, tipo: "prueba", desde: new Date(now.getTime() - 3600_000) });
  if (recientes.length >= PRUEBAS_POR_HORA) return { ok: false, text: "Ya mandaste varias pruebas; espera un rato." };
  const r = await notifyUser(
    store,
    user,
    "prueba",
    { dedupeKey: `prueba:${user.id}:${now.getTime()}`, push: { title: "Aviso de prueba ✅", body: "Así te llegan los avisos de tu Agenda.", url: "/portal/avisos", tag: "prueba" } },
    { now, log: (m) => console.warn(`[avisos] ${m}`) },
  );
  await store.flush();
  revalidatePath("/portal/avisos");
  if (r.ok) return { ok: true, text: "Enviado. Si no lo ves en unos segundos, revisa que el teléfono no esté en No molestar." };
  const detalle = r.sends?.find((s) => s.error)?.error;
  return { ok: false, text: `No llegó a tu teléfono${detalle ? ` (${detalle})` : ""}. Quítalo de la lista y vuelve a tocar Activar avisos.` };
}

/** Qué avisos van al teléfono (prefs.push.*) y "también por correo". Formulario normal (sin JavaScript también). */
export async function guardarPrefsTelefonoAction(form: FormData): Promise<void> {
  const user = await requireUser();
  const store = await getPortalStore();
  const on = (k: string) => form.get(k) === "on";
  await setPrefs(store, user.id, {
    push: { tareaConHora: on("tareaConHora"), comoTeFue: on("comoTeFue"), vencidas: on("vencidas"), tuDia: on("tuDia"), encuesta: on("encuesta") },
    tambienPorCorreo: on("tambienPorCorreo"),
  });
  await store.flush();
  revalidatePath("/portal/avisos");
  redirect("/portal/avisos?telefono=guardado#telefono");
}
