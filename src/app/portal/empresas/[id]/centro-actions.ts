"use server";
/**
 * Corrida P — acciones de la ficha para el paso 1 (lugares, centro de compra, personas con su papel, decisor) y el tipo
 * de cliente. Cada una vuelve a leer la sesión y deja el permiso a los servicios de src/lib/portal/centro/service.ts
 * (canEditCentro / canEditTipoCliente: un vendedor no toca empresas de otro). Vuelven a la ficha con ?aviso= / ?error= y
 * el ancla del bloque (funciona sin JavaScript).
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { agregarLugar, editarLugar, fusionarLugares, fusionarPersonas, guardarPersona, lugarDesdeSunat, marcarCentroPrincipal, marcarDecisor, registrarVisitaLugar, confirmarTipoCliente } from "@/lib/portal/centro/service";
import { parseTipoCliente } from "@/lib/portal/centro/tipo-cliente";
import { getPortalStore } from "@/lib/portal/store";
import { formId, formText } from "@/lib/portal/ui/labels";
import { parseLugarForm, parsePersonaForm } from "@/lib/portal/ui/centro";

function volver(companyId: number, kind: "aviso" | "error", msg: string, ancla: string): never {
  redirect(`/portal/empresas/${companyId}?${new URLSearchParams({ [kind]: msg })}#${ancla}`);
}

async function ctx(formData: FormData) {
  const user = await requireUser();
  const store = await getPortalStore();
  const companyId = formId(formData, "companyId");
  if (!companyId || !(await store.getCompany(companyId))) redirect(`/portal?${new URLSearchParams({ error: "Empresa no encontrada." })}`);
  return { user, store, companyId };
}

async function fin(store: Awaited<ReturnType<typeof getPortalStore>>, companyId: number, r: { ok: true } | { ok: false; error: string }, aviso: string, ancla: string): Promise<never> {
  if (!r.ok) volver(companyId, "error", r.error, ancla);
  await store.flush();
  revalidatePath("/portal", "layout");
  volver(companyId, "aviso", aviso, ancla);
}

/** Lugar escrito a mano (o con "Estoy aquí": trae lat/lng). */
export async function agregarLugarAction(formData: FormData): Promise<void> {
  const { user, store, companyId } = await ctx(formData);
  const f = parseLugarForm(formData);
  if (!f.ok) volver(companyId, "error", f.error, "lugares");
  const principal = formText(formData, "principal", 3) === "1";
  const r = await agregarLugar(store, user, { companyId, ...f.data, origen: f.data.lat !== null ? "ubicacion" : "escrito", principal, esCentro: f.data.esCentro || principal });
  const aviso = r.ok && r.fusionado ? "Ese lugar ya estaba: lo completé con lo que escribiste." : r.ok && r.value.esCentro ? "Lugar guardado como centro de compra." : "Lugar guardado.";
  await fin(store, companyId, r, aviso, r.ok ? `lugar-${r.value.id}` : "lugares");
}

/** Lugar desde SUNAT: el domicilio fiscal (sunat=fiscal) o un local anexo (sunat=<id>). */
export async function lugarSunatAction(formData: FormData): Promise<void> {
  const { user, store, companyId } = await ctx(formData);
  const v = formText(formData, "sunat", 20);
  const localId = Number.parseInt(v, 10);
  const from = v === "fiscal" ? ({ fiscal: true } as const) : Number.isSafeInteger(localId) && localId > 0 ? { localId } : null;
  if (!from) volver(companyId, "error", "Elige el domicilio fiscal o un local anexo.", "lugares");
  const esCentro = formText(formData, "esCentro", 3) === "1";
  const r = await lugarDesdeSunat(store, user, companyId, from, esCentro ? { esCentro: true } : {});
  await fin(store, companyId, r, "Lugar agregado desde SUNAT.", "lugares");
}

export async function editarLugarAction(formData: FormData): Promise<void> {
  const { user, store, companyId } = await ctx(formData);
  const placeId = formId(formData, "placeId");
  const before = placeId ? await store.getPlace(placeId) : null;
  if (!placeId || !before || before.companyId !== companyId) volver(companyId, "error", "No encuentro ese lugar.", "lugares");
  const f = parseLugarForm(formData);
  if (!f.ok) volver(companyId, "error", f.error, "lugares");
  // sin "Estoy aquí" en la edición se conservan las coordenadas que ya tenía
  const { lat, lng, esCentro, ...rest } = f.data;
  const patch = { ...rest, esCentro: esCentro || before.centroPrincipal, ...(lat !== null ? { lat, lng } : {}) };
  const r = await editarLugar(store, user, placeId, patch);
  await fin(store, companyId, r, "Lugar actualizado.", `lugar-${placeId}`);
}

/** Marca / quita "centro de compra" (sin tocar lo demás del lugar). */
export async function centroLugarAction(formData: FormData): Promise<void> {
  const { user, store, companyId } = await ctx(formData);
  const placeId = formId(formData, "placeId");
  const before = placeId ? await store.getPlace(placeId) : null;
  if (!placeId || !before || before.companyId !== companyId) volver(companyId, "error", "No encuentro ese lugar.", "lugares");
  const on = formText(formData, "on", 1) === "1";
  const r = await editarLugar(store, user, placeId, { esCentro: on });
  await fin(store, companyId, r, on ? "Marcado como centro de compra." : "Ya no es centro de compra.", `lugar-${placeId}`);
}

export async function centroPrincipalAction(formData: FormData): Promise<void> {
  const { user, store, companyId } = await ctx(formData);
  const placeId = formId(formData, "placeId");
  const before = placeId ? await store.getPlace(placeId) : null;
  if (!placeId || !before || before.companyId !== companyId) volver(companyId, "error", "No encuentro ese lugar.", "lugares");
  const r = await marcarCentroPrincipal(store, user, placeId);
  await fin(store, companyId, r, "Centro de compra principal: «Cómo llegar» y la ficha usan este lugar.", `lugar-${placeId}`);
}

export async function visitaLugarAction(formData: FormData): Promise<void> {
  const { user, store, companyId } = await ctx(formData);
  const placeId = formId(formData, "placeId");
  const before = placeId ? await store.getPlace(placeId) : null;
  if (!placeId || !before || before.companyId !== companyId) volver(companyId, "error", "No encuentro ese lugar.", "lugares");
  const r = await registrarVisitaLugar(store, user, placeId);
  await fin(store, companyId, r, "Visita registrada en este lugar.", `lugar-${placeId}`);
}

/** Persona nueva o editada (contactId): datos, lugar, papeles y decisor principal. */
export async function guardarPersonaAction(formData: FormData): Promise<void> {
  const { user, store, companyId } = await ctx(formData);
  const f = parsePersonaForm(formData);
  if (!f.ok) volver(companyId, "error", f.error, "personas");
  const contactId = formId(formData, "contactId");
  const before = contactId ? await store.getContact(contactId) : null;
  // respuesta a "¿Es la misma persona?": el id de la persona, o "no" (crear otra)
  const misma = formText(formData, "mismaPersona", 12);
  const mismaPersona = misma === "no" ? false : formId(formData, "mismaPersona") || undefined;
  const r = await guardarPersona(store, user, { companyId, contactId, ...f.data, mismaPersona });
  if (!r.ok && r.duda) redirect(`/portal/empresas/${companyId}?${new URLSearchParams({ duda: String(r.duda.id), dp: JSON.stringify(f.data) })}#personas`);
  // desmarcar "Es el decisor principal" al editar: la empresa queda sin decisor principal (el papel "Decide" se respeta)
  if (r.ok && before?.decisorPrincipal && before.companyId === companyId && !f.data.decisorPrincipal) await store.setDecisorPrincipal(companyId, null);
  const aviso = contactId ? "Persona actualizada." : r.ok && r.fusionado ? `${r.value.nombre} ya estaba: la actualicé (papeles sumados, cargo nuevo).` : "Persona guardada.";
  await fin(store, companyId, r, aviso, r.ok ? `persona-${r.value.id}` : "personas");
}

export async function decisorAction(formData: FormData): Promise<void> {
  const { user, store, companyId } = await ctx(formData);
  const contactId = formId(formData, "contactId");
  const c = contactId ? await store.getContact(contactId) : null;
  if (!contactId || !c || c.companyId !== companyId) volver(companyId, "error", "No encuentro esa persona.", "personas");
  const r = await marcarDecisor(store, user, companyId, contactId);
  await fin(store, companyId, r, `${c.nombre} es el decisor principal.`, `persona-${contactId}`);
}

/** Confirma o cambia el tipo de cliente (tipo=sin_confirmar lo vuelve a "sugerido"). */
export async function tipoClienteAction(formData: FormData): Promise<void> {
  const { user, store, companyId } = await ctx(formData);
  const raw = formText(formData, "tipo", 30);
  const tipo = raw === "sin_confirmar" ? null : parseTipoCliente(raw);
  if (raw !== "sin_confirmar" && !tipo) volver(companyId, "error", "Elige un tipo de cliente.", "tipo-cliente");
  const r = await confirmarTipoCliente(store, user, companyId, tipo);
  await fin(store, companyId, r, tipo ? "Tipo de cliente guardado." : "Tipo de cliente sin confirmar (se muestra el sugerido).", "tipo-cliente");
}

/** "Fusionar": une dos personas repetidas (no se pierde nada: lo de la que se borra queda unido y en la actividad). */
export async function fusionarPersonasAction(formData: FormData): Promise<void> {
  const { user, store, companyId } = await ctx(formData);
  const keepId = formId(formData, "keepId");
  const dropId = formId(formData, "dropId");
  if (!keepId || !dropId) volver(companyId, "error", "Elige con quién unir a esta persona.", "personas");
  const r = await fusionarPersonas(store, user, companyId, keepId, dropId);
  await fin(store, companyId, r, r.ok ? `Personas unidas en ${r.value.nombre}.` : "", r.ok ? `persona-${r.value.id}` : "personas");
}

/** "Fusionar": une dos lugares repetidos (queda el centro de compra; las personas pasan al que queda). */
export async function fusionarLugaresAction(formData: FormData): Promise<void> {
  const { user, store, companyId } = await ctx(formData);
  const keepId = formId(formData, "keepId");
  const dropId = formId(formData, "dropId");
  if (!keepId || !dropId) volver(companyId, "error", "Elige con qué lugar unir este.", "lugares");
  const r = await fusionarLugares(store, user, companyId, keepId, dropId);
  await fin(store, companyId, r, "Lugares unidos.", r.ok ? `lugar-${r.value.id}` : "lugares");
}
