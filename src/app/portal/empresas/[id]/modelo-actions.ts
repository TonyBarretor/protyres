"use server";
/**
 * Corrida M (sección 12) — desde la ficha, bloque "Flota por marca": guardar el modelo que la persona vio en SUNARP (o en
 * una inspección) para una placa y, con la casilla marcada, para todo su grupo; e importar la lista de flota del cliente
 * (Revisar sin guardar / Importar). Nada de aquí consulta SUNARP: la lógica está en lib/portal/vehiculo/.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { checkXlsxBytes } from "@/lib/portal/sales/xlsx";
import { getPortalStore } from "@/lib/portal/store";
import { MODELO_ORIGENES, type ModeloOrigen } from "@/lib/portal/store/types";
import { formId, formText } from "@/lib/portal/ui/labels";
import { importarListaFlota, readListaFile, type ListaImportResult } from "@/lib/portal/vehiculo/lista-flota";
import { guardarModeloPlaca } from "@/lib/portal/vehiculo/service";
import { priceSizesSource } from "@/lib/store/price-sizes";

function volver(companyId: number, kind: "aviso" | "error", msg: string): never {
  redirect(`/portal/empresas/${companyId}?${new URLSearchParams({ [kind]: msg })}#flota`);
}

export async function guardarModeloAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const store = await getPortalStore();
  const companyId = formId(formData, "companyId");
  const company = companyId ? await store.getCompany(companyId) : null;
  if (!company) redirect(`/portal?${new URLSearchParams({ error: "Empresa no encontrada." })}`);
  const origenRaw = formText(formData, "origen");
  const origen: ModeloOrigen = (MODELO_ORIGENES as readonly string[]).includes(origenRaw ?? "") ? (origenRaw as ModeloOrigen) : "sunarp_usuario";
  const r = await guardarModeloPlaca(
    store,
    user,
    company,
    { placa: formText(formData, "placa") ?? "", modelo: formText(formData, "modelo") ?? "", origen, aplicarGrupo: formData.get("aplicarGrupo") === "on", canal: "portal" },
    { prices: priceSizesSource },
  );
  if (!r.ok) volver(company.id, "error", r.error);
  await store.flush();
  revalidatePath("/portal", "layout");
  volver(company.id, "aviso", r.mensaje);
}

export type ListaActionResult = { ok: true; result: ListaImportResult } | { ok: false; error: string };

const MAX_BYTES = 5_000_000;

export async function importarListaAction(formData: FormData): Promise<ListaActionResult> {
  const user = await requireUser();
  const store = await getPortalStore();
  const companyId = formId(formData, "companyId");
  const company = companyId ? await store.getCompany(companyId) : null;
  if (!company) return { ok: false, error: "Empresa no encontrada." };
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Elige un archivo .xlsx o .csv." };
  if (!/\.(xlsx|csv)$/i.test(file.name)) return { ok: false, error: "Sube un archivo .xlsx o .csv." };
  if (file.size > MAX_BYTES) return { ok: false, error: "El archivo pesa más de 5 MB." };
  const buf = Buffer.from(await file.arrayBuffer());
  if (/\.xlsx$/i.test(file.name)) {
    const bad = checkXlsxBytes(buf);
    if (bad) return { ok: false, error: bad };
  }
  const parsed = await readListaFile(buf, file.name);
  if (parsed.error) return { ok: false, error: parsed.error };
  const dryRun = formData.get("modo") !== "importar";
  const r = await importarListaFlota(store, user, company, parsed.rows, { dryRun, prices: priceSizesSource });
  if (r.ok && !dryRun) {
    await store.flush();
    revalidatePath("/portal", "layout");
  }
  return r;
}
