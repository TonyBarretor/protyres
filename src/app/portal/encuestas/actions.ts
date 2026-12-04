"use server";
/**
 * Corrida N — acciones de la pestaña Invitaciones de /portal/encuestas. Cada una vuelve a comprobar la sesión y el rol:
 *  - markInvitedAction: "Marcar como invitados" (fecha, canal, tipo y usuario; solo empresas del alcance; un recordatorio).
 *  - importContactsAction: importar contactos (.xlsx o .csv), "Revisar" sin guardar o "Importar"; supervisor y admin.
 *  - sendDirectAction: envío directo desde el portal (solo si invitaciones.envioDirecto y Resend con remitente verificado).
 */
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/portal/auth/session";
import { checkXlsxBytes } from "@/lib/portal/sales/xlsx";
import { getPortalStore } from "@/lib/portal/store";
import type { ValueInviteCanal, ValueInviteTipo } from "@/lib/portal/store/types";
import { loadValorConfig } from "@/lib/portal/survey/valor/config";
import { importContacts, readContactsFile, type ContactImportResult } from "@/lib/portal/survey/valor/contacts-import";
import { canImportContacts, canUseValueInvites, directSendEnabled, loadInviteData, markInvited, markInvitedMessage, MANUAL_CANALES, sendDirectInvites } from "@/lib/portal/survey/valor/invites";

export type ActionResult = { ok: true; mensaje: string } | { ok: false; error: string };

const MAX_IDS = 5000;
const MAX_CONTACTS_BYTES = 5_000_000;
const ids = (list: unknown): number[] => (Array.isArray(list) ? list.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, MAX_IDS) : []);

export async function markInvitedAction(companyIds: number[], canal: ValueInviteCanal, tipo: ValueInviteTipo): Promise<ActionResult> {
  const user = await requireUser();
  if (!canUseValueInvites(user)) return { ok: false, error: "Tu rol no envía la encuesta." };
  if (!MANUAL_CANALES.includes(canal) || (tipo !== "invitacion" && tipo !== "recordatorio")) return { ok: false, error: "Canal no válido." };
  const list = ids(companyIds);
  if (!list.length) return { ok: false, error: "Marca al menos un cliente." };
  const r = await markInvited(await getPortalStore(), user, { companyIds: list, canal, tipo });
  revalidatePath("/portal/encuestas");
  return { ok: true, mensaje: markInvitedMessage(r, tipo) };
}

export type ImportActionResult = { ok: true; result: ContactImportResult } | { ok: false; error: string };

export async function importContactsAction(formData: FormData): Promise<ImportActionResult> {
  const user = await requireUser();
  if (!canImportContacts(user)) return { ok: false, error: "Importar contactos es para el supervisor o el administrador." };
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Elija un archivo .xlsx o .csv." };
  if (!/\.(xlsx|csv)$/i.test(file.name)) return { ok: false, error: "Suba un archivo .xlsx o .csv." };
  if (file.size > MAX_CONTACTS_BYTES) return { ok: false, error: "El archivo pesa más de 5 MB." };
  const buf = Buffer.from(await file.arrayBuffer());
  if (/\.xlsx$/i.test(file.name)) {
    const bad = checkXlsxBytes(buf);
    if (bad) return { ok: false, error: bad };
  }
  const parsed = await readContactsFile(buf, file.name);
  if (parsed.error) return { ok: false, error: parsed.error };
  const dryRun = formData.get("modo") !== "importar";
  const store = await getPortalStore();
  const result = await importContacts(store, parsed.rows, { userId: user.id, dryRun });
  if (!dryRun) {
    await store.flush();
    revalidatePath("/portal/encuestas");
  }
  return { ok: true, result };
}

export async function sendDirectAction(companyIds: number[], tipo: ValueInviteTipo, subject: string, template: string): Promise<ActionResult> {
  const user = await requireUser();
  if (!canUseValueInvites(user)) return { ok: false, error: "Tu rol no envía la encuesta." };
  const cfg = loadValorConfig();
  if (!directSendEnabled(cfg)) return { ok: false, error: "El envío directo desde el portal está apagado." };
  if (!template.includes("{enlace}")) return { ok: false, error: "El texto tiene que llevar {enlace}." };
  const store = await getPortalStore();
  const wanted = new Set(ids(companyIds));
  const rows = (await loadInviteData(store, user, { cfg })).rows.filter((r) => wanted.has(r.companyId));
  const r = await sendDirectInvites(store, user, { rows, tipo, subject: subject.slice(0, 200), template: template.slice(0, 5000), cfg });
  revalidatePath("/portal/encuestas");
  const err = r.errores.length ? ` Errores: ${r.errores.slice(0, 3).join("; ")}${r.errores.length > 3 ? "…" : ""}` : "";
  return { ok: true, mensaje: `${r.enviados} correo${r.enviados === 1 ? "" : "s"} enviado${r.enviados === 1 ? "" : "s"}; ${r.sinCorreo} cliente${r.sinCorreo === 1 ? "" : "s"} sin correo.${err}` };
}
