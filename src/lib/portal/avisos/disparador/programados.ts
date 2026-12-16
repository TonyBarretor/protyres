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
 * Sin importar el núcleo de la Agenda (lo importa él).
 */
import { tipoLabel } from "../../agenda/config";
import { loadPortalConfig } from "../../config";
import type { NextAction, PortalStore, ReminderSend } from "../../store/types";
import type { AvisosConfig } from "../config";
import { avisosEmailStatus, cancelAvisoEmail, rescheduleAvisoEmail } from "../email";
import { canalPush, notifyUser } from "../notify";
import { avisosGenerales, dentroDeHorario, esDiaSinAvisos, prefsDe } from "../prefs";
import { avisoTareaConHora } from "./textos";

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
  const company = a!.companyId !== null ? await store.getCompany(a!.companyId).catch(() => null) : null;
  const cfg = loadPortalConfig().proximaAccion;
  const todos = await store.listReminderSends({ actionId, tipo: "tarea_con_hora", canal: "correo" });
  const key = `prog:na:${actionId}:${want.sendAt.toISOString()}:${todos.length}`;
  const datos = avisoTareaConHora(
    { key: `na:${actionId}`, actionId, tipo: a!.tipo, titulo: tipoLabel(cfg, a!.tipo), razonSocial: company?.razonSocial ?? null, nota: a!.nota, dueAt: a!.dueAt, conHora: true },
    { userId: a!.userId!, minutos: want.minutos, now, env, horas: gen.enlaceHoras, dedupeKey: key },
  );
  const prefs = await prefsDe(store, a!.userId!, gen);
  // el día y el horario ya se miraron para la hora del envío (no para ahora)
  const r = await notifyUser(store, a!.userId!, "tarea_con_hora", { ...datos, push: null, correo: { ...datos.correo!, scheduledAt: want.sendAt }, ignorarHorario: true }, { now, env, log, generales: gen, prefs: { ...prefs, diasSinAvisos: [] } });
  if (r.ok) return { resultado: "programado" };
  return { resultado: "omitido", detalle: r.omitido };
}

const enCurso = new Set<Promise<unknown>>();

/**
 * Gancho del núcleo de la Agenda: una o más tareas se crearon, movieron o cerraron. No espera ni lanza (los errores van
 * al log). En una petición de Next, `after()` mantiene viva la función hasta que termine.
 */
export function alCambiarTareas(store: PortalStore, ids: (number | null | undefined)[], deps: ProgDeps = {}): void {
  if (!programadosActivos()) return;
  const env = deps.env ?? (process.env as Env);
  // sin correo configurado no hay nada que programar ni cancelar (el simulador borra RESEND_API_KEY)
  if (!avisosEmailStatus(env).ready) return;
  const uniq = [...new Set(ids.filter((x): x is number => typeof x === "number"))];
  if (!uniq.length) return;
  const log = deps.log ?? ((m: string) => console.warn(m));
  const p = (async () => {
    for (const id of uniq) await sincronizarProgramado(store, id, { ...deps, env, log }).catch((err: unknown) => log(`avisos: correo programado de la tarea ${id}: ${(err as Error).message}`));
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
