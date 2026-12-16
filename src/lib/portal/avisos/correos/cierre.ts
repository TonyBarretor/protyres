/**
 * Corrida S, punto 2 — "¿Cómo te fue hoy?": el correo de cierre de cada vendedor (segunda tarea diaria de Vercel,
 * /api/cron/cierre, `0 23 * * *` = 18:00 de Lima; en Hobby sale con un desfase de hasta 59 minutos: entre las 18:00 y las
 * 18:59).
 *
 * Lista solo las tareas de HOY que quedaron sin registrar y cuya hora ya pasó (una llamada a las 19:30 todavía no se
 * pregunta), con la pregunta directa ("¿Fuiste a visitar a Prisma?", "¿Llamaste a Zbuss?") y los botones de un toque. Lo
 * atrasado de días anteriores no entra (eso lo trae "Tu día"). Si registró todo, no se envía; con la preferencia
 * `cierreSiTodoHecho`, una línea con lo hecho en el día.
 *
 * Hora del cierre (`avisos.horaCierre`): la tarea de Vercel tiene hora fija; el cron siempre envía al correr. Un
 * disparador más frecuente (el de avisos cada 5 minutos, si está instalado) puede llamar a runCierre con
 * `respetarHora: true`, que solo envía desde horaCierre (la dedupeKey del día evita duplicados con el cron).
 */
import { portalBaseUrl } from "../../auth/tokens";
import { loadAgenda, type AgendaData } from "../../agenda/load";
import type { AgendaTask } from "../../agenda/select";
import type { Contact, PortalUser } from "../../store/types";
import { formatLimaDay, limaDateKey, limaStartOfDay } from "../../ui/time";
import { avisosGenerales, esDiaSinAvisos, limaMinutes, prefsDe } from "../prefs";
import { enviar, destinatariosAgenda, nuevoReporte, type CorreoAviso, type CorreoJobDeps, type CorreoJobReport, type Env } from "./comun";
import { botonAncho, COLOR, documento, esc, parrafo, plural, primerNombre } from "./plantilla";
import { contactosDeTareas, contarFrase, empresaCorta, preguntaDe, renderTarea } from "./tareas";

const MAX_TAREAS = 15;

export interface CierreInput {
  user: Pick<PortalUser, "id" | "nombre">;
  agenda: AgendaData;
  now: Date;
  env: Env;
  horas: number;
  cierreSiTodoHecho: boolean;
  contactos?: Map<number, Contact[]>;
}

/** Pendientes de hoy (Lima) cuya hora ya pasó (las sin hora, todas): primero las con hora, por hora; luego las sin hora. */
export function sinRegistrarHoy(agenda: AgendaData, now: Date): AgendaTask[] {
  const hoy = limaDateKey(now);
  return agenda.pendientes
    .filter((t) => limaDateKey(t.dueAt) === hoy && (!t.conHora || t.dueAt.getTime() <= now.getTime()))
    .sort((a, b) => Number(!a.conHora) - Number(!b.conHora) || a.dueAt.getTime() - b.dueAt.getTime() || a.key.localeCompare(b.key));
}

/** Cerradas hoy (hechas o no realizadas). */
export function registradasHoy(agenda: AgendaData, now: Date): AgendaTask[] {
  const desde = limaStartOfDay(now).getTime();
  return agenda.hechas.filter((t) => t.doneAt !== null && t.doneAt.getTime() >= desde);
}

export function construirCierre(i: CierreInput): CorreoAviso | null {
  const { agenda, now, env } = i;
  const base = portalBaseUrl(env);
  const agendaUrl = `${base}/portal/agenda`;
  const faltan = sinRegistrarHoy(agenda, now);
  const hechas = registradasHoy(agenda, now);
  const nombre = primerNombre(i.user.nombre);
  const pie = `Te llega porque tienes activo el correo de cierre; cámbialo en <a href="${esc(`${base}/portal/avisos`)}" style="color:${COLOR.muted}">Avisos</a>.`;

  if (!faltan.length) {
    if (!i.cierreSiTodoHecho || !hechas.length) return null;
    const subject = `Tu día: ${plural(hechas.length, "registrada", "registradas")}`;
    const linea = `Hoy registraste ${hechas.length}: ${contarFrase(hechas)}. ¡Gracias, ${nombre}!`;
    return {
      subject,
      html: documento({ asunto: subject, preheader: linea, saludo: `Buen trabajo, ${nombre}`, subtitulo: formatLimaDay(now), cuerpo: [parrafo(esc(linea)), botonAncho(agendaUrl, "Ver mañana en mi Agenda")].join("\n"), pie }),
      text: [linea, "", `Mi Agenda: ${agendaUrl}`].join("\n"),
      push: { title: subject, body: linea.slice(0, 160), url: "/portal/agenda", tag: "cierre" },
      taskKeys: [],
    };
  }

  const subject = `¿Cómo te fue hoy? ${faltan.length} sin registrar`;
  const o = { userId: i.user.id, now, horas: i.horas, env, contactos: i.contactos };
  const intro = `Te ${faltan.length === 1 ? "queda una tarea" : `quedan ${faltan.length} tareas`} de hoy sin registrar. Un toque y listo.`;
  const html: string[] = [parrafo(esc(intro))];
  const text: string[] = [`¿Cómo te fue hoy, ${nombre}? · ${formatLimaDay(now)}`, "", intro, ""];
  const preguntas: string[] = [];
  for (const t of faltan.slice(0, MAX_TAREAS)) {
    const pregunta = preguntaDe(t, empresaCorta(t));
    preguntas.push(pregunta);
    const r = renderTarea(t, { ...o, pregunta });
    html.push(r.html);
    text.push(r.text);
  }
  if (faltan.length > MAX_TAREAS) {
    const mas = `…y ${faltan.length - MAX_TAREAS} más en tu Agenda.`;
    html.push(parrafo(esc(mas), { muted: true }));
    text.push(mas);
  }
  if (hechas.length) {
    const ya = `Ya registraste ${hechas.length} hoy: ${contarFrase(hechas)}.`;
    html.push(parrafo(esc(ya), { muted: true }));
    text.push("", ya);
  }
  html.push(botonAncho(agendaUrl, "Abrir mi Agenda"));
  text.push("", `Abrir mi Agenda: ${agendaUrl}`, "", `Cambia tus avisos en ${base}/portal/avisos`);
  return {
    subject,
    html: documento({ asunto: subject, preheader: preguntas.slice(0, 2).join(" "), saludo: `¿Cómo te fue hoy, ${nombre}?`, subtitulo: formatLimaDay(now), cuerpo: html.join("\n"), pie }),
    text: text.join("\n"),
    push: { title: "¿Cómo te fue hoy?", body: preguntas.slice(0, 3).join(" ").slice(0, 160), url: "/portal/agenda", tag: "cierre" },
    taskKeys: faltan.map((t) => t.key),
  };
}

export const cierreKey = (userId: number, now: Date): string => `cierre:${userId}:${limaDateKey(now)}`;

const hhmm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

export interface CierreReport extends CorreoJobReport {
  /** respetarHora y todavía no es horaCierre. */
  antesDeHora?: boolean;
}

export async function runCierre(deps: CorreoJobDeps & { respetarHora?: boolean }): Promise<CierreReport> {
  const { store, now } = deps;
  const report: CierreReport = nuevoReporte(deps.dryRun);
  const generales = await avisosGenerales(store);
  if (!generales.activo) return { ...report, apagado: true };
  if (deps.respetarHora && limaMinutes(now) < hhmm(generales.horaCierre)) return { ...report, antesDeHora: true };
  // el disparador cada 5 minutos llama hasta medianoche: quien ya recibió su cierre hoy (por correo o teléfono) se salta
  // sin volver a armar su Agenda (una sola lectura de reminder_sends por corrida)
  const yaEnviado = deps.dryRun ? new Set<number>() : new Set((await store.listReminderSends({ tipo: "cierre", dia: limaDateKey(now) })).map((r) => r.userId));
  for (const user of destinatariosAgenda(await store.listUsers())) {
    const base = { userId: user.id, nombre: user.nombre };
    if (yaEnviado.has(user.id)) {
      report.resultados.push({ ...base, status: "ya_enviado" });
      continue;
    }
    try {
      const prefs = await prefsDe(store, user.id, generales);
      if (esDiaSinAvisos(prefs, now)) {
        report.resultados.push({ ...base, status: "dia_sin_avisos" });
        continue;
      }
      if (!prefs.correoCierre && !prefs.push.comoTeFue) {
        report.resultados.push({ ...base, status: "apagado_usuario" });
        continue;
      }
      const agenda = await loadAgenda(store, user, { now, sugerencias: false });
      const faltan = sinRegistrarHoy(agenda, now);
      const c = construirCierre({ user, agenda, now, env: deps.env, horas: generales.enlaceHoras, cierreSiTodoHecho: prefs.cierreSiTodoHecho, contactos: faltan.length ? await contactosDeTareas(store, faltan) : undefined });
      if (!c) {
        report.resultados.push({ ...base, status: "sin_nada" });
        continue;
      }
      await enviar(deps, report, user, "cierre", cierreKey(user.id, now), c, { generales, prefs });
    } catch (err) {
      deps.log(`cierre: ${user.nombre}: ${(err as Error).message}`);
      report.resultados.push({ ...base, status: "error", error: (err as Error).message });
    }
  }
  return report;
}
