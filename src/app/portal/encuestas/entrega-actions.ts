"use server";
/**
 * Corrida M — acciones de la pestaña "Después de cada entrega": guardar la firma de las encuestas (solo el administrador,
 * sin desplegar) y marcar como vistas las respuestas nuevas del usuario.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { getPortalStore } from "@/lib/portal/store";
import { parseFirma, saveSurveyFirma } from "@/lib/portal/survey/encuestas-config";
import { markSurveyResponsesSeen, refOf, unseenSurveyResponses } from "@/lib/portal/survey/seen";

const BACK = "/portal/encuestas?tab=entrega";
const go = (kind: "aviso" | "error", msg: string, anchor = ""): never => redirect(`${BACK}&${kind}=${encodeURIComponent(msg)}${anchor}`);

export async function saveFirmaAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!(user.activo && user.rol === "admin")) go("error", "Solo el administrador cambia la firma de las encuestas.", "#firma");
  const p = parseFirma({ nombre: formData.get("nombre"), area: formData.get("area"), remitente: formData.get("remitente") });
  if (!p.ok) go("error", p.error, "#firma");
  const store = await getPortalStore();
  await saveSurveyFirma(store, (p as Extract<typeof p, { ok: true }>).firma, user.id);
  await store.flush();
  revalidatePath("/portal/encuestas");
  go("aviso", "Firma guardada. Las próximas encuestas salen con ella.", "#firma");
}

export async function markAllSeenAction(): Promise<void> {
  const user = await requireUser();
  const store = await getPortalStore();
  const { items } = await unseenSurveyResponses(store, user);
  await markSurveyResponsesSeen(store, user, items.map(refOf));
  await store.flush();
  revalidatePath("/portal", "layout");
  go("aviso", "Respuestas marcadas como vistas.");
}
