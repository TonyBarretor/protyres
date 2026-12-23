/**
 * Corrida S, parte 4 — disparador de avisos: lo que vence en los próximos minutos, por notifyUser (teléfono si hay; si
 * no, correo corto). Lo llaman:
 *   - /api/cron/avisos cada 5 minutos (pg_cron + pg_net de Supabase: `npm run portal:avisos-cron`);
 *   - "al usar" (avisosAlUsar): cuando alguien abre la Agenda o le escribe al bot, a lo más una vez por minuto por
 *     instancia, sin bloquear la respuesta. Sin el pg_cron instalado esto (y el cron diario) es lo único que dispara:
 *     degradación honesta, dicha en "Avisos".
 *
 * Qué avisa (cada tipo se apaga en "Avisos"; horario 7:00–20:00 de Lima, día sin avisos y tope diario: notifyUser):
 *   - tarea con hora: si ahora ∈ [hora − minutosAntes, hora) (visitas: minutosAntesVisita). Pasada la hora ya no (un
 *     aviso "en 10 minutos" tarde no sirve). Si la tarea ya tiene su correo programado para esa hora, no se repite.
 *   - "¿Cómo te fue?": una visita o llamada con hora que sigue sin registrar 15 min después de la hora (visitas 60), el
 *     mismo día de Lima. Una vez.
 *   - atrasadas: desde las 9:00, en UNA notificación, solo los días que toca (avisos.vencidasDias / vencidasCadaDias: el
 *     día 1, el 3 y luego una vez por semana) y nunca si ese día ya salió "Tu día", que las incluye (corrida U).
 *   - respuesta nueva de encuesta (survey/seen.ts: las no vistas del alcance del usuario) de las últimas 24 h.
 * Tolera disparos irregulares (cada 5 min, cada 15 o solo al usar): la ventana se mira contra `now` y cada aviso tiene
 * su dedupeKey (reminder_sends), así dos corridas seguidas o a la vez avisan una sola vez.
 *
 * Corrida U: una tarea agendada cuando ya era la hora (marca `tarde:` de avisoAlAgendar) recibe su "¿Cómo te fue?" en
 * el siguiente ciclo, sea del tipo que sea; lo que no sale queda anotado con su motivo ("Últimos avisos"); y cada ciclo
 * manda el respaldo por correo de los avisos del teléfono sin confirmar a los 3 minutos (respaldo.ts).
 *
 * Corrida T (parte D): cada corrida revisa también los procesos en pausa del bot por vencer (bot/pausa-vence.ts, con su
 * horario 8:00–20:00 y su propia marca idempotente); así el cron diario, el de cada 5 minutos y "al usar" (Agenda y
 * webhook) son sus disparos.
 *
 * Reloj inyectado (`now`) en todo: las pruebas lo fijan.
 */
import { loadAgenda } from "../../agenda/load";
import { revisarPausas, type RevisarResumen } from "../../bot/pausa-vence";
import type { PortalStore, PortalUser } from "../../store/types";
import { unseenSurveyResponses } from "../../survey/seen";
import { limaDateKey } from "../../ui/time";
import type { AvisosConfig, AvisoTipo } from "../config";
import { notifyUser, type AvisoDatos, type NotifyResult } from "../notify";
import { avisosGenerales, dentroDeHorario, esDiaSinAvisos, limaMinutes, prefsDe } from "../prefs";
import { claveTarde, cubiertoPorProgramado, minutosAntesDe, reconciliarProgramados } from "./programados";
import { respaldoSinMostrar } from "./respaldo";
import { avisoComoTeFue, avisoEncuesta, avisoTareaConHora, avisoVencidas } from "./textos";

type Env = Record<string, string | undefined>;

/** Minutos después de la hora para preguntar "¿Cómo te fue?". */
export const COMO_TE_FUE_MIN: Record<string, number> = { llamar: 15, visita: 60 };
/** Las atrasadas se avisan desde esta hora (Lima): después del correo "Tu día" de las 8:00. */
export const VENCIDAS_DESDE_MIN = 9 * 60;
/** Respuestas de encuesta más viejas que esto no se avisan (si el disparador estuvo parado). */
export const ENCUESTA_MAX_HORAS = 24;
/** Avisos por usuario en una corrida (si se juntaron muchos, el resto sale en la siguiente). */
export const MAX_POR_CORRIDA = 4;

const ROLES = new Set(["vendedor", "supervisor", "admin"]);

export interface DisparadorDeps {
  now?: Date;
  env?: Env;
  log?: (m: string) => void;
  dryRun?: boolean;
  /** "cron": /api/cron/avisos (queda anotado para "Avisos"); "uso": al abrir la Agenda o escribir al bot. */
  origen?: "cron" | "uso";
  /** Solo estos usuarios (pruebas). */
  userIds?: number[];
}

export interface AvisoHecho {
  userId: number;
  tipo: AvisoTipo;
  dedupeKey: string;
  canales: string[];
}

export interface DisparadorResumen {
  ok: true;
  at: string;
  origen: "cron" | "uso";
  apagado?: true;
  fueraDeHorario?: true;
  usuarios: number;
  avisos: AvisoHecho[];
  omitidos: Record<string, number>;
  programados?: { revisadas: number; cambios: Record<string, number> };
  respaldo?: { revisados: number; correos: number; sinCorreo: number };
  /** Corrida T (parte D): procesos en pausa por vencer. */
  pausas?: RevisarResumen;
  errores: string[];
}

// ── estado: cuándo corrió el disparador por última vez (para "Avisos" y para no duplicar trabajo al usar) ──

export const ESTADO_KEY = "avisos:disparador";

export interface EstadoDisparador {
  /** Última corrida desde /api/cron/avisos. */
  cron: Date | null;
  /** ¿El de cada 5 minutos está funcionando? (corrió hace menos de 20 min). */
  instalado: boolean;
}

export async function estadoDisparador(store: Pick<PortalStore, "getPortalSetting">, now: Date = new Date()): Promise<EstadoDisparador> {
  const s = await store.getPortalSetting(ESTADO_KEY).catch(() => null);
  const v = s?.value as { cron?: unknown } | undefined;
  const cron = typeof v?.cron === "string" && !Number.isNaN(Date.parse(v.cron)) ? new Date(v.cron) : null;
  return { cron, instalado: !!cron && now.getTime() - cron.getTime() < 20 * 60_000 };
}

// ── la corrida ──

export async function correrDisparador(store: PortalStore, deps: DisparadorDeps = {}): Promise<DisparadorResumen> {
  const now = deps.now ?? new Date();
  const env = deps.env ?? (process.env as Env);
  const log = deps.log ?? (() => undefined);
  const origen = deps.origen ?? "cron";
  const out: DisparadorResumen = { ok: true, at: now.toISOString(), origen, usuarios: 0, avisos: [], omitidos: {}, errores: [] };
  if (origen === "cron" && !deps.dryRun) await store.setPortalSetting(ESTADO_KEY, { cron: now.toISOString() }, null, now).catch((err: unknown) => log(`avisos: no anoté la corrida: ${(err as Error).message}`));
  // corrida T (parte D): antes del interruptor de avisos (nada se descarta sin intentar avisar; el teléfono y el correo sí lo miran)
  out.pausas = await revisarPausas(store, { now, env, log, dryRun: deps.dryRun, userIds: deps.userIds }).catch((err: unknown) => (out.errores.push(`pausas: ${(err as Error).message}`), undefined));
  const gen = await avisosGenerales(store);
  if (!gen.activo) return { ...out, apagado: true };
  // correos programados de respaldo: cualquier hora (programar para mañana a las 8 se hace hoy)
  if (!deps.dryRun) out.programados = await reconciliarProgramados(store, { now, env, log, generales: gen }).catch((err: unknown) => (out.errores.push(`programados: ${(err as Error).message}`), undefined));
  if (!dentroDeHorario(gen, now)) return { ...out, fueraDeHorario: true };
  // corrida U: avisos del teléfono sin confirmar a los 3 minutos → correo de respaldo (o "sin correo de respaldo")
  if (!deps.dryRun) out.respaldo = await respaldoSinMostrar(store, { now, env, log, generales: gen }).catch((err: unknown) => (out.errores.push(`respaldo: ${(err as Error).message}`), undefined));

  const users = (await store.listUsers()).filter((u) => u.activo && ROLES.has(u.rol) && (!deps.userIds || deps.userIds.includes(u.id)));
  for (const u of users) {
    try {
      out.usuarios++;
      await avisarUsuario(store, u, { now, env, log, dryRun: !!deps.dryRun, gen, out });
    } catch (err) {
      out.errores.push(`${u.nombre}: ${(err as Error).message}`);
      log(`avisos: ${u.nombre}: ${(err as Error).message}`);
    }
  }
  return out;
}

interface Ctx {
  now: Date;
  env: Env;
  log: (m: string) => void;
  dryRun: boolean;
  gen: Awaited<ReturnType<typeof avisosGenerales>>;
  out: DisparadorResumen;
}

async function avisarUsuario(store: PortalStore, user: PortalUser, ctx: Ctx): Promise<void> {
  const { now, env, gen, out } = ctx;
  const prefs = await prefsDe(store, user.id, gen);
  if (esDiaSinAvisos(prefs, now)) return;
  let n = 0;
  const avisar = async (tipo: AvisoTipo, datos: AvisoDatos): Promise<NotifyResult | null> => {
    if (n >= MAX_POR_CORRIDA) return null;
    const r = await notifyUser(store, user, tipo, datos, { now, env, log: ctx.log, dryRun: ctx.dryRun, generales: gen, prefs, registrar: true });
    if (r.ok) {
      n++;
      out.avisos.push({ userId: user.id, tipo, dedupeKey: datos.dedupeKey, canales: r.canales });
    } else out.omitidos[r.omitido] = (out.omitidos[r.omitido] ?? 0) + 1;
    return r;
  };

  const p = prefs.push;
  const needAgenda = p.tareaConHora || p.comoTeFue || p.vencidas;
  if (needAgenda) {
    const data = await loadAgenda(store, user, { now, sugerencias: false });
    const t0 = now.getTime();
    for (const t of data.pendientes) {
      if (t.estado !== "pendiente" || !t.conHora) continue;
      const due = t.dueAt.getTime();
      const iso = t.dueAt.toISOString();
      const base = { key: t.key, actionId: t.actionId, tipo: t.tipo, titulo: t.titulo, razonSocial: t.razonSocial, nota: t.nota, dueAt: t.dueAt, conHora: t.conHora };
      const antes = minutosAntesDe(gen, t.tipo);
      if (p.tareaConHora && t0 >= due - antes * 60_000 && t0 < due) {
        if (await cubiertoPorProgramado(store, t.actionId, new Date(due - antes * 60_000))) {
          out.omitidos.programado = (out.omitidos.programado ?? 0) + 1;
          continue;
        }
        const minutos = Math.max(1, Math.round((due - t0) / 60_000));
        await avisar("tarea_con_hora", avisoTareaConHora(base, { userId: user.id, minutos, now, env, horas: gen.enlaceHoras, dedupeKey: `hora:${t.key}:${iso}` }));
        continue;
      }
      // corrida U: agendada cuando ya era la hora → "¿Cómo te fue?" ya, para cualquier tipo
      const mismoDia = limaDateKey(now) === limaDateKey(t.dueAt);
      const tarde = p.comoTeFue && mismoDia && t0 >= due && t.actionId !== null && !!(await store.getReminderSendByKey(claveTarde(t.actionId, t.dueAt)));
      const despues = tarde ? 0 : COMO_TE_FUE_MIN[t.tipo];
      if (p.comoTeFue && despues !== undefined && t0 >= due + despues * 60_000 && mismoDia) {
        await avisar("como_te_fue", avisoComoTeFue(base, { userId: user.id, now, env, horas: gen.enlaceHoras, dedupeKey: `ctf:${t.key}:${iso}` }));
      }
    }
    if (p.vencidas && limaMinutes(now) >= VENCIDAS_DESDE_MIN) {
      const atr = data.atrasadas.filter((t) => t.estado === "pendiente" && t.diasAtraso >= 1);
      if (atr.some((t) => tocaAvisoAtraso(t.diasAtraso, gen))) {
        if (await salioTuDia(store, user.id, now)) out.omitidos.incluida_en_tu_dia = (out.omitidos.incluida_en_tu_dia ?? 0) + 1;
        else await avisar("vencidas", avisoVencidas(atr, { env, dedupeKey: `vencidas:${user.id}:${limaDateKey(now)}` }));
      }
    }
  }

  if (p.encuesta) {
    const { items } = await unseenSurveyResponses(store, user, { now });
    const desde = now.getTime() - ENCUESTA_MAX_HORAS * 3600_000;
    for (const i of items.filter((x) => x.at.getTime() >= desde).slice(0, 3)) {
      await avisar("encuesta", avisoEncuesta(i, { env, dedupeKey: `encuesta:${user.id}:${i.kind}:${i.responseId}` }));
    }
  }
}

/**
 * ¿Toca avisar una atrasada con `dias` de atraso? El día 1 y el 3 (vencidasDias) y, después del último, cada
 * `vencidasCadaDias` días contados desde el atraso (7, 14, 21…).
 */
export function tocaAvisoAtraso(dias: number, gen: Pick<AvisosConfig, "vencidasDias" | "vencidasCadaDias">): boolean {
  if (dias < 1) return false;
  if (gen.vencidasDias.includes(dias)) return true;
  const ultimo = gen.vencidasDias.length ? Math.max(...gen.vencidasDias) : 0;
  return gen.vencidasCadaDias > 0 && dias > ultimo && dias % gen.vencidasCadaDias === 0;
}

/** ¿Ese día (Lima) ya le salió "Tu día" por algún canal? */
async function salioTuDia(store: PortalStore, userId: number, now: Date): Promise<boolean> {
  const rows = await store.listReminderSends({ userId, tipo: "tu_dia", dia: limaDateKey(now), estados: ["enviado", "simulado"] });
  return rows.length > 0;
}

// ── "al usar": el portal o el bot disparan el mismo núcleo, barato y sin bloquear ──

export const AL_USAR_MIN_MS = 60_000;

let ultimoAlUsar = Number.NEGATIVE_INFINITY;
let alUsarEnCurso = false;

/** Pruebas: vuelve a cero el freno de "al usar". */
export function __resetAlUsar(): void {
  ultimoAlUsar = Number.NEGATIVE_INFINITY;
  alUsarEnCurso = false;
}

/**
 * Lanza `run` si no corrió hace menos de `minMs` (por instancia) ni está corriendo. Devuelve la promesa (para after())
 * o null si lo frenó. Nunca lanza.
 */
export function dispararAlUsar(run: () => Promise<unknown>, opts: { clock?: () => number; minMs?: number } = {}): Promise<void> | null {
  const t = (opts.clock ?? Date.now)();
  if (alUsarEnCurso || t - ultimoAlUsar < (opts.minMs ?? AL_USAR_MIN_MS)) return null;
  ultimoAlUsar = t;
  alUsarEnCurso = true;
  return (async () => {
    try {
      await run();
    } catch (err) {
      console.warn(`[avisos] disparo al usar: ${(err as Error).message}`);
    } finally {
      alUsarEnCurso = false;
    }
  })();
}

/**
 * El disparo al usar del portal y del bot. Si el de cada 5 minutos está funcionando, no hace nada más que leer su estado.
 * AVISOS_AL_USAR=0 lo apaga (y no corre con VITEST en el entorno).
 */
export function avisosAlUsar(getStore: () => Promise<PortalStore>, opts: { env?: Env; clock?: () => number } = {}): Promise<void> | null {
  const env = opts.env ?? (process.env as Env);
  // en las pruebas de otras pantallas no corre (no suma consultas a sus presupuestos); las del disparador pasan su env
  if (env.AVISOS_AL_USAR === "0" || env.VITEST) return null;
  return dispararAlUsar(
    async () => {
      const store = await getStore();
      const now = new Date((opts.clock ?? Date.now)());
      const { cron } = await estadoDisparador(store, now);
      if (cron && now.getTime() - cron.getTime() < 6 * 60_000) return;
      const r = await correrDisparador(store, { now, env, origen: "uso", log: (m) => console.warn(`[avisos] ${m}`) });
      if (r.avisos.length) console.log(`[avisos] al usar: ${r.avisos.length} avisos`);
      await store.flush();
    },
    { clock: opts.clock },
  );
}
