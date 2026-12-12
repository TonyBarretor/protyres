"use server";
/**
 * Corrida M — server actions de la Agenda y de la hoja "Agendar" (Match Venta, ficha, Pipeline, Prospectos y Agenda).
 * Cada una vuelve a leer la sesión (requireUser) y valida lo que manda el navegador (agenda/ui.ts); los permisos los
 * comprueba el núcleo (agenda/: dueño, asignación atómica, otro vendedor). Las llama el cliente y devuelven
 * { ok, text } para mostrarlo en la misma pantalla; al terminar revalidan todo el portal (la Agenda, la ficha, Pipeline y
 * Match ven el cambio al momento; la pantalla abierta se refresca sola con la respuesta de la action, sin
 * router.refresh). La tarea libre es un formulario normal (funciona sin JavaScript).
 *
 * Tareas derivadas (sin fila: cita de antes, próxima acción antigua, cotización pendiente…): el navegador solo manda su
 * clave; el servidor vuelve a armar la Agenda del vendedor y toma la tarea de ahí (nunca confía en datos del cliente).
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { getPortalStore } from "@/lib/portal/store";
import type { PortalStore, PortalUser } from "@/lib/portal/store/types";
import { agendaConfig } from "@/lib/portal/agenda/settings";
import { scheduleNextAction } from "@/lib/portal/agenda/schedule";
import { completeNextAction, soltarEmpresa, type DerivedRef } from "@/lib/portal/agenda/complete";
import { noFui, posponer, reprogramarVisita, type CalendarHook } from "@/lib/portal/agenda/reschedule";
import { loadAgenda } from "@/lib/portal/agenda/load";
import { derivedRefOf, type AgendaTask } from "@/lib/portal/agenda/select";
import { isTipo } from "@/lib/portal/agenda/config";
import { actionIdOfKey, parseAgendar, parseCompletar, parseCuando, parseNoFui, parsePosponer, resolverCuando, type AgendaRespuesta } from "@/lib/portal/agenda/ui";
import { cargarSondeo } from "@/lib/portal/sondeo/service";
import { calendarHookFor } from "@/lib/portal/bot/commands/cita";
import type { PortalContext } from "@/lib/portal/bot/registry";
import { formText, type FormLike } from "@/lib/portal/ui/labels";
import { canUseMatch } from "@/lib/portal/ui/match";

const plain = (s: string) => s.replace(/\*/g, "");
const fail = (text: string): AgendaRespuesta => ({ ok: false, text });

async function after(store: PortalStore) {
  await store.flush();
  revalidatePath("/portal", "layout");
}

/** La tarea por su clave: una fila (na:<id>) o una derivada que el servidor vuelve a armar desde la Agenda del vendedor. */
async function taskRef(store: PortalStore, user: PortalUser, key: string, now: Date): Promise<{ actionId: number } | { derived: DerivedRef } | null> {
  const id = actionIdOfKey(key);
  if (id) return { actionId: id };
  const data = await loadAgenda(store, user, { now, sugerencias: key.startsWith("sondeo:") });
  const all: AgendaTask[] = [...data.atrasadas, ...data.hoy.grupos.flatMap((g) => g.tareas), ...data.hoy.paraAvanzar, ...data.semana.flatMap((d) => d.tareas)];
  const t = all.find((x) => x.key === key);
  const derived = t ? derivedRefOf(t) : null;
  return derived ? { derived } : null;
}

/**
 * La invitación de calendario al reprogramar o decir "No fui" (la de siempre: cita.ts). Solo si está encendida y el
 * correo está configurado; si no, no hace nada (sendCitaInvite responde "apagado").
 */
function calendar(store: PortalStore, user: PortalUser, now: Date): CalendarHook {
  const ctx = { store, user, env: process.env as Record<string, string | undefined>, now, log: (m: string) => console.log(`[portal] ${m}`) } as unknown as PortalContext;
  return calendarHookFor(ctx);
}

/** Hoja "Agendar": tipo + cuándo (hora, nota, lugar y técnico opcionales). Visita desde Match: ligada al producto. */
export async function agendarAction(raw: unknown): Promise<AgendaRespuesta> {
  const user = await requireUser();
  const p = parseAgendar(raw);
  if (!p) return fail("No pude leer lo que elegiste. Vuelve a intentarlo.");
  if (p.productCode && !canUseMatch(user)) return fail("Tu rol no usa Match Venta.");
  const cfg = agendaConfig();
  const now = new Date();
  const when = resolverCuando(p, now, cfg.horaSinHora);
  if ("error" in when) return fail(when.error);
  const store = await getPortalStore();
  const r = await scheduleNextAction(store, {
    companyId: p.companyId,
    tipo: p.tipo,
    user,
    dueAt: when.dueAt,
    conHora: when.conHora,
    nota: p.nota ?? null,
    origen: p.origen,
    productCode: p.tipo === "visita" ? (p.productCode ?? null) : null,
    origenRef: p.tipo !== "visita" ? (p.productCode ?? null) : null,
    lugar: p.lugar ?? null,
    conTecnico: p.conTecnico ?? false,
    now,
    canal: "portal",
    cfg,
  });
  await after(store);
  return { ok: r.ok, text: plain(r.text) };
}

/** "¿Cómo te fue?" (o marcar hecha una tarea): resultado, motivo y el siguiente paso en el mismo toque. */
export async function completarAction(raw: unknown): Promise<AgendaRespuesta> {
  const user = await requireUser();
  const p = parseCompletar(raw);
  if (!p) return fail("No pude leer el resultado. Vuelve a intentarlo.");
  const cfg = agendaConfig();
  const now = new Date();
  let siguiente: { tipo: Parameters<typeof scheduleNextAction>[1]["tipo"]; dueAt: Date; conHora: boolean } | null = null;
  if (p.siguiente) {
    if (!isTipo(cfg, p.siguiente.tipo)) return fail("Ese tipo de siguiente paso no existe.");
    const when = resolverCuando(p.siguiente, now, cfg.horaSinHora);
    if ("error" in when) return fail(when.error);
    siguiente = { tipo: p.siguiente.tipo, ...when };
  }
  const store = await getPortalStore();
  const ref = await taskRef(store, user, p.key, now);
  if (!ref) return fail("Esa tarea ya no está en tu Agenda.");
  const r = await completeNextAction(store, { ...ref, user, resultado: p.resultado ?? null, motivo: p.motivo ?? null, sinInteres: p.sinInteres ?? false, nota: p.nota ?? null, siguiente, now, canal: "portal", cfg });
  if (!r.ok) {
    await after(store);
    return fail(plain(r.text));
  }
  let sondeo: AgendaRespuesta["sondeo"] = null;
  if (r.efectivo && r.action.companyId !== null) {
    const view = await cargarSondeo(store, user, r.action.companyId).catch(() => null);
    const faltan = view?.estado.faltanClave.map((q) => q.texto) ?? [];
    if (faltan.length) sondeo = { href: `/portal/empresas/${r.action.companyId}#sondeo`, faltan: faltan.slice(0, 3) };
  }
  await after(store);
  return { ok: true, text: plain(r.text), sondeo, soltar: r.sugerencia && r.action.companyId !== null ? { companyId: r.action.companyId, texto: r.sugerencia.texto } : null };
}

/** Posponer (mañana, próxima semana o una fecha): la misma tarea con otra fecha; una visita con cita se reprograma. */
export async function posponerAction(raw: unknown): Promise<AgendaRespuesta> {
  const user = await requireUser();
  const p = parsePosponer(raw);
  if (!p) return fail("No pude leer la fecha. Vuelve a intentarlo.");
  const now = new Date();
  const when = resolverCuando(p, now, agendaConfig().horaSinHora);
  if ("error" in when) return fail(when.error);
  const store = await getPortalStore();
  const ref = await taskRef(store, user, p.key, now);
  if (!ref) return fail("Esa tarea ya no está en tu Agenda.");
  const r = await posponer(store, { ...ref, user, dueAt: when.dueAt, conHora: when.conHora, now, canal: "portal", calendar: calendar(store, user, now) });
  await after(store);
  return { ok: r.ok, text: plain(r.text) };
}

/** Visita: Reprogramar (solo la nueva fecha y hora). La cita anterior queda en el historial como reprogramada. */
export async function reprogramarAction(raw: unknown): Promise<AgendaRespuesta> {
  const user = await requireUser();
  const p = parsePosponer(raw);
  if (!p) return fail("No pude leer la fecha. Vuelve a intentarlo.");
  const now = new Date();
  const when = resolverCuando(p, now, agendaConfig().horaSinHora);
  if ("error" in when) return fail(when.error);
  const store = await getPortalStore();
  const ref = await taskRef(store, user, p.key, now);
  if (!ref) return fail("Esa visita ya no está en tu Agenda.");
  const r = await reprogramarVisita(store, { ...ref, user, dueAt: when.dueAt, conHora: when.conHora, now, canal: "portal", calendar: calendar(store, user, now) });
  await after(store);
  return { ok: r.ok, text: plain(r.text) };
}

/** Visita: No fui (motivo de un toque) y, si la eligió, la nueva fecha en el mismo paso. */
export async function noFuiAction(raw: unknown): Promise<AgendaRespuesta> {
  const user = await requireUser();
  const p = parseNoFui(raw);
  if (!p) return fail("Elige qué pasó.");
  const cfg = agendaConfig();
  const now = new Date();
  let nuevaFecha: { dueAt: Date; conHora: boolean } | null = null;
  if (p.nueva) {
    const when = resolverCuando(p.nueva, now, cfg.horaSinHora);
    if ("error" in when) return fail(when.error);
    nuevaFecha = when;
  }
  if (!cfg.motivosNoFui.some((m) => m.id === p.motivo)) return fail("Elige qué pasó.");
  const store = await getPortalStore();
  const ref = await taskRef(store, user, p.key, now);
  if (!ref) return fail("Esa visita ya no está en tu Agenda.");
  const r = await noFui(store, { ...ref, user, motivo: p.motivo, nuevaFecha, now, canal: "portal", calendar: calendar(store, user, now) });
  await after(store);
  return { ok: r.ok, text: plain(r.text) };
}

/** Tras N intentos sin respuesta, si el vendedor lo elige: soltar la empresa (queda sin dueño). Nunca automático. */
export async function soltarAction(companyId: number): Promise<AgendaRespuesta> {
  const user = await requireUser();
  if (!Number.isSafeInteger(companyId) || companyId <= 0) return fail("Empresa no válida.");
  const store = await getPortalStore();
  const r = await soltarEmpresa(store, { companyId, user, canal: "portal" });
  await after(store);
  return { ok: r.ok, text: plain(r.text) };
}

function back(kind: "aviso" | "error", msg: string, tab?: string): never {
  const q = new URLSearchParams();
  if (tab && tab !== "hoy") q.set("tab", tab);
  q.set(kind, msg);
  redirect(`/portal/agenda?${q.toString()}`);
}

/** Tarea libre en un toque ("Llevar muestras a Prisma"): sin empresa, para hoy si no se elige otro día. */
export async function tareaLibreAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const f = formData as FormLike;
  const texto = formText(f, "texto", 200).trim();
  if (!texto) back("error", "Escribe la tarea.");
  const cuando = parseCuando({ cuando: formText(f, "cuando", 20) || "hoy", fecha: formText(f, "fecha", 10) || null, hora: formText(f, "hora", 5) || null });
  if (!cuando) back("error", "Elige el día de la tarea.");
  const cfg = agendaConfig();
  const now = new Date();
  const when = resolverCuando(cuando, now, cfg.horaSinHora);
  if ("error" in when) back("error", when.error);
  const store = await getPortalStore();
  const r = await scheduleNextAction(store, { companyId: null, tipo: "libre", user, dueAt: when.dueAt, conHora: when.conHora, nota: texto, origen: "agenda", now, canal: "portal", cfg });
  await after(store);
  if (!r.ok) back("error", plain(r.text));
  back("aviso", `Tarea agregada: ${texto}.`, cuando.cuando === "hoy" ? "hoy" : "semana");
}
