/**
 * Corrida S, parte 2 — resolver una tarea de la Agenda: lo que comparten las server actions de la Agenda
 * (src/app/portal/agenda/actions.ts) y el enlace de un toque del correo (/r/<token>, src/app/r/[token]/route.ts).
 *
 *  - taskRef: la tarea por su clave (fila "na:<id>" o derivada que se vuelve a armar desde la Agenda del vendedor).
 *  - calendarHook: la invitación de calendario al reprogramar, posponer una visita o decir "No fui" (cita.ts).
 *  - abrirEnlace / confirmarEnlace: el enlace firmado (enlaces.ts). Abrir NO cambia nada (los escáneres de correo y las
 *    vistas previas abren los enlaces): solo muestra la tarea y el botón. Confirmar vuelve a verificar el token (firma,
 *    vencimiento, usuario activo, que la tarea sea suya y siga pendiente) y registra con el mismo núcleo de la Agenda
 *    (completeNextAction, noFui, reprogramarVisita, posponer) con canal "correo". Idempotente: reminder_link_uses por el
 *    jti del enlace (el segundo toque muestra lo registrado); si la tarea ya se resolvió por otro lado, lo dice y no hace nada.
 *  - Después de registrar ofrece el siguiente paso con las mismas opciones de "¿Cómo te fue?" (proponerSiguiente) con un
 *    enlace derivado firmado (jti "<jti>~s", tarea "na:<id de la fila cerrada>"): solo sirve para el siguiente paso de esa
 *    tarea, una vez, y vence con el enlace original. Nunca da sesión.
 *
 * Lo que manda el navegador (motivo, fecha, opción) se valida aquí contra la config; nunca se confía en campos ocultos más
 * allá del token.
 */
import type { AgendaOpcion, ProximaAccionConfig } from "../agenda/config";
import { resultadosDe, resultadoLabel, tipoLabel } from "../agenda/config";
import { agendaConfig } from "../agenda/settings";
import { agendarSiguiente, completeNextAction, oportunidadDe, perderOportunidad, proponerSiguiente, type DerivedRef } from "../agenda/complete";
import { noFui, posponer, reprogramarVisita, type CalendarHook, type RescheduleResult } from "../agenda/reschedule";
import { loadAgenda } from "../agenda/load";
import { derivedRefOf, type AgendaTask } from "../agenda/select";
import { inDays } from "../agenda/fechas";
import { actionIdOfKey, parseCuando, resolverCuando } from "../agenda/ui";
import { calendarHookFor } from "../bot/commands/cita";
import type { PortalContext } from "../bot/registry";
import type { NextAction, NextActionTipo, PortalStore, PortalUser } from "../store/types";
import { toLimaLocalInput } from "../ui/time";
import { accionesDe, firmarEnlace, leerEnlace, type AccionEnlace, type EnlacePayload } from "./enlaces";

type Env = Record<string, string | undefined>;

// ── lo compartido con las server actions de la Agenda ──

/** La tarea por su clave: una fila (na:<id>) o una derivada que el servidor vuelve a armar desde la Agenda del vendedor. */
export async function taskRef(store: PortalStore, user: PortalUser, key: string, now: Date): Promise<{ actionId: number } | { derived: DerivedRef } | null> {
  const id = actionIdOfKey(key);
  if (id) return { actionId: id };
  const t = await tareaDerivada(store, user, key, now);
  const derived = t ? derivedRefOf(t) : null;
  return derived ? { derived } : null;
}

async function tareaDerivada(store: PortalStore, user: PortalUser, key: string, now: Date): Promise<AgendaTask | null> {
  const data = await loadAgenda(store, user, { now, sugerencias: key.startsWith("sondeo:") });
  const all: AgendaTask[] = [...data.atrasadas, ...data.hoy.grupos.flatMap((g) => g.tareas), ...data.hoy.paraAvanzar, ...data.semana.flatMap((d) => d.tareas)];
  return all.find((x) => x.key === key) ?? null;
}

/**
 * La invitación de calendario al reprogramar o decir "No fui" (la de siempre: cita.ts). Solo si está encendida y el
 * correo está configurado; si no, no hace nada (sendCitaInvite responde "apagado").
 */
export function calendarHook(store: PortalStore, user: PortalUser, now: Date, env: Env = process.env): CalendarHook {
  const ctx = { store, user, env, now, log: (m: string) => console.log(`[portal] ${m}`) } as unknown as PortalContext;
  return calendarHookFor(ctx);
}

// ── el enlace de un toque ──

/** Canal de la actividad cuando se registra desde un enlace del correo (el Tablero lo distingue). */
export const ENLACE_CANAL = "correo" as const;
/** Sufijo del jti del enlace derivado para el siguiente paso. */
const SIGUIENTE = "~s";

export interface TareaVista {
  key: string;
  tipo: NextActionTipo;
  /** "Llamar", "Visita"… */
  titulo: string;
  empresa: string | null;
  nota: string | null;
  dueAt: Date;
  conHora: boolean;
}

export interface OpcionSiguiente {
  /** "paso" (lo propuesto) o el id de la opción de "¿Qué sigue?". */
  id: string;
  etiqueta: string;
  sinInteres: boolean;
}

export type EnlaceVista =
  | { kind: "invalido" }
  | { kind: "vencido" }
  | { kind: "resuelta"; tarea: TareaVista | null }
  | { kind: "registrado"; accion: string; resultado: string | null; at: Date }
  | { kind: "confirmar"; token: string; tarea: TareaVista; accion: AccionEnlace; registrara: string; motivosNoFui: AgendaOpcion[]; hora: string | null; error: string | null }
  | { kind: "listo"; tarea: TareaVista; accion: AccionEnlace; texto: string; siguiente: SiguienteVista | null }
  | { kind: "siguiente"; siguiente: SiguienteVista; tarea: TareaVista; resultado: string; error: string | null }
  | { kind: "agendado"; texto: string };

export interface SiguienteVista {
  token: string;
  texto: string;
  opciones: OpcionSiguiente[];
  motivosPerdida: AgendaOpcion[];
}

/** Lo que llega del formulario de confirmación (todo opcional; se valida aquí). */
export interface EnlaceForm {
  motivo?: string | null;
  cuando?: string | null;
  fecha?: string | null;
  hora?: string | null;
  opcion?: string | null;
}

export interface EnlaceOpts {
  now?: Date;
  env?: Env;
  cfg?: ProximaAccionConfig;
  /** Invitación de calendario (por defecto la de cita.ts; las pruebas pasan una simulada). */
  calendar?: (store: PortalStore, user: PortalUser, now: Date) => CalendarHook;
}

const plain = (s: string) => s.replace(/\*/g, "");

type Leido = { ok: true; p: EnlacePayload; user: PortalUser } | { ok: false; vista: EnlaceVista };

/** Firma, vencimiento y usuario activo. Cualquier otra cosa: "no válido" (sin decir por qué: no filtra datos). */
async function leer(store: PortalStore, token: string, now: Date, env: Env): Promise<Leido> {
  const r = leerEnlace(token, now, env);
  if (!r.ok) return { ok: false, vista: r.motivo === "vencido" ? { kind: "vencido" } : { kind: "invalido" } };
  const user = await store.getUser(r.payload.u);
  if (!user || !user.activo) return { ok: false, vista: { kind: "invalido" } };
  return { ok: true, p: r.payload, user };
}

type TareaLeida = { ok: true; tarea: TareaVista; ref: { actionId: number } | { derived: DerivedRef } } | { ok: false; vista: EnlaceVista };

/**
 * La tarea del enlace, solo si es de ese usuario: una fila suya (next_actions.user_id) o una derivada que aparece en su
 * Agenda. De otro usuario o inexistente: "no válido". Ya cerrada (o la derivada ya no está pendiente): "ya se resolvió".
 */
async function tareaDelEnlace(store: PortalStore, user: PortalUser, key: string, now: Date, cfg: ProximaAccionConfig): Promise<TareaLeida> {
  const id = actionIdOfKey(key);
  if (id) {
    const row = await store.getNextAction(id);
    if (!row || row.userId !== user.id) return { ok: false, vista: { kind: "invalido" } };
    const tarea = await vistaDeFila(store, row, cfg);
    if (row.estado !== "pendiente") return { ok: false, vista: { kind: "resuelta", tarea } };
    return { ok: true, tarea, ref: { actionId: id } };
  }
  const t = await tareaDerivada(store, user, key, now);
  const derived = t ? derivedRefOf(t) : null;
  if (!t || !derived) return { ok: false, vista: { kind: "resuelta", tarea: null } };
  return { ok: true, tarea: { key, tipo: t.tipo, titulo: t.titulo, empresa: t.razonSocial, nota: t.nota, dueAt: t.dueAt, conHora: t.conHora }, ref: { derived } };
}

async function vistaDeFila(store: PortalStore, row: NextAction, cfg: ProximaAccionConfig): Promise<TareaVista> {
  const company = row.companyId !== null ? await store.getCompany(row.companyId) : null;
  return { key: `na:${row.id}`, tipo: row.tipo, titulo: tipoLabel(cfg, row.tipo), empresa: company?.razonSocial ?? null, nota: row.nota, dueAt: row.dueAt, conHora: row.conHora };
}

/** "Hecho" según el tipo: llamada → Contestó; WhatsApp y correo → Enviado; si no, el primer resultado efectivo (o "hecha"). */
export function resultadoHecho(cfg: ProximaAccionConfig, tipo: string): string | null {
  const ops = resultadosDe(cfg, tipo);
  if (!ops.length) return null;
  const pref = tipo === "llamar" ? "contesto" : tipo === "whatsapp" || tipo === "correo" ? "enviado" : null;
  return ops.find((o) => o.id === pref)?.id ?? ops.find((o) => cfg.efectivos.includes(o.id))?.id ?? ops[0].id;
}

/** "No contestó / sin respuesta" según el tipo (el resultado sin respuesta de ese tipo). */
export function resultadoSinRespuesta(cfg: ProximaAccionConfig, tipo: string): string | null {
  return resultadosDe(cfg, tipo).find((o) => cfg.sinRespuesta.includes(o.id))?.id ?? null;
}

const horaDe = (d: Date) => toLimaLocalInput(d).slice(11, 16);

/** Abrir el enlace (GET): no escribe nada. */
export async function abrirEnlace(store: PortalStore, token: string, opts: EnlaceOpts = {}): Promise<EnlaceVista> {
  const now = opts.now ?? new Date();
  const env = opts.env ?? (process.env as Env);
  const cfg = opts.cfg ?? agendaConfig();
  const l = await leer(store, token, now, env);
  if (!l.ok) return l.vista;
  const { p, user } = l;
  const used = await store.getReminderLinkUse(p.j);
  if (used && used.userId === user.id) return { kind: "registrado", accion: used.accion, resultado: used.resultado, at: used.usedAt };
  if (p.j.endsWith(SIGUIENTE)) {
    const s = await siguienteDe(store, user, p, token, now, cfg);
    return s.ok ? { kind: "siguiente", siguiente: s.siguiente, tarea: s.tarea, resultado: s.resultado, error: null } : s.vista;
  }
  const t = await tareaDelEnlace(store, user, p.k, now, cfg);
  if (!t.ok) return t.vista;
  if (!accionesDe(t.tarea.tipo).includes(p.a)) return { kind: "invalido" };
  return confirmarVista(token, t.tarea, p.a, cfg, null);
}

function confirmarVista(token: string, tarea: TareaVista, accion: AccionEnlace, cfg: ProximaAccionConfig, error: string | null): EnlaceVista {
  const hora = tarea.conHora ? horaDe(tarea.dueAt) : null;
  return { kind: "confirmar", token, tarea, accion, registrara: registrara(cfg, tarea, accion, hora), motivosNoFui: cfg.motivosNoFui, hora, error };
}

/** Lo que va a quedar registrado al confirmar ("Llamar: Contestó", "Pasar a mañana a las 10:00"). */
function registrara(cfg: ProximaAccionConfig, tarea: TareaVista, accion: AccionEnlace, hora: string | null): string {
  const res = accion === "fui" ? "realizada" : accion === "hecho" ? resultadoHecho(cfg, tarea.tipo) : accion === "sin_respuesta" ? resultadoSinRespuesta(cfg, tarea.tipo) : null;
  if (accion === "fui" || accion === "hecho" || accion === "sin_respuesta") return `${tarea.titulo}: ${res ? resultadoLabel(cfg, tarea.tipo, res) : "Hecho"}`;
  if (accion === "manana") return `Pasar a mañana${hora ? ` a las ${hora}` : ""}`;
  return accion === "no_fui" ? "Visita no realizada" : "Visita reprogramada";
}

/** Confirmar (POST): vuelve a verificar todo y registra una sola vez. */
export async function confirmarEnlace(store: PortalStore, token: string, form: EnlaceForm, opts: EnlaceOpts = {}): Promise<EnlaceVista> {
  const now = opts.now ?? new Date();
  const env = opts.env ?? (process.env as Env);
  const cfg = opts.cfg ?? agendaConfig();
  const l = await leer(store, token, now, env);
  if (!l.ok) return l.vista;
  const { p, user } = l;
  const used = await store.getReminderLinkUse(p.j);
  if (used && used.userId === user.id) return { kind: "registrado", accion: used.accion, resultado: used.resultado, at: used.usedAt };
  if (p.j.endsWith(SIGUIENTE)) return confirmarSiguiente(store, user, p, token, form, now, cfg);

  const t = await tareaDelEnlace(store, user, p.k, now, cfg);
  if (!t.ok) return t.vista;
  const { tarea, ref } = t;
  if (!accionesDe(tarea.tipo).includes(p.a)) return { kind: "invalido" };
  const calendar = () => (opts.calendar ?? calendarHook)(store, user, now);
  const again = (error: string) => confirmarVista(token, tarea, p.a, cfg, error);
  const base = { ...ref, user, now, canal: ENLACE_CANAL, cfg };

  let texto: string;
  let siguiente: SiguienteVista | null = null;
  if (p.a === "fui" || p.a === "hecho" || p.a === "sin_respuesta") {
    const resultado = p.a === "fui" ? "realizada" : p.a === "hecho" ? resultadoHecho(cfg, tarea.tipo) : resultadoSinRespuesta(cfg, tarea.tipo);
    if (p.a !== "hecho" && !resultado) return { kind: "invalido" };
    const r = await completeNextAction(store, { ...base, resultado });
    if (!r.ok) return r.reason === "ya_cerrada" ? { kind: "resuelta", tarea } : again(plain(r.text));
    texto = plain(r.text);
    const opciones = opcionesSiguiente(cfg, r.action, now);
    if (opciones) {
      const st = firmarEnlace({ u: user.id, k: `na:${r.action.id}`, a: p.a, j: `${p.j}${SIGUIENTE}`, vence: new Date(p.e * 1000) }, env);
      siguiente = { token: st, ...opciones };
    }
  } else {
    let r: RescheduleResult;
    if (p.a === "manana") {
      const when = resolverCuando({ cuando: "manana", hora: tarea.conHora ? horaDe(tarea.dueAt) : null }, now, cfg.horaSinHora);
      if ("error" in when) return again(when.error);
      r = await posponer(store, { ...base, dueAt: when.dueAt, conHora: when.conHora, calendar: calendar() });
    } else if (p.a === "reprogramar") {
      const c = parseCuando({ cuando: form.cuando || "", fecha: form.fecha || null, hora: form.hora || null });
      if (!c) return again("Elige la nueva fecha.");
      const when = resolverCuando(c, now, cfg.horaSinHora);
      if ("error" in when) return again(when.error);
      r = await reprogramarVisita(store, { ...base, dueAt: when.dueAt, conHora: when.conHora, calendar: calendar() });
    } else {
      const motivo = form.motivo ?? "";
      if (!cfg.motivosNoFui.some((m) => m.id === motivo)) return again("Elige qué pasó.");
      let nuevaFecha: { dueAt: Date; conHora: boolean } | null = null;
      if (form.cuando && form.cuando !== "no") {
        const c = parseCuando({ cuando: form.cuando, fecha: form.fecha || null, hora: form.hora || null });
        if (!c) return again("Elige la nueva fecha o «Sin nueva fecha».");
        const when = resolverCuando(c, now, cfg.horaSinHora);
        if ("error" in when) return again(when.error);
        nuevaFecha = when;
      }
      r = await noFui(store, { ...base, motivo, nuevaFecha, calendar: calendar() });
    }
    if (!r.ok) return r.reason === "ya_cerrada" ? { kind: "resuelta", tarea } : again(plain(r.text));
    texto = plain(r.text);
  }
  await store.useReminderLink({ jti: p.j, userId: user.id, taskKey: p.k, accion: p.a, resultado: texto, at: now });
  await store.flush();
  return { kind: "listo", tarea, accion: p.a, texto, siguiente };
}

/** Las opciones de un toque del siguiente paso (las de "¿Cómo te fue?": lo propuesto o "¿Qué sigue?"), o null. */
function opcionesSiguiente(cfg: ProximaAccionConfig, action: NextAction, now: Date): { texto: string; opciones: OpcionSiguiente[]; motivosPerdida: AgendaOpcion[] } | null {
  if (action.companyId === null || !action.resultado) return null;
  const p = proponerSiguiente(cfg, action, action.resultado, now);
  if (p.kind === "paso") return { texto: "¿Agendo el siguiente paso?", opciones: [{ id: "paso", etiqueta: p.texto, sinInteres: false }], motivosPerdida: [] };
  if (p.kind === "elegir") return { texto: p.texto, opciones: p.opciones.map((o) => ({ id: o.id, etiqueta: o.etiqueta, sinInteres: !!o.sinInteres })), motivosPerdida: cfg.motivosPerdida };
  return null;
}

type SiguienteLeido = { ok: true; action: NextAction; tarea: TareaVista; resultado: string; siguiente: SiguienteVista } | { ok: false; vista: EnlaceVista };

/** El enlace derivado del siguiente paso: la fila cerrada de ese usuario con su resultado. */
async function siguienteDe(store: PortalStore, user: PortalUser, p: EnlacePayload, token: string, now: Date, cfg: ProximaAccionConfig): Promise<SiguienteLeido> {
  const id = actionIdOfKey(p.k);
  const action = id ? await store.getNextAction(id) : null;
  if (!action || (action.userId !== user.id && action.doneBy !== user.id) || action.estado === "pendiente" || !action.resultado) return { ok: false, vista: { kind: "invalido" } };
  const o = opcionesSiguiente(cfg, action, now);
  if (!o) return { ok: false, vista: { kind: "invalido" } };
  const tarea = await vistaDeFila(store, action, cfg);
  const resultado = resultadosDe(cfg, action.tipo).length ? resultadoLabel(cfg, action.tipo, action.resultado) : "Hecho";
  return { ok: true, action, tarea, resultado, siguiente: { token, ...o } };
}

async function confirmarSiguiente(store: PortalStore, user: PortalUser, p: EnlacePayload, token: string, form: EnlaceForm, now: Date, cfg: ProximaAccionConfig): Promise<EnlaceVista> {
  const s = await siguienteDe(store, user, p, token, now, cfg);
  if (!s.ok) return s.vista;
  const { action } = s;
  const again = (error: string): EnlaceVista => ({ kind: "siguiente", siguiente: s.siguiente, tarea: s.tarea, resultado: s.resultado, error });
  const op = s.siguiente.opciones.find((o) => o.id === form.opcion);
  if (!op) return again("Elige una opción.");
  const opportunity = await oportunidadDe(store, action);
  let texto: string;
  if (op.sinInteres) {
    const motivo = form.motivo ?? "";
    if (!cfg.motivosPerdida.some((m) => m.id === motivo)) return again("¿Por qué no le interesa? Elige el motivo.");
    if (!opportunity) return again("Esa empresa no tiene una oportunidad abierta. Márcala desde su ficha.");
    const r = await perderOportunidad(store, { opportunityId: opportunity.id, user, motivo, now, canal: ENLACE_CANAL, cfg });
    if (!r.ok) return again(plain(r.text));
    texto = plain(r.text);
  } else {
    const prop = proponerSiguiente(cfg, action, action.resultado!, now);
    let sig: { tipo: NextActionTipo; dueAt: Date; conHora: boolean } | null = null;
    if (op.id === "paso" && prop.kind === "paso") sig = { tipo: prop.tipo, dueAt: prop.dueAt, conHora: false };
    const elegida = cfg.opcionesElegir.find((o) => o.id === op.id);
    if (!sig && elegida?.tipo) sig = { tipo: elegida.tipo as NextActionTipo, ...inDays(now, elegida.enDias ?? 0, cfg.horaSinHora), conHora: false };
    if (!sig) return again("Elige una opción.");
    const r = await agendarSiguiente(store, { action, resultado: action.resultado!, opportunity, siguiente: sig, user, now, canal: ENLACE_CANAL, cfg });
    if (!r.ok) return again(plain(r.text));
    texto = plain(r.text);
  }
  await store.useReminderLink({ jti: p.j, userId: user.id, taskKey: p.k, accion: "siguiente", resultado: texto, at: now });
  await store.flush();
  return { kind: "agendado", texto };
}
