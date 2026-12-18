/**
 * Corrida U — respaldo por correo de un aviso del teléfono que no consta como mostrado. Un 201 del servicio de push solo
 * dice que lo aceptó (caso real del 17/12: hubo envío y en el iPhone no apareció nada). Si a los RESPALDO_MIN minutos el
 * service worker no confirmó "mostrado" (avisos/mostrado.ts), sale el mismo aviso por correo, una vez (dedupeKey
 * `<aviso>:correo`, la misma que usaría notifyUser), y la fila del push queda con el motivo:
 *   - "respaldo_correo": salió (o ya había salido) el correo;
 *   - "sin_correo": el usuario no tiene correo cargado ("Últimos avisos" dice "sin correo de respaldo" y "Avisos" lo pide);
 *   - "respaldo_innecesario": la tarea ya se registró, se movió o ya pasó su hora (el "¿Cómo te fue?" la cubre).
 * Solo para los avisos ligados a una tarea (a la hora y "¿Cómo te fue?"); lo corre el disparador en cada ciclo.
 */
import type { PortalStore, ReminderSend } from "../../store/types";
import type { AvisosConfig } from "../config";
import { notifyUser } from "../notify";
import { avisosGenerales } from "../prefs";
import { avisoComoTeFue, avisoTareaConHora, tareaDeAccion } from "./textos";

type Env = Record<string, string | undefined>;

/** Minutos sin confirmación antes del respaldo por correo. */
export const RESPALDO_MIN = 3;
/** Avisos más viejos que esto ya no se respaldan. */
export const RESPALDO_MAX_MIN = 60;
export const TIPOS_CON_RESPALDO = ["tarea_con_hora", "como_te_fue"] as const;

export interface RespaldoDeps {
  now?: Date;
  env?: Env;
  log?: (m: string) => void;
  generales?: AvisosConfig;
}

const sinSufijo = (k: string) => k.replace(/:push$/, "");

export async function respaldoSinMostrar(store: PortalStore, deps: RespaldoDeps = {}): Promise<{ revisados: number; correos: number; sinCorreo: number }> {
  const now = deps.now ?? new Date();
  const env = deps.env ?? (process.env as Env);
  const log = deps.log ?? (() => undefined);
  const out = { revisados: 0, correos: 0, sinCorreo: 0 };
  const rows = await store.listReminderSends({ canal: "push", estado: "enviado", tipos: [...TIPOS_CON_RESPALDO], desde: new Date(now.getTime() - RESPALDO_MAX_MIN * 60_000) });
  const pendientes = rows.filter((r) => !r.mostradoAt && !r.abiertoAt && !r.motivo && now.getTime() - r.createdAt.getTime() >= RESPALDO_MIN * 60_000);
  if (!pendientes.length) return out;
  const gen = deps.generales ?? (await avisosGenerales(store));
  for (const r of pendientes) {
    out.revisados++;
    const motivo = await respaldar(store, r, { now, env, log, gen });
    if (motivo === "respaldo_correo") out.correos++;
    if (motivo === "sin_correo") out.sinCorreo++;
    if (motivo) await store.updateReminderSend(r.id, { motivo });
  }
  return out;
}

async function respaldar(store: PortalStore, r: ReminderSend, o: { now: Date; env: Env; log: (m: string) => void; gen: AvisosConfig }): Promise<string | null> {
  const base = sinSufijo(r.dedupeKey);
  if (await store.getReminderSendByKey(`${base}:correo`)) return "respaldo_correo";
  const a = r.actionId !== null ? await store.getNextAction(r.actionId) : null;
  // la tarea ya se registró o se movió (el aviso era para otra hora): ya no hace falta
  if (!a || a.estado !== "pendiente" || !a.conHora || !base.includes(a.dueAt.toISOString())) return "respaldo_innecesario";
  const user = await store.getUser(r.userId);
  if (!user || !user.activo) return "respaldo_innecesario";
  if (!(user.email ?? "").trim()) return "sin_correo";
  const tarea = await tareaDeAccion(store, a);
  const comun = { userId: user.id, now: o.now, env: o.env, horas: o.gen.enlaceHoras, dedupeKey: base };
  let datos;
  if (r.tipo === "tarea_con_hora") {
    const falta = a.dueAt.getTime() - o.now.getTime();
    if (falta <= 0) return "respaldo_innecesario"; // "¿Cómo te fue?" lo cubre
    datos = avisoTareaConHora(tarea, { ...comun, minutos: Math.max(1, Math.round(falta / 60_000)) });
  } else datos = avisoComoTeFue(tarea, comun);
  const res = await notifyUser(store, user, r.tipo as (typeof TIPOS_CON_RESPALDO)[number], { ...datos, push: null }, { now: o.now, env: o.env, log: o.log, generales: o.gen });
  if (res.ok || res.omitido === "ya_enviado") return "respaldo_correo";
  if (res.omitido === "sin_canal") return "sin_correo";
  o.log(`avisos: respaldo por correo de ${user.nombre} no salió (${res.omitido})`);
  return null; // fuera de horario, tope…: se vuelve a intentar en el siguiente ciclo mientras dure la ventana
}
