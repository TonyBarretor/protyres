/**
 * Corrida S, punto 1 — "Tu día": el correo de la mañana de cada vendedor (8:00 de Lima, en el cron diario; Vercel Hobby
 * lo corre con un desfase de hasta 59 minutos, entre las 8:00 y las 8:59).
 *
 * Asunto con los números ("Tu día: 3 llamadas, 1 visita, 2 atrasadas"; corrida U: con comas, como lo ve el teléfono). Cuerpo: primero lo atrasado (con cuántos días),
 * luego lo de hoy agrupado por tipo y por hora (el orden de la Agenda), una línea con lo de mañana y "Abrir mi Agenda".
 * Cada tarea con sus botones de un toque. Sin nada pendiente ni atrasado para hoy no se envía. Todo sale de loadAgenda
 * (mismas reglas que la pantalla Agenda); "Para avanzar" (sugerencias de sondeo) no entra.
 *
 * Se envía con notifyUser: si el usuario tiene el teléfono activo le llega la notificación (versión corta) y no el
 * correo, salvo que pida "también por correo".
 */
import { portalBaseUrl } from "../../auth/tokens";
import { loadAgenda, type AgendaData } from "../../agenda/load";
import type { AgendaTask } from "../../agenda/select";
import type { Contact, PortalUser } from "../../store/types";
import { addDays, formatLimaDay, formatLimaTime, limaDateKey, limaStartOfDay } from "../../ui/time";
import { avisosGenerales, esDiaSinAvisos, prefsDe } from "../prefs";
import { enviar, destinatariosAgenda, nuevoReporte, type CorreoAviso, type CorreoJobDeps, type CorreoJobReport, type Env } from "./comun";
import { botonAncho, COLOR, documento, esc, parrafo, plural, primerNombre, titulo } from "./plantilla";
import { contactosDeTareas, contarFrase, contarPorGrupo, empresaCorta, renderTarea } from "./tareas";
import { queHacer } from "../disparador/textos";

/** Tope de tareas por sección (el resto: "…y N más en tu Agenda"). */
const MAX_POR_SECCION = 12;

export interface TuDiaInput {
  user: Pick<PortalUser, "id" | "nombre">;
  agenda: AgendaData;
  now: Date;
  env: Env;
  /** Vigencia de los enlaces de un toque (horas). */
  horas: number;
  contactos?: Map<number, Contact[]>;
}

/** Las de hoy (pendientes, no atrasadas), en el orden de la Agenda: por grupo y, dentro, por hora. */
export function deHoy(agenda: AgendaData): AgendaTask[] {
  return agenda.hoy.grupos.flatMap((g) => g.tareas);
}

export function construirTuDia(i: TuDiaInput): CorreoAviso | null {
  const { agenda, now, env } = i;
  const atrasadas = agenda.hoy.atrasadas;
  const hoy = deHoy(agenda);
  if (!atrasadas.length && !hoy.length) return null;
  const base = portalBaseUrl(env);
  const agendaUrl = `${base}/portal/agenda`;
  const o = { userId: i.user.id, now, horas: i.horas, env, contactos: i.contactos };

  const partes = contarPorGrupo(hoy);
  const atr = atrasadas.length ? plural(atrasadas.length, "atrasada", "atrasadas") : "";
  const subject = `Tu día: ${[...partes, atr].filter(Boolean).join(", ")}`;

  const manana = limaDateKey(addDays(limaStartOfDay(now), 1));
  const deManana = agenda.semana.find((d) => d.day === manana)?.tareas ?? [];

  const html: string[] = [];
  const text: string[] = [`Buenos días, ${primerNombre(i.user.nombre)} · ${formatLimaDay(now)}`, ""];
  const resumen = [hoy.length ? `Para hoy: ${contarFrase(hoy)}.` : "Para hoy no tienes nada nuevo.", atrasadas.length ? `Atrasadas: ${atrasadas.length}.` : ""].filter(Boolean).join(" ");
  html.push(parrafo(esc(resumen)));
  text.push(resumen);

  const seccion = (nombre: string, tareas: AgendaTask[], atrasada: boolean, color?: string) => {
    html.push(titulo(`${nombre} (${tareas.length})`, color));
    text.push("", `${nombre.toUpperCase()} (${tareas.length})`);
    for (const t of tareas.slice(0, MAX_POR_SECCION)) {
      const r = renderTarea(t, { ...o, atrasada });
      html.push(r.html);
      text.push(r.text);
    }
    if (tareas.length > MAX_POR_SECCION) {
      const mas = `…y ${tareas.length - MAX_POR_SECCION} más en tu Agenda.`;
      html.push(parrafo(esc(mas), { muted: true }));
      text.push(mas);
    }
  };
  if (atrasadas.length) seccion("Atrasadas", atrasadas, true, COLOR.danger);
  for (const g of agenda.hoy.grupos) if (g.tareas.length) seccion(g.etiqueta, g.tareas, false);

  if (deManana.length) {
    const linea = `Mañana: ${contarFrase(deManana)}.`;
    html.push(parrafo(`<strong>${esc(linea)}</strong>`));
    text.push("", linea);
  }
  html.push(botonAncho(agendaUrl, "Abrir mi Agenda"));
  text.push("", `Abrir mi Agenda: ${agendaUrl}`);
  const pie = `Te llega porque tienes activo «Tu día» por correo; cámbialo en <a href="${esc(`${base}/portal/avisos`)}" style="color:${COLOR.muted}">Avisos</a>. Los botones registran sin iniciar sesión (te piden confirmar) y vencen en ${i.horas} horas.`;
  text.push("", `Cambia tus avisos en ${base}/portal/avisos`);

  const body = textoTelefono(atrasadas, hoy);
  return {
    subject,
    html: documento({ asunto: subject, preheader: resumen, saludo: `Buenos días, ${primerNombre(i.user.nombre)}`, subtitulo: formatLimaDay(now), cuerpo: html.join("\n"), pie }),
    text: text.join("\n"),
    push: { title: subject, body, url: "/portal/agenda", tag: "tu_dia" },
    taskKeys: [...atrasadas, ...hoy].map((t) => t.key),
  };
}

/**
 * Corrida U (teléfono real, 19/12): el texto de la notificación no repite el número del título ("1 atrasada"): dice la
 * primera tarea concreta con su hora. Primero la de hoy con hora más temprana, si no la primera de hoy, si no la primera
 * atrasada (con desde cuándo y la hora que tenía). "Llamar a ZBUSS a las 10:00 (hora de Lima) · y 4 más".
 */
export function textoTelefono(atrasadas: AgendaTask[], hoy: AgendaTask[]): string {
  const conHora = hoy.filter((t) => t.conHora).sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());
  const t = conHora[0] ?? hoy[0] ?? atrasadas[0];
  if (!t) return "";
  const que = cap(queHacer({ ...t, razonSocial: t.razonSocial ? empresaCorta(t) : null }));
  const hora = t.conHora ? `${formatLimaTime(t.dueAt)} (hora de Lima)` : null;
  const cuando = t.atrasada || t.diasAtraso > 0 ? ` (atrasada ${atrasoCorto(t)}${hora ? `, era a las ${hora}` : ""})` : hora ? ` a las ${hora}` : "";
  const resto = atrasadas.length + hoy.length - 1;
  return `${que}${cuando}${resto > 0 ? ` · y ${resto} más` : ""}`.slice(0, 160);
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const atrasoCorto = (t: AgendaTask) => (t.diasAtraso <= 0 ? "desde hoy" : t.diasAtraso === 1 ? "desde ayer" : `hace ${t.diasAtraso} días`);

export const tuDiaKey = (userId: number, now: Date): string => `tu_dia:${userId}:${limaDateKey(now)}`;

/** Trabajo del cron diario: "Tu día" a cada vendedor con algo para hoy. */
export async function runTuDia(deps: CorreoJobDeps): Promise<CorreoJobReport> {
  const { store, now } = deps;
  const report = nuevoReporte(deps.dryRun);
  const generales = await avisosGenerales(store);
  if (!generales.activo) return { ...report, apagado: true };
  for (const user of destinatariosAgenda(await store.listUsers())) {
    const base = { userId: user.id, nombre: user.nombre };
    try {
      const prefs = await prefsDe(store, user.id, generales);
      if (esDiaSinAvisos(prefs, now)) {
        report.resultados.push({ ...base, status: "dia_sin_avisos" });
        continue;
      }
      if (!prefs.correoManana && !prefs.push.tuDia) {
        report.resultados.push({ ...base, status: "apagado_usuario" });
        continue;
      }
      const agenda = await loadAgenda(store, user, { now, sugerencias: false });
      const tareas = [...agenda.hoy.atrasadas, ...deHoy(agenda)];
      if (!tareas.length) {
        report.resultados.push({ ...base, status: "sin_nada" });
        continue;
      }
      const contactos = await contactosDeTareas(store, tareas);
      const c = construirTuDia({ user, agenda, now, env: deps.env, horas: generales.enlaceHoras, contactos });
      if (!c) {
        report.resultados.push({ ...base, status: "sin_nada" });
        continue;
      }
      await enviar(deps, report, user, "tu_dia", tuDiaKey(user.id, now), c, { generales, prefs });
    } catch (err) {
      deps.log(`tu_dia: ${user.nombre}: ${(err as Error).message}`);
      report.resultados.push({ ...base, status: "error", error: (err as Error).message });
    }
  }
  return report;
}
