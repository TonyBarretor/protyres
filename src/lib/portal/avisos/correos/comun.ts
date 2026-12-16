/**
 * Corrida S — lo común a los correos de la Agenda: el informe de cada corrida (sale tal cual en la respuesta del cron),
 * quién los recibe y el envío por notifyUser (preferencias, domingo, tope diario, interruptor y registro en
 * reminder_sends).
 */
import type { PortalStore, PortalUser } from "../../store/types";
import type { AvisoTipo, AvisosConfig, AvisosPrefs } from "../config";
import { notifyUser, type NotifyResult, type PushPayload } from "../notify";

export type Env = Record<string, string | undefined>;

export interface CorreoJobDeps {
  store: PortalStore;
  now: Date;
  dryRun: boolean;
  env: Env;
  log: (msg: string) => void;
}

/** Un correo armado, listo para notifyUser. */
export interface CorreoAviso {
  subject: string;
  html: string;
  text: string;
  /** Versión corta para la notificación del teléfono (mismo aviso, misma dedupeKey). */
  push: PushPayload;
  taskKeys: string[];
}

export type CorreoStatus = "enviado" | "simulado" | "sin_nada" | "apagado_usuario" | "dia_sin_avisos" | "tope" | "ya_enviado" | "sin_canal" | "error" | (string & {});

export interface CorreoResultado {
  userId: number;
  nombre: string;
  status: CorreoStatus;
  asunto?: string;
  canales?: string[];
  error?: string;
}

export interface CorreoJobReport {
  enviados: number;
  dryRun: boolean;
  /** Interruptor general apagado: no se miró a nadie. */
  apagado?: boolean;
  resultados: CorreoResultado[];
}

export const nuevoReporte = (dryRun: boolean): CorreoJobReport => ({ enviados: 0, dryRun, resultados: [] });

/** Vendedores (y supervisor y administrador, que también agendan): activos. Los técnicos no tienen Agenda de ventas. */
export function destinatariosAgenda(users: PortalUser[]): PortalUser[] {
  return users.filter((u) => u.activo && (u.rol === "vendedor" || u.rol === "supervisor" || u.rol === "admin"));
}

/** Supervisor y administrador activos (correo semanal). */
export function destinatariosSemanal(users: PortalUser[]): PortalUser[] {
  return users.filter((u) => u.activo && (u.rol === "supervisor" || u.rol === "admin"));
}

/** Usuarios activos sin correo: no reciben los correos de la Agenda (les queda el resumen por WhatsApp). */
export async function usuariosSinCorreo(store: Pick<PortalStore, "listUsers">): Promise<PortalUser[]> {
  return (await store.listUsers()).filter((u) => u.activo && u.rol !== "tecnico" && !(u.email ?? "").trim());
}

/** Envía con notifyUser y anota el resultado en el informe. */
export async function enviar(
  deps: CorreoJobDeps,
  report: CorreoJobReport,
  user: PortalUser,
  tipo: AvisoTipo,
  dedupeKey: string,
  c: CorreoAviso,
  ctx: { generales: AvisosConfig; prefs: AvisosPrefs },
): Promise<NotifyResult> {
  const r = await notifyUser(
    deps.store,
    user,
    tipo,
    { dedupeKey, taskKeys: c.taskKeys, correo: { subject: c.subject, html: c.html, text: c.text }, push: c.push, ignorarHorario: true },
    { now: deps.now, env: deps.env, log: deps.log, dryRun: deps.dryRun, generales: ctx.generales, prefs: ctx.prefs },
  );
  const base = { userId: user.id, nombre: user.nombre, asunto: c.subject };
  if (r.ok) {
    const fallo = r.sends.find((s) => s.estado === "error");
    if (r.dryRun) report.resultados.push({ ...base, status: "simulado", canales: r.canales });
    else {
      report.enviados++;
      report.resultados.push({ ...base, status: "enviado", canales: r.canales });
    }
    if (fallo) deps.log(`${tipo}: ${user.nombre}: ${fallo.error ?? "error"}`);
  } else {
    const err = r.sends?.find((s) => s.estado === "error");
    report.resultados.push({ ...base, status: err ? "error" : r.omitido, ...(err?.error ? { error: err.error } : {}) });
  }
  return r;
}
