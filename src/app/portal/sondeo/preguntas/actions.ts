"use server";
/**
 * Corrida P — editor de preguntas del sondeo (/portal/sondeo/preguntas): agregar, editar, subir/bajar, desactivar/activar
 * y marcar clave, para el sondeo principal, el de revendedores y el guion para la oficina. Solo supervisor y
 * administrador: cada acción lo vuelve a comprobar en el servidor (canEditPreguntas). Desactivar no borra respuestas.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { canEditPreguntas } from "@/lib/portal/centro/permisos";
import { ensureSondeoPreguntas } from "@/lib/portal/sondeo/estado";
import { getPortalStore } from "@/lib/portal/store";
import type { SondeoJuego, SondeoPregunta } from "@/lib/portal/store/types";
import { parsePreguntaForm } from "@/lib/portal/ui/centro";
import { formId, formText } from "@/lib/portal/ui/labels";

const PATH = "/portal/sondeo/preguntas";

function volver(juego: SondeoJuego, kind: "aviso" | "error", msg: string, ancla = ""): never {
  redirect(`${PATH}?${new URLSearchParams({ juego, [kind]: msg })}${ancla ? `#${ancla}` : ""}`);
}

async function ctx() {
  const user = await requireUser();
  if (!canEditPreguntas(user)) redirect(`/portal?${new URLSearchParams({ error: "Las preguntas del sondeo las edita el supervisor o el administrador." })}`);
  const store = await getPortalStore();
  await ensureSondeoPreguntas(store);
  return { user, store };
}

async function pregunta(formData: FormData): Promise<{ user: Awaited<ReturnType<typeof requireUser>>; store: Awaited<ReturnType<typeof getPortalStore>>; p: SondeoPregunta }> {
  const { user, store } = await ctx();
  const id = formId(formData, "preguntaId");
  const p = id ? await store.getSondeoPregunta(id) : null;
  if (!p) volver("principal", "error", "No encuentro esa pregunta.");
  return { user, store, p };
}

async function fin(juego: SondeoJuego, msg: string, ancla = ""): Promise<never> {
  const store = await getPortalStore();
  await store.flush();
  revalidatePath("/portal", "layout");
  volver(juego, "aviso", msg, ancla);
}

export async function crearPreguntaAction(formData: FormData): Promise<void> {
  const { user, store } = await ctx();
  const f = parsePreguntaForm(formData);
  if (!f.ok) volver((formText(formData, "juego", 20) as SondeoJuego) || "principal", "error", f.error, "nueva");
  const p = await store.addSondeoPregunta({ ...f.data, updatedBy: user.id });
  await fin(p.juego, "Pregunta agregada al final.", `q-${p.id}`);
}

export async function editarPreguntaAction(formData: FormData): Promise<void> {
  const { user, store, p } = await pregunta(formData);
  const f = parsePreguntaForm(formData);
  if (!f.ok) volver(p.juego, "error", f.error, `q-${p.id}`);
  if (f.data.tipo !== p.tipo) {
    const n = (await store.listSondeoRespuestasFor()).filter((r) => r.preguntaId === p.id).length;
    if (n) volver(p.juego, "error", `Esa pregunta ya tiene ${n === 1 ? "una respuesta" : `${n} respuestas`}: para cambiar el tipo, desactívala y agrega otra.`, `q-${p.id}`);
  }
  const { juego: _juego, ...patch } = f.data;
  await store.updateSondeoPregunta(p.id, { ...patch, updatedBy: user.id });
  await fin(p.juego, "Pregunta actualizada.", `q-${p.id}`);
}

export async function moverPreguntaAction(formData: FormData): Promise<void> {
  const { user, store, p } = await pregunta(formData);
  const dir = formText(formData, "dir", 6) === "arriba" ? -1 : 1;
  const ids = (await store.listSondeoPreguntas({ juego: p.juego, incluirInactivas: true })).map((q) => q.id);
  const i = ids.indexOf(p.id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) volver(p.juego, "aviso", dir < 0 ? "Ya es la primera." : "Ya es la última.", `q-${p.id}`);
  [ids[i], ids[j]] = [ids[j], ids[i]];
  await store.reorderSondeoPreguntas(p.juego, ids, user.id);
  await fin(p.juego, dir < 0 ? "Pregunta subida." : "Pregunta bajada.", `q-${p.id}`);
}

export async function activarPreguntaAction(formData: FormData): Promise<void> {
  const { user, store, p } = await pregunta(formData);
  const on = formText(formData, "on", 1) === "1";
  await store.updateSondeoPregunta(p.id, { activa: on, updatedBy: user.id });
  await fin(p.juego, on ? "Pregunta activada." : "Pregunta desactivada: ya no se pregunta, y sus respuestas se conservan.", `q-${p.id}`);
}

export async function clavePreguntaAction(formData: FormData): Promise<void> {
  const { user, store, p } = await pregunta(formData);
  const on = formText(formData, "on", 1) === "1";
  await store.updateSondeoPregunta(p.id, { esClave: on, updatedBy: user.id });
  await fin(p.juego, on ? "Marcada como clave." : "Ya no es clave.", `q-${p.id}`);
}
