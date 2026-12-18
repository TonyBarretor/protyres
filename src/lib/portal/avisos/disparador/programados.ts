/**
 * Corrida S, parte 4 — correo programado de Resend como RESPALDO del aviso a la hora, solo para quien no tiene el
 * teléfono activo (sin dispositivo, o sin claves VAPID). Con el teléfono activo el aviso lo da la notificación (disparador).
 *
 *  - Al agendar una tarea con hora: "En 10 minutos: llamar a Prisma" con `scheduledAt` = hora − minutosAntes (visitas:
 *    minutosAntesVisita), registrado en reminder_sends (estado "programado", providerId de Resend, actionId, programadoPara).
 *  - Al reprogramarla: PATCH de la hora en Resend (rescheduleAvisoEmail). Si Resend no lo acepta (ya salió o se canceló),
 *    se cancela lo que quede y se programa uno nuevo.
 *  - Al completarla, cancelarla, reemplazarla, o si ya no aplica (sin hora, el usuario activó el teléfono, apagó el aviso):
 *    se cancela (cancelAvisoEmail).
 *
 * `sincronizarProgramado` mira el estado actual de la tarea y deja el correo como debe estar (idempotente). El núcleo de
 * la Agenda la llama sin esperar (`alCambiarTareas`: nunca bloquea ni lanza) donde crea, mueve o cierra tareas, y el
 * disparador la repasa (`reconciliarProgramados`) por si algún camino no avisó. En las pruebas está apagada salvo que la
 * prueba la encienda (configureProgramados), y nunca sale un correo real (configureAvisosMailer).
 *
 * Corrida U — `avisoAlAgendar` (el mismo gancho, con el teléfono o sin él): al crear, reprogramar o posponer una tarea
 * con hora,
 *   - si ya pasó el momento del aviso previo pero no la hora: el aviso sale YA con el tiempo real ("En 4 minutos"), con la
 *     misma dedupeKey que usa el disparador (no se repite);
 *   - si la hora ya pasó: queda una marca (`tarde:`) y el disparador manda "¿Cómo te fue?" en el siguiente ciclo, sea del
 *     tipo que sea;
 *   - si el aviso previo no va a poder salir (domingo, fuera de horario, tipo apagado, sin teléfono ni correo) queda
 *     anotado con el motivo para "Últimos avisos";
 *   - lo anotado para la hora anterior de la tarea (o si se cerró) queda sin efecto ("cancelado").
 * Nunca queda una tarea con hora sin ningún aviso.
 *
 * Sin importar el núcleo de la Agenda (lo importa él).
 */
import type { NextAction, PortalStore, ReminderSend } from "../../store/types";
import type { AvisosConfig } from "../config";
import { avisosEmailStatus, cancelAvisoEmail, rescheduleAvisoEmail } from "../email";
import { canalPush, notifyUser } from "../notify";
import { avisosGenerales, dentroDeHorario, esDiaSinAvisos, prefsDe } from "../prefs";
import { limaDateKey } from "../../ui/time";
import { avisoTareaConHora, tareaDeAccion } from "./textos";

type Env = Record<string, string | undefined>;

/** Resend programa hasta 30 días antes. */
export const MAX_PROGRAMAR_MS = 30 * 24 * 3600_000 - 3600_000;
/** Menos que esto para la hora del aviso: no se programa (lo manda el disparador en su ventana). */
export const MIN_PROGRAMAR_MS = 2 * 60_000;

let activo: boolean | null = null;

/** Pruebas: enciende (true) o apaga (false) el correo programado; null = por defecto (encendido salvo en vitest). */
export function configureProgramados(on: boolean | null): void {
  activo = on;
}

export function programadosActivos(): boolean {
  return activo ?? !process.env.VITEST;
}

export interface ProgDeps {
  now?: Date;
  env?: Env;
  log?: (m: string) => void;
  generales?: AvisosConfig;
}

export type ProgResultado = "programado" | "reprogramado" | "cancelado" | "sin_cambio" | "omitido";

/** Minutos de anticipación del aviso de una tarea con hora. */
export function minutosAntesDe(gen: Pick<AvisosConfig, "minutosAntes" | "minutosAntesVisita">, tipo: string): number {
  return tipo === "visita" ? gen.minutosAntesVisita : gen.minutosAntes;
}

const vivo = (r: ReminderSend, now: Date) => r.estado === "programado" && !!r.providerId && !!r.programadoPara && r.programadoPara.getTime() > now.getTime();

/** Correos programados (aún por salir) de una tarea. */
export async function programadosDe(store: PortalStore, actionId: number, now: Date): Promise<ReminderSend[]> {
  const rows = await store.listReminderSends({ actionId, tipo: "tarea_con_hora", canal: "correo" });
  return rows.filter((r) => vivo(r, now));
}

/** ¿El aviso a la hora de esta tarea ya va por un correo programado (salga o ya haya salido) para esa hora? */
export async function cubiertoPorProgramado(store: PortalStore, actionId: number | null, sendAt: Date): Promise<boolean> {
  if (actionId === null) return false;
  const rows = await store.listReminderSends({ actionId, tipo: "tarea_con_hora", canal: "correo", estado: "programado" });
  return rows.some((r) => r.programadoPara && Math.abs(r.programadoPara.getTime() - sendAt.getTime()) < 60_000);
}

async function cancelar(store: PortalStore, rows: ReminderSend[], env: Env, log: (m: string) => void): Promise<number> {
  let n = 0;
  for (const r of rows) {
    const c = await cancelAvisoEmail(r.providerId!, env);
    if (!c.ok) log(`avisos: no pude cancelar el correo programado ${r.providerId}: ${c.error ?? "?"}`);
    await store.updateReminderSend(r.id, { estado: "cancelado", ...(c.ok ? {} : { error: (c.error ?? "no se pudo cancelar").slice(0, 300) }) });
    n++;
  }
  return n;
}

/** Hora a la que debería salir el correo programado de esta tarea, o null (no aplica). */
async function horaDeseada(store: PortalStore, a: NextAction | null, now: Date, env: Env, gen: AvisosConfig): Promise<{ sendAt: Date; minutos: number } | { sendAt: null; motivo: string }> {
  if (!a || a.estado !== "pendiente") return { sendAt: null, motivo: "cerrada" };
  if (!a.conHora) return { sendAt: null, motivo: "sin hora" };
  if (a.userId === null) return { sendAt: null, motivo: "sin dueño" };
  if (!gen.activo) return { sendAt: null, motivo: "avisos apagados" };
  const user = await store.getUser(a.userId);
  if (!user || !user.activo || !(user.email ?? "").trim()) return { sendAt: null, motivo: "sin correo" };
  const prefs = await prefsDe(store, user.id, gen);
  if (!prefs.push.tareaConHora) return { sendAt: null, motivo: "aviso a la hora apagado" };
  const push = await canalPush();
  if (push && push.available(env) && (await store.listPushSubscriptions({ userId: user.id })).length) return { sendAt: null, motivo: "teléfono activo" };
  const minutos = minutosAntesDe(gen, a.tipo);
  const sendAt = new Date(a.dueAt.getTime() - minutos * 60_000);
  const falta = sendAt.getTime() - now.getTime();
  if (falta < MIN_PROGRAMAR_MS) return { sendAt: null, motivo: "muy pronto (lo avisa el disparador)" };
  if (falta > MAX_PROGRAMAR_MS) return { sendAt: null, motivo: "a más de 30 días" };
  if (esDiaSinAvisos(prefs, sendAt) || !dentroDeHorario(gen, sendAt)) return { sendAt: null, motivo: "fuera de horario" };
  return { sendAt, minutos };
}

/** Deja el correo programado de una tarea como debe estar según su estado actual. Nunca lanza por el proveedor. */
export async function sincronizarProgramado(store: PortalStore, actionId: number, deps: ProgDeps = {}): Promise<{ resultado: ProgResultado; detalle?: string }> {
  const now = deps.now ?? new Date();
  const env = deps.env ?? (process.env as Env);
  const log = deps.log ?? ((m: string) => console.warn(m));
  const gen = deps.generales ?? (await avisosGenerales(store));
  const a = await store.getNextAction(actionId);
  const vivos = await programadosDe(store, actionId, now);
  const want = await horaDeseada(store, a, now, env, gen);

  if (want.sendAt === null) {
    if (!vivos.length) return { resultado: "sin_cambio", detalle: want.motivo };
    await cancelar(store, vivos, env, log);
    return { resultado: "cancelado", detalle: want.motivo };
  }

  const [actual, ...sobran] = vivos;
  if (sobran.length) await cancelar(store, sobran, env, log);
  if (actual) {
    if (Math.abs(actual.programadoPara!.getTime() - want.sendAt.getTime()) < 30_000) return { resultado: "sin_cambio" };
    const r = await rescheduleAvisoEmail(actual.providerId!, want.sendAt, env);
    if (r.ok) {
      await store.updateReminderSend(actual.id, { programadoPara: want.sendAt });
      return { resultado: "reprogramado" };
    }
    log(`avisos: Resend no movió el correo ${actual.providerId} (${r.error ?? "?"}); lo cancelo y programo otro`);
    await cancelar(store, [actual], env, log);
  }

  if (!avisosEmailStatus(env).ready) return { resultado: "omitido", detalle: "correo no configurado" };
  const todos = await store.listReminderSends({ actionId, tipo: "tarea_con_hora", canal: "correo" });
  const key = `prog:na:${actionId}:${want.sendAt.toISOString()}:${todos.length}`;
  const datos = avisoTareaConHora({ ...(await tareaDeAccion(store, a!)), conHora: true }, { userId: a!.userId!, minutos: want.minutos, now, env, horas: gen.enlaceHoras, dedupeKey: key });
  const prefs = await prefsDe(store, a!.userId!, gen);
  // el día y el horario ya se miraron para la hora del envío (no para ahora)
  const r = await notifyUser(store, a!.userId!, "tarea_con_hora", { ...datos, push: null, correo: { ...datos.correo!, scheduledAt: want.sendAt }, ignorarHorario: true }, { now, env, log, generales: gen, prefs: { ...prefs, diasSinAvisos: [] } });
  if (r.ok) return { resultado: "programado" };
  return { resultado: "omitido", detalle: r.omitido };
}

// ── corrida U: el aviso previo al agendar (dentro de la ventana, ya pasada o que no va a poder salir) ──

/** dedupeKey del aviso previo (la misma del disparador: core.ts) y de la marca "se agendó cuando ya era la hora". */
export const claveHora = (actionId: number, dueAt: Date) => `hora:na:${actionId}:${dueAt.toISOString()}`;
export const claveTarde = (actionId: number, dueAt: Date) => `tarde:na:${actionId}:${dueAt.toISOString()}`;

export type AlAgendarResultado = "inmediato" | "tarde" | "anotado" | "futuro" | "nada";

/** Deja sin efecto lo anotado (omitido) para otra hora de la tarea, o todo si ya no está pendiente con hora. */
async function anularAnteriores(store: PortalStore, a: NextAction | null, actionId: number): Promise<void> {
  const vigente = a && a.estado === "pendiente" && a.conHora ? a.dueAt.toISOString() : null;
  const rows = await store.listReminderSends({ actionId, estado: "omitido" });
  for (const r of rows) {
    if (vigente && r.dedupeKey.includes(vigente)) continue;
    await store.updateReminderSend(r.id, { estado: "cancelado", motivo: a && a.estado === "pendiente" ? "reprogramada" : "cerrada" });
  }
}

/** Por qué el aviso previo de esta tarea no va a poder salir (o null si va a salir por algún canal). */
async function bloqueoPrevio(store: PortalStore, a: NextAction, sendAt: Date, env: Env, gen: AvisosConfig): Promise<string | null> {
  const prefs = await prefsDe(store, a.userId!, gen);
  const due = a.dueAt;
  if (esDiaSinAvisos(prefs, sendAt) && esDiaSinAvisos(prefs, new Date(due.getTime() - 60_000))) return "dia_sin_avisos";
  if (!dentroDeHorario(gen, sendAt) && !dentroDeHorario(gen, new Date(due.getTime() - 60_000))) return "fuera_de_horario";
  if (!prefs.push.tareaConHora) return "tipo_apagado";
  const user = await store.getUser(a.userId!);
  const push = await canalPush();
  const conTelefono = !!push && push.available(env) && (await store.listPushSubscriptions({ userId: a.userId! })).length > 0;
  if (!conTelefono && !(user?.email ?? "").trim()) return "sin_canal";
  return null;
}

export async function avisoAlAgendar(store: PortalStore, actionId: number, deps: ProgDeps = {}): Promise<{ resultado: AlAgendarResultado; detalle?: string }> {
  const now = deps.now ?? new Date();
  const env = deps.env ?? (process.env as Env);
  const log = deps.log ?? ((m: string) => console.warn(m));
  const gen = deps.generales ?? (await avisosGenerales(store));
  const a = await store.getNextAction(actionId);
  await anularAnteriores(store, a, actionId);
  if (!a || a.estado !== "pendiente" || !a.conHora || a.userId === null || !gen.activo) return { resultado: "nada" };
  const due = a.dueAt.getTime();
  const t0 = now.getTime();
  const minutos = minutosAntesDe(gen, a.tipo);
  const sendAt = new Date(due - minutos * 60_000);
  const base = { userId: a.userId, tipo: "tarea_con_hora", dia: limaDateKey(now), taskKeys: [`na:${a.id}`], actionId: a.id, at: now };

  if (t0 >= due) {
    // la hora ya pasó: el disparador pregunta "¿Cómo te fue?" en su siguiente ciclo
    await store.claimReminderSend({ ...base, canal: "push", dedupeKey: claveTarde(a.id, a.dueAt), asunto: null, estado: "omitido", motivo: "agendada_tarde", programadoPara: a.dueAt });
    return { resultado: "tarde" };
  }
  const tarea = await tareaDeAccion(store, a);
  if (t0 >= sendAt.getTime()) {
    const r = await notifyUser(
      store,
      a.userId,
      "tarea_con_hora",
      avisoTareaConHora(tarea, { userId: a.userId, minutos: Math.max(1, Math.round((due - t0) / 60_000)), now, env, horas: gen.enlaceHoras, dedupeKey: claveHora(a.id, a.dueAt) }),
      { now, env, log, generales: gen, registrar: true },
    );
    return r.ok ? { resultado: "inmediato" } : { resultado: "anotado", detalle: r.omitido };
  }
  const motivo = await bloqueoPrevio(store, a, sendAt, env, gen);
  if (!motivo) return { resultado: "futuro" };
  await store.claimReminderSend({
    ...base,
    canal: "push",
    dedupeKey: `${claveHora(a.id, a.dueAt)}:omitido`,
    asunto: avisoTareaConHora(tarea, { userId: a.userId, minutos, now, env, horas: gen.enlaceHoras, dedupeKey: "" }).push!.title,
    estado: "omitido",
    motivo,
    programadoPara: sendAt,
  });
  return { resultado: "anotado", detalle: motivo };
}

const enCurso = new Set<Promise<unknown>>();

/**
 * Gancho del núcleo de la Agenda: una o más tareas se crearon, movieron o cerraron. No espera ni lanza (los errores van
 * al log). En una petición de Next, `after()` mantiene viva la función hasta que termine. `deps.now`: el reloj de quien
 * agenda (las pruebas lo fijan).
 */
export function alCambiarTareas(store: PortalStore, ids: (number | null | undefined)[], deps: ProgDeps = {}): void {
  if (!programadosActivos()) return;
  const env = deps.env ?? (process.env as Env);
  const uniq = [...new Set(ids.filter((x): x is number => typeof x === "number"))];
  if (!uniq.length) return;
  // sin correo configurado no hay nada que programar ni cancelar en Resend (el simulador borra RESEND_API_KEY)
  const correo = avisosEmailStatus(env).ready;
  const log = deps.log ?? ((m: string) => console.warn(m));
  const p = (async () => {
    for (const id of uniq) {
      await avisoAlAgendar(store, id, { ...deps, env, log }).catch((err: unknown) => log(`avisos: aviso al agendar la tarea ${id}: ${(err as Error).message}`));
      if (correo) await sincronizarProgramado(store, id, { ...deps, env, log }).catch((err: unknown) => log(`avisos: correo programado de la tarea ${id}: ${(err as Error).message}`));
    }
  })();
  enCurso.add(p);
  void p.finally(() => enCurso.delete(p));
  void import("next/server")
    .then(({ after }) => after(() => p))
    .catch(() => undefined); // fuera de una petición (bot en el simulador, CLI): sigue sola
}

/** Pruebas y comandos: espera a que terminen los ganchos pendientes. */
export async function esperarProgramados(): Promise<void> {
  while (enCurso.size) await Promise.all([...enCurso]);
}

/**
 * Repaso del disparador: los correos programados aún por salir (¿su tarea cambió o se cerró?) y las tareas con hora de
 * las próximas 26 horas sin correo programado. Tope por corrida (Resend admite pocas peticiones por segundo).
 */
export async function reconciliarProgramados(store: PortalStore, deps: ProgDeps & { tope?: number } = {}): Promise<{ revisadas: number; cambios: Record<string, number> }> {
  const now = deps.now ?? new Date();
  const env = deps.env ?? (process.env as Env);
  const cambios: Record<string, number> = {};
  if (!avisosEmailStatus(env).ready) return { revisadas: 0, cambios };
  const gen = deps.generales ?? (await avisosGenerales(store));
  const rows = await store.listReminderSends({ tipo: "tarea_con_hora", canal: "correo", estado: "programado", desde: new Date(now.getTime() - 31 * 24 * 3600_000) });
  const ids = new Set<number>(rows.filter((r) => vivo(r, now) && r.actionId !== null).map((r) => r.actionId!));
  const proximas = await store.listNextActions({ estado: "pendiente", dueBefore: new Date(now.getTime() + 26 * 3600_000) });
  const cubiertas = new Set(rows.filter((r) => r.actionId !== null).map((r) => r.actionId!));
  for (const a of proximas) if (a.conHora && a.dueAt.getTime() > now.getTime() && !cubiertas.has(a.id)) ids.add(a.id);
  const lista = [...ids].slice(0, deps.tope ?? 25);
  for (const id of lista) {
    const r = await sincronizarProgramado(store, id, { ...deps, now, env, generales: gen }).catch((err: unknown) => ({ resultado: "omitido" as const, detalle: (err as Error).message }));
    cambios[r.resultado] = (cambios[r.resultado] ?? 0) + 1;
  }
  return { revisadas: lista.length, cambios };
}
