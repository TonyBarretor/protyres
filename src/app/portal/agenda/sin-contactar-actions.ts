"use server";
/**
 * Corrida U, sección 6 — "Agendar varias" del grupo "Sin contactar" de la Agenda: una llamada sin hora por empresa,
 * desde mañana y sin pasar el tope diario (src/lib/portal/cartera/agendar-varias.ts). Vuelve a la Agenda con el aviso.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { getPortalStore } from "@/lib/portal/store";
import { agendarVarias } from "@/lib/portal/cartera/agendar-varias";
import { dayLabel } from "@/lib/portal/ui/match";

const AGENDA = "/portal/agenda";
const go = (kind: "aviso" | "error", msg: string): never => redirect(`${AGENDA}?${kind}=${encodeURIComponent(msg)}`);

export async function agendarVariasAction(): Promise<void> {
  const user = await requireUser();
  if (user.rol === "tecnico") go("error", "Tu rol no puede agendar contactos de venta.");
  const store = await getPortalStore();
  const r = await agendarVarias(store, { user, now: new Date() });
  await store.flush();
  revalidatePath("/portal", "layout");
  if (!r.creadas) go("error", r.fallas.length ? `No pude agendar: ${r.fallas.join("; ")}.` : "No tienes empresas sin contactar.");
  const dias = r.porDia.map((d) => `${d.n} el ${dayLabel(d.fecha)}`).join(", ");
  go(r.fallas.length ? "error" : "aviso", `Agendé ${r.creadas} ${r.creadas === 1 ? "llamada" : "llamadas"}: ${dias}.${r.fallas.length ? ` No pude: ${r.fallas.join("; ")}.` : ""}`);
}
