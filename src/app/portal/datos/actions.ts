"use server";
/**
 * Corrida O — subir archivos desde "Datos del sistema" (supervisor y administrador) en dos pasos: `previewDataUpload` lee
 * el archivo y devuelve lo que se guardaría sin guardar nada; `confirmDataUpload` recibe el MISMO archivo otra vez (el
 * formulario lo conserva en el navegador) con el sha256 de la vista previa, lo vuelve a leer y guarda. La lógica está en
 * src/lib/portal/datos/uploads.ts; aquí solo la sesión, el permiso y el archivo.
 */
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/portal/auth/session";
import { checkUploadFile, commitUpload, previewUpload, UPLOAD_KINDS, type UploadCommitResult, type UploadKind, type UploadPreviewResult } from "@/lib/portal/datos/uploads";
import { getPortalStore } from "@/lib/portal/store";
import { canSeeData } from "@/lib/portal/ui/permissions";
import { getStore } from "@/lib/store";

type Read = { ok: true; kind: UploadKind; name: string; bytes: Buffer } | { ok: false; error: string };

async function readForm(formData: FormData): Promise<Read> {
  const kind = String(formData.get("kind") ?? "") as UploadKind;
  if (!UPLOAD_KINDS.includes(kind)) return { ok: false, error: "No sé qué archivo es." };
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Elige un archivo." };
  const bad = checkUploadFile(kind, file);
  if (bad) return { ok: false, error: bad };
  return { ok: true, kind, name: file.name, bytes: Buffer.from(await file.arrayBuffer()) };
}

const NO_ROLE = "Subir datos es para el supervisor y el administrador.";

export async function previewDataUpload(formData: FormData): Promise<UploadPreviewResult> {
  const user = await requireUser();
  if (!canSeeData(user)) return { ok: false, error: NO_ROLE };
  const f = await readForm(formData);
  if (!f.ok) return f;
  try {
    return await previewUpload(f.kind, { prices: await getStore(), portal: await getPortalStore(), user }, { name: f.name, bytes: f.bytes });
  } catch (err) {
    console.error("[datos] vista previa:", err);
    return { ok: false, error: "No pude leer el archivo. Revisa que sea el correcto e inténtalo de nuevo." };
  }
}

export async function confirmDataUpload(formData: FormData): Promise<UploadCommitResult> {
  const user = await requireUser();
  if (!canSeeData(user)) return { ok: false, error: NO_ROLE };
  const f = await readForm(formData);
  if (!f.ok) return f;
  const hash = formData.get("hash");
  if (typeof hash !== "string" || !hash) return { ok: false, error: "Primero pide la vista previa." };
  const portal = await getPortalStore();
  try {
    // stock parcial: «Reemplazar todo» (todo) o «Solo actualizar los que trae» (solo); sin elegir, uploads.ts no guarda
    const modo = formData.get("modo");
    const opts: { modo?: "todo" | "solo" } = modo === "todo" || modo === "solo" ? { modo } : {};
    const r = await commitUpload(f.kind, { prices: await getStore(), portal, user, log: (m) => console.log(m) }, { name: f.name, bytes: f.bytes }, hash, opts);
    await portal.flush();
    if (r.ok) revalidatePath("/portal", "layout");
    return r;
  } catch (err) {
    console.error("[datos] confirmar:", err);
    return { ok: false, error: "No pude guardar el archivo. Inténtalo de nuevo; si sigue fallando, avisa al administrador." };
  }
}
