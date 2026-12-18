"use server";
/**
 * Corrida U — server actions de "Reparto de cartera" (supervisor y administrador): capacidad por vendedor, confirmar una
 * propuesta, deshacer un reparto, "Asignar a…" / "Liberar" de la selección múltiple y liberar una empresa sugerida
 * (60 días sin actividad). Cada una vuelve a leer la sesión y la lógica (y sus permisos) está en
 * src/lib/portal/cartera/servicio.ts. Al terminar redirigen con ?aviso= o ?error= (funciona sin JavaScript).
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { loadPortalConfig } from "@/lib/portal/config";
import { getPortalStore } from "@/lib/portal/store";
import { setCapacidad } from "@/lib/portal/cartera/capacidad";
import { aplicarReparto, avisoTexto, canRepartir, deshacerReparto, liberarEmpresas } from "@/lib/portal/cartera/servicio";
import { formId, formText } from "@/lib/portal/ui/labels";
import { REPARTO_PATH, idsDeForm, safeRepartoBack } from "@/lib/portal/cartera/ui";

function done(path: string, kind: "aviso" | "error", msg: string, hash = ""): never {
  const url = new URL(path, "http://x");
  url.searchParams.delete("aviso");
  url.searchParams.delete("error");
  url.searchParams.set(kind, msg);
  redirect(`${url.pathname}${url.search}${hash}`);
}

const pl = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

async function ctx() {
  const user = await requireUser();
  if (!canRepartir(user)) done("/portal", "error", "Solo supervisor o administrador reparten cartera.");
  const store = await getPortalStore();
  return { user, store, cfg: loadPortalConfig().cartera, now: new Date() };
}

export async function guardarCapacidadAction(form: FormData): Promise<void> {
  const { user, store, now } = await ctx();
  const vendedorId = formId(form, "vendedorId");
  const n = Number(formText(form, "capacidad", 6));
  const vendedor = vendedorId ? await store.getUser(vendedorId) : null;
  if (!vendedor) done(REPARTO_PATH, "error", "Vendedor no encontrado.");
  const err = await setCapacidad(store, vendedor.id, n, user.id, now);
  if (err) done(REPARTO_PATH, "error", err, "#vendedores");
  await store.flush();
  revalidatePath(REPARTO_PATH);
  done(REPARTO_PATH, "aviso", `Capacidad de ${vendedor.nombre}: ${n} empresas.`, "#vendedores");
}

/** Confirmar la propuesta: solo las marcadas, al vendedor elegido (nada se asigna sin este paso). */
export async function confirmarRepartoAction(form: FormData): Promise<void> {
  const { user, store, cfg, now } = await ctx();
  const back = safeRepartoBack(formText(form, "volver", 800));
  const vendedorId = formId(form, "vendedorId");
  if (!vendedorId) done(back, "error", "Elige el vendedor.");
  let criterios: Record<string, unknown> | null = null;
  try {
    const raw = formText(form, "criterios", 800);
    criterios = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
  } catch {
    criterios = null;
  }
  const r = await aplicarReparto(store, { by: user, vendedorId, companyIds: idsDeForm(form, "c"), origen: "propuesta", criterios }, { now, cfg });
  if (!r.ok) done(back, "error", r.error, "#propuesta");
  await store.flush();
  revalidatePath("/portal", "layout");
  const vendedor = await store.getUser(vendedorId);
  const partes = [r.asignadas.length ? `Asigné ${pl(r.asignadas.length, "empresa", "empresas")} a ${vendedor?.nombre ?? "el vendedor"}` : "No asigné ninguna"];
  if (r.conDueno.length) partes.push(`${pl(r.conDueno.length, "ya tenía dueño", "ya tenían dueño")} y no se tocó: ${r.conDueno.map((c) => c.razonSocial).join(", ")}`);
  const aviso = avisoTexto(r.aviso, vendedor?.nombre ?? "");
  done(REPARTO_PATH, r.asignadas.length ? "aviso" : "error", `${partes.join(". ")}.${aviso ? ` ${aviso}` : ""}${r.reparto ? ` Puedes deshacerlo durante ${cfg.horasDeshacer} horas si no tienen actividad.` : ""}`, "#repartos");
}

export async function deshacerRepartoAction(form: FormData): Promise<void> {
  const { user, store, cfg, now } = await ctx();
  const id = formId(form, "repartoId");
  if (!id) done(REPARTO_PATH, "error", "Reparto no encontrado.", "#repartos");
  const r = await deshacerReparto(store, { repartoId: id, by: user }, { now, cfg });
  if (!r.ok) done(REPARTO_PATH, "error", r.error, "#repartos");
  await store.flush();
  revalidatePath("/portal", "layout");
  done(REPARTO_PATH, "aviso", `Reparto deshecho: ${pl(r.liberadas, "empresa vuelve", "empresas vuelven")} a quedar sin dueño.`, "#repartos");
}

/** "Asignar a…" de la selección múltiple (Prospectos y Match Venta): solo las sin dueño. */
export async function bloqueAsignarAction(form: FormData): Promise<void> {
  const { user, store, cfg, now } = await ctx();
  const back = safeRepartoBack(formText(form, "volver", 800), "/portal");
  const aqui = safeRepartoBack(formText(form, "aqui", 800), back);
  const vendedorId = formId(form, "vendedorId");
  if (!vendedorId) done(aqui, "error", "Elige a quién asignarlas.");
  const r = await aplicarReparto(store, { by: user, vendedorId, companyIds: idsDeForm(form, "c"), origen: "bloque" }, { now, cfg });
  if (!r.ok) done(aqui, "error", r.error);
  await store.flush();
  revalidatePath("/portal", "layout");
  const vendedor = await store.getUser(vendedorId);
  const partes = [r.asignadas.length ? `Asigné ${pl(r.asignadas.length, "empresa", "empresas")} a ${vendedor?.nombre ?? "el vendedor"}` : "No asigné ninguna"];
  if (r.conDueno.length) partes.push(`${pl(r.conDueno.length, "ya tenía dueño", "ya tenían dueño")}: reasígnala${r.conDueno.length === 1 ? "" : "s"} una por una desde su ficha`);
  const aviso = avisoTexto(r.aviso, vendedor?.nombre ?? "");
  done(back, r.asignadas.length ? "aviso" : "error", `${partes.join(". ")}.${aviso ? ` ${aviso}` : ""}`);
}

export async function bloqueLiberarAction(form: FormData): Promise<void> {
  const { user, store, cfg, now } = await ctx();
  const back = safeRepartoBack(formText(form, "volver", 800), "/portal");
  const r = await liberarEmpresas(store, { by: user, companyIds: idsDeForm(form, "c") }, { now, cfg });
  if (!r.ok) done(back, "error", r.error);
  await store.flush();
  revalidatePath("/portal", "layout");
  const partes = [r.liberadas.length ? `Liberé ${pl(r.liberadas.length, "empresa", "empresas")}` : "No liberé ninguna"];
  if (r.sinDueno) partes.push(`${pl(r.sinDueno, "ya estaba sin dueño", "ya estaban sin dueño")}`);
  done(back, r.liberadas.length ? "aviso" : "error", `${partes.join(". ")}.`);
}

/** "Liberar" de una empresa sugerida (60 días sin actividad) en Reparto de cartera o el Tablero. */
export async function liberarSugeridaAction(form: FormData): Promise<void> {
  const { user, store, cfg, now } = await ctx();
  const back = safeRepartoBack(formText(form, "volver", 800));
  const id = formId(form, "companyId");
  const r = await liberarEmpresas(store, { by: user, companyIds: id ? [id] : [] }, { now, cfg });
  if (!r.ok) done(back, "error", r.error, "#sin-contactar");
  await store.flush();
  revalidatePath("/portal", "layout");
  done(back, r.liberadas.length ? "aviso" : "error", r.liberadas.length ? `${r.liberadas[0].razonSocial} quedó sin dueño.` : "Esa empresa ya estaba sin dueño.", "#sin-contactar");
}
