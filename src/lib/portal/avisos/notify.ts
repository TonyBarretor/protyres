/**
 * Corrida S — `notifyUser`: la única puerta para avisar a un usuario del portal (vendedor, supervisor, administrador;
 * nunca a clientes). Elige el canal:
 *   1. notificación del teléfono (Web Push) si el aviso la trae, hay un canal push registrado (avisos/push) y el usuario
 *      tiene un dispositivo activo;
 *   2. si no llegó por el teléfono (o el usuario pidió `tambienPorCorreo`), correo a users.email.
 * Nunca los dos para el mismo aviso salvo que el usuario lo pida. Sin WhatsApp proactivo (cuesta por mensaje; ver
 * PROGRESO.md, corrida S).
 *
 * Freno, en este orden: interruptor general (`avisos.activo`), día sin avisos del usuario (domingo por defecto), el
 * tipo apagado en sus preferencias, horario 7:00–20:00 de Lima (los correos de la mañana y del cierre salen por el cron
 * a su hora y no lo miran: `ignorarHorario`), y topes diarios (correos de Agenda y notificaciones).
 *
 * Idempotencia: cada aviso lleva una `dedupeKey` estable; se reserva en reminder_sends antes de enviar (insert … on
 * conflict do nothing), así dos corridas del disparador a la vez no avisan dos veces. Cada envío queda registrado (a
 * quién, cuándo, qué tareas, canal y resultado) para la medición del Tablero.
 *
 * Corrida U (diagnóstico, "Últimos avisos"): cada push lleva su confirmación firmada (`ack`, avisos/mostrado.ts) y su
 * fila guarda el código del servicio de push (provider_status). Con `registrar` (disparador y aviso al agendar), lo que
 * no salió queda anotado con su motivo (estado "omitido", una vez por aviso y motivo). Si el teléfono falló y no hay
 * correo, la fila del push dice "sin_correo" (sin correo de respaldo) en vez de callar.
 */
import type { PortalStore, PortalUser, ReminderCanal, ReminderSend } from "../store/types";
import { limaDateKey, limaStartOfDay } from "../ui/time";
import { TIPOS_CON_TOPE_CORREO, type AvisoTipo, type AvisosConfig, type AvisosPrefs } from "./config";
import { sendAvisoEmail, type AvisoEmail } from "./email";
import { firmarAckSeguro } from "./mostrado";
import { avisosGenerales, dentroDeHorario, esDiaSinAvisos, prefsDe } from "./prefs";

type Env = Record<string, string | undefined>;

/** Contenido de la notificación del teléfono. Sin costos, márgenes ni datos sensibles (se ve en la pantalla bloqueada). */
export interface PushPayload {
  title: string;
  body: string;
  /** Al tocarla (relativa al portal: "/portal/agenda?tarea=na:55"). */
  url: string;
  /** Agrupa/reemplaza notificaciones del mismo asunto. */
  tag?: string;
  /** Botones (Android; iOS no los muestra: la pantalla que se abre los repite). */
  actions?: { action: string; title: string }[];
  /** Corrida U: confirmación firmada que el service worker devuelve al mostrarla (la pone notifyUser). */
  ack?: string;
}

export interface AvisoDatos {
  /** Estable por aviso: "tu_dia:12:2026-12-16", "hora:na:55:2026-12-16T15:00:00.000Z". */
  dedupeKey: string;
  taskKeys?: string[];
  actionId?: number | null;
  push?: PushPayload | null;
  correo?: Omit<AvisoEmail, "to"> | null;
  /** Correo de la mañana / cierre / semanal: salen a su hora desde el cron; no se aplica el horario. */
  ignorarHorario?: boolean;
}

export interface PushChannel {
  /** ¿Hay claves (VAPID) para enviar? */
  available(env: Env): boolean;
  /** Envía a los dispositivos del usuario; devuelve si llegó a alguno (las suscripciones 404/410 se borran dentro). */
  send(store: PortalStore, user: Pick<PortalUser, "id">, payload: PushPayload, env: Env): Promise<{ delivered: number; error?: string; status?: string }>;
}

/** undefined: nadie registró uno todavía → se carga el de Web Push (avisos/push/channel.ts) la primera vez que hace falta. */
let pushChannel: PushChannel | null | undefined;

/** El módulo de notificaciones del teléfono se registra aquí (avisos/push). null lo quita (pruebas). */
export function registerPushChannel(c: PushChannel | null): void {
  pushChannel = c;
}

export function getPushChannel(): PushChannel | null {
  return pushChannel ?? null;
}

/** El canal vigente: el registrado o, si nadie registró ninguno, el de Web Push (sin claves VAPID queda apagado). */
export async function canalPush(): Promise<PushChannel | null> {
  if (pushChannel === undefined) {
    const { webPushChannel } = await import("./push/channel");
    if (pushChannel === undefined) pushChannel = webPushChannel;
  }
  return pushChannel;
}

export type NotifyOmitido = "apagado" | "dia_sin_avisos" | "tipo_apagado" | "fuera_de_horario" | "tope" | "ya_enviado" | "sin_canal" | "usuario_inactivo";

export type NotifyResult =
  | { ok: true; canales: ReminderCanal[]; sends: ReminderSend[]; dryRun?: boolean }
  | { ok: false; omitido: NotifyOmitido; detalle?: string; sends?: ReminderSend[] };

export interface NotifyDeps {
  now?: Date;
  env?: Env;
  log?: (m: string) => void;
  /** true: no envía ni registra; dice qué haría. */
  dryRun?: boolean;
  /** Ya leídos en esta corrida (el cron los reutiliza entre usuarios). */
  generales?: AvisosConfig;
  prefs?: AvisosPrefs;
  /** Corrida U: anota lo que no salió y por qué (estado "omitido") para "Últimos avisos". */
  registrar?: boolean;
}

/** Motivos que se anotan cuando un aviso no sale (los demás: ya salió, usuario inactivo). */
const OMISIONES_ANOTADAS: readonly NotifyOmitido[] = ["apagado", "dia_sin_avisos", "tipo_apagado", "fuera_de_horario", "tope", "sin_canal"];

/** ¿El tipo está encendido en las preferencias? (los que no tienen interruptor propio, siempre). */
export function tipoEncendido(prefs: AvisosPrefs, tipo: AvisoTipo, canal: ReminderCanal): boolean {
  // corrida U: el aviso semanal de empresas sin contactar se apaga entero (teléfono y correo)
  if (tipo === "sin_contactar") return prefs.sinContactar;
  if (canal === "push") {
    const p = prefs.push;
    if (tipo === "tarea_con_hora") return p.tareaConHora;
    if (tipo === "como_te_fue") return p.comoTeFue;
    if (tipo === "vencidas") return p.vencidas;
    if (tipo === "tu_dia") return p.tuDia;
    if (tipo === "encuesta") return p.encuesta;
    return true;
  }
  if (tipo === "tu_dia") return prefs.correoManana;
  if (tipo === "cierre") return prefs.correoCierre;
  return true;
}

async function enviadosHoy(store: PortalStore, userId: number, canal: ReminderCanal, now: Date, tipos?: readonly string[]): Promise<number> {
  const rows = await store.listReminderSends({ userId, canal, desde: limaStartOfDay(now), estados: ["enviado", "programado"] });
  return tipos ? rows.filter((r) => tipos.includes(r.tipo)).length : rows.length;
}

export async function notifyUser(store: PortalStore, userOrId: number | PortalUser, tipo: AvisoTipo, datos: AvisoDatos, deps: NotifyDeps = {}): Promise<NotifyResult> {
  const r = await notifyInner(store, userOrId, tipo, datos, deps);
  if (r.ok || !deps.registrar || deps.dryRun || r.sends?.length || !OMISIONES_ANOTADAS.includes(r.omitido)) return r;
  const userId = typeof userOrId === "number" ? userOrId : userOrId.id;
  const now = deps.now ?? new Date();
  await store
    .claimReminderSend({
      userId,
      tipo,
      canal: datos.push ? "push" : "correo",
      dedupeKey: `${datos.dedupeKey}:omitido`,
      dia: limaDateKey(now),
      taskKeys: datos.taskKeys,
      actionId: datos.actionId ?? null,
      asunto: datos.push?.title ?? datos.correo?.subject ?? null,
      estado: "omitido",
      motivo: r.omitido,
      at: now,
    })
    .catch(() => null);
  return r;
}

async function notifyInner(store: PortalStore, userOrId: number | PortalUser, tipo: AvisoTipo, datos: AvisoDatos, deps: NotifyDeps): Promise<NotifyResult> {
  const now = deps.now ?? new Date();
  const env = deps.env ?? (process.env as Env);
  const log = deps.log ?? (() => undefined);
  const user = typeof userOrId === "number" ? await store.getUser(userOrId) : userOrId;
  if (!user || !user.activo) return { ok: false, omitido: "usuario_inactivo" };
  const gen = deps.generales ?? (await avisosGenerales(store));
  if (!gen.activo && tipo !== "prueba") return { ok: false, omitido: "apagado" };
  const prefs = deps.prefs ?? (await prefsDe(store, user.id, gen));
  if (tipo !== "prueba" && esDiaSinAvisos(prefs, now)) return { ok: false, omitido: "dia_sin_avisos" };
  if (!datos.ignorarHorario && tipo !== "prueba" && !dentroDeHorario(gen, now)) return { ok: false, omitido: "fuera_de_horario" };

  const dia = limaDateKey(now);
  const sends: ReminderSend[] = [];
  const canales: ReminderCanal[] = [];
  let pushOk = false;
  let omitido: NotifyOmitido = "sin_canal";

  // 1) teléfono
  const push = datos.push ? await canalPush() : null;
  if (datos.push && push && push.available(env) && tipoEncendido(prefs, tipo, "push")) {
    const subs = await store.listPushSubscriptions({ userId: user.id });
    if (subs.length) {
      if (tipo !== "prueba" && (await enviadosHoy(store, user.id, "push", now)) >= gen.topePushDia) omitido = "tope";
      else if (deps.dryRun) {
        pushOk = true;
        canales.push("push");
      } else {
        const claim = await store.claimReminderSend({ userId: user.id, tipo, canal: "push", dedupeKey: `${datos.dedupeKey}:push`, dia, taskKeys: datos.taskKeys, actionId: datos.actionId ?? null, asunto: datos.push.title, estado: "enviado", at: now });
        // ya se intentó este aviso por el teléfono (otra corrida): entonces ya se resolvió también su correo de respaldo
        if (!claim) return { ok: false, omitido: "ya_enviado" };
        else {
          const ack = firmarAckSeguro(claim.id, env);
          const r: { delivered: number; error?: string; status?: string } = await push
            // cada aviso con su propia etiqueta (su dedupeKey): con una etiqueta fija ("tu_dia", "tarea-na:5") uno nuevo
            // reemplaza en el teléfono al anterior y en iPhone puede no sonar ni verse (caso del 17/12)
            .send(store, user, { ...datos.push, tag: datos.dedupeKey, ...(ack ? { ack } : {}) }, env)
            .catch((err: unknown) => ({ delivered: 0, error: (err as Error).message }));
          const providerStatus = r.status ?? null;
          if (r.delivered > 0) {
            pushOk = true;
            canales.push("push");
            sends.push((providerStatus ? await store.updateReminderSend(claim.id, { providerStatus }) : null) ?? claim);
          } else {
            log(`avisos: no llegó al teléfono de ${user.nombre}: ${r.error ?? "sin dispositivos activos"}${providerStatus ? ` (${providerStatus})` : ""}`);
            sends.push((await store.updateReminderSend(claim.id, { estado: "error", error: r.error ?? "sin dispositivos activos", providerStatus })) ?? claim);
          }
        }
      }
    }
  }

  // 2) correo (si no llegó al teléfono, o si lo pidió además)
  if (datos.correo && (!pushOk || prefs.tambienPorCorreo) && tipoEncendido(prefs, tipo, "correo")) {
    const to = (user.email ?? "").trim();
    if (!to) {
      if (!pushOk) omitido = "sin_canal";
      // el teléfono falló y no hay correo: que el registro lo diga ("sin correo de respaldo")
      const fallido = sends.find((x) => x.canal === "push" && x.estado === "error");
      if (fallido && !deps.dryRun) sends[sends.indexOf(fallido)] = (await store.updateReminderSend(fallido.id, { motivo: "sin_correo" })) ?? fallido;
    } else if (tipo !== "prueba" && TIPOS_CON_TOPE_CORREO.includes(tipo) && (await enviadosHoy(store, user.id, "correo", now, TIPOS_CON_TOPE_CORREO)) >= gen.topeCorreosDia) {
      if (!pushOk) omitido = "tope";
    } else if (deps.dryRun) {
      canales.push("correo");
    } else {
      const claim = await store.claimReminderSend({
        userId: user.id,
        tipo,
        canal: "correo",
        dedupeKey: `${datos.dedupeKey}:correo`,
        dia,
        taskKeys: datos.taskKeys,
        actionId: datos.actionId ?? null,
        asunto: datos.correo.subject,
        estado: datos.correo.scheduledAt ? "programado" : "enviado",
        programadoPara: datos.correo.scheduledAt ?? null,
        at: now,
      });
      if (!claim) {
        if (!pushOk) omitido = "ya_enviado";
      } else {
        const r = await sendAvisoEmail({ ...datos.correo, to }, env);
        if (r.sent) {
          canales.push("correo");
          sends.push((await store.updateReminderSend(claim.id, { providerId: r.id ?? null })) ?? claim);
        } else {
          log(`avisos: no pude enviar el correo a ${user.nombre}: ${r.error ?? "?"}`);
          sends.push((await store.updateReminderSend(claim.id, { estado: "error", error: r.error ?? "no enviado" })) ?? claim);
        }
      }
    }
  } else if (!pushOk && datos.correo && !tipoEncendido(prefs, tipo, "correo")) omitido = "tipo_apagado";
  else if (!pushOk && !datos.correo && datos.push && !tipoEncendido(prefs, tipo, "push")) omitido = "tipo_apagado";

  if (canales.length) return { ok: true, canales, sends, ...(deps.dryRun ? { dryRun: true } : {}) };
  return { ok: false, omitido, sends };
}
