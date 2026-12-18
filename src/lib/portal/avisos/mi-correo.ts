/**
 * Corrida U — "Mi correo" en Avisos: cada usuario edita el suyo (el de la sesión; nunca el de otro). Es el respaldo de
 * los avisos del teléfono y el destino de "Tu día", el cierre y las invitaciones de calendario. Vacío lo quita.
 */
import { normEmail } from "../store/shared";
import type { PortalStore, PortalUser } from "../store/types";

export type MiCorreoResultado = { ok: true; email: string | null; text: string } | { ok: false; text: string };

export async function guardarMiCorreo(store: PortalStore, user: Pick<PortalUser, "id">, raw: string): Promise<MiCorreoResultado> {
  const texto = (raw ?? "").trim();
  if (texto.length > 200) return { ok: false, text: "Ese correo es demasiado largo." };
  const email = texto ? normEmail(texto) : null;
  if (texto && !email) return { ok: false, text: "Ese correo no tiene un formato válido (ejemplo: nombre@empresa.pe)." };
  const actual = await store.getUser(user.id);
  if (!actual || !actual.whatsapp) return { ok: false, text: "No pude guardar el correo de este usuario; pídeselo al administrador." };
  // upsertUser se identifica por el WhatsApp y solo cambia lo que se le pasa (mismo nombre y rol; el correo nuevo)
  await store.upsertUser({ nombre: actual.nombre, whatsapp: actual.whatsapp, rol: actual.rol, email });
  return { ok: true, email, text: email ? `Listo: tus avisos de respaldo llegan a ${email}.` : "Quitaste tu correo: si un aviso no llega al teléfono, no hay respaldo." };
}
