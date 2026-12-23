"use server";
/**
 * Corrida T (parte C, 2e) — "Enseñar" en /portal/datos (solo el administrador): la frase que el bot no entendió y lo que
 * significa van al vocabulario aprendido (lo mismo que `aprende X = Y`) y esos mensajes quedan como enseñados. La lógica,
 * en src/lib/portal/bot/interprete/aprender.ts; aquí solo la sesión, el permiso y el formulario.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { ensenar } from "@/lib/portal/bot/interprete/aprender";
import { getPortalStore } from "@/lib/portal/store";

const back = (kind: "aviso" | "error", msg: string): never => redirect(`/portal/datos?${kind}=${encodeURIComponent(msg)}#no-entendidos`);

export async function ensenarNoEntendidoAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!(user.activo && user.rol === "admin")) back("error", "Solo el administrador enseña términos al bot.");
  const ids = String(formData.get("ids") ?? "")
    .split(",")
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n > 0)
    .slice(0, 500);
  const store = await getPortalStore();
  const r = await ensenar(store, { ids, termino: String(formData.get("termino") ?? ""), significado: String(formData.get("significado") ?? ""), by: user.id, at: new Date() });
  await store.flush();
  if (!r.ok) back("error", r.error);
  revalidatePath("/portal/datos");
  back("aviso", r.ok ? r.mensaje : "");
}
