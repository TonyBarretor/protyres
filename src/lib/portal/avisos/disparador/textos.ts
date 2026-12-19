/**
 * Corrida S, parte 4 — textos de los avisos del disparador (notificación del teléfono y correo corto de respaldo).
 * Se ven en la pantalla bloqueada: solo qué hacer, con quién y a qué hora. Nunca costos, márgenes, precios ni notas de
 * encuesta.
 *
 * Corrida U: toda hora absoluta dice "(hora de Lima)" (hay quien usa el teléfono en otra zona), el tiempo que falta es el
 * real ("En 4 minutos", "En 1 minuto") y cada aviso lleva su propia etiqueta (`tag` = su dedupeKey): uno nuevo de la
 * misma tarea (reprogramada) no reemplaza en el teléfono al anterior sin sonar.
 */
import { tipoLabel } from "../../agenda/config";
import { portalBaseUrl } from "../../auth/tokens";
import { loadPortalConfig } from "../../config";
import type { NextAction, PortalStore } from "../../store/types";
import { formatLimaTime } from "../../ui/time";
import { accionesDe, ACCION_LABEL, enlaceTarea, type AccionEnlace } from "../enlaces";
import type { AvisoDatos, PushPayload } from "../notify";

type Env = Record<string, string | undefined>;

/** Lo mínimo de una tarea de la Agenda (AgendaTask) para avisar. */
export interface TareaAviso {
  key: string;
  actionId: number | null;
  tipo: string;
  /** "Llamar", "Enviar cotización"… (AgendaTask.titulo) */
  titulo: string;
  razonSocial: string | null;
  nota: string | null;
  dueAt: Date;
  conHora: boolean;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const lower1 = (s: string) => (s ? s[0].toLowerCase() + s.slice(1) : s);

/** "llamar a ZBUSS", "visitar a Prisma", "enviar cotización a Civa", "llevar muestras a Prisma". */
export function queHacer(t: Pick<TareaAviso, "tipo" | "titulo" | "razonSocial" | "nota">): string {
  const emp = t.razonSocial ? ` a ${t.razonSocial}` : "";
  if (t.tipo === "llamar") return `llamar${emp}`;
  if (t.tipo === "visita") return `visitar${emp}`;
  if (t.tipo === "whatsapp") return `escribir por WhatsApp${emp}`;
  if (t.tipo === "correo") return `enviar un correo${emp}`;
  if ((t.tipo === "libre" || t.tipo === "otro") && t.nota) return lower1(t.nota.trim()).slice(0, 80);
  return `${lower1(t.titulo)}${t.razonSocial ? ` · ${t.razonSocial}` : ""}`;
}

/** "¿Llamaste a ZBUSS?", "¿Fuiste a visitar a Prisma?". */
export function preguntaComoTeFue(t: Pick<TareaAviso, "tipo" | "razonSocial">): string {
  const emp = t.razonSocial ? ` a ${t.razonSocial}` : "";
  if (t.tipo === "visita") return `¿Fuiste a visitar${emp}?`;
  if (t.tipo === "llamar") return `¿Llamaste${emp}?`;
  return `¿Cómo te fue${t.razonSocial ? ` con ${t.razonSocial}` : ""}?`;
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** /portal/agenda?tarea=<key> (al tocar el aviso se abre la Agenda en esa tarea). */
export function urlTarea(key: string): string {
  return `/portal/agenda?tarea=${encodeURIComponent(key)}`;
}

/** Botones de la notificación (Android, hasta 2; iOS no los muestra y la pantalla que se abre los repite). */
export function accionesPush(tipo: string, despues: boolean): { action: string; title: string }[] {
  if (tipo === "visita") return despues ? [{ action: "fui", title: "Sí, fui" }, { action: "no_fui", title: "No fui" }] : [{ action: "reprogramar", title: "Reprogramar" }];
  return [{ action: "hecho", title: "Hecho" }, { action: "reprogramar", title: "Reprogramar" }];
}

function botones(t: TareaAviso, userId: number, now: Date, env: Env, horas: number): string {
  let links: { label: string; href: string }[] = [];
  try {
    links = accionesDe(t.tipo).map((a: AccionEnlace) => ({ label: ACCION_LABEL[a], href: enlaceTarea({ userId, taskKey: t.key, accion: a, now, horas, env }) }));
  } catch {
    links = []; // sin PORTAL_SESSION_SECRET: solo el botón de la Agenda
  }
  const agenda = `${portalBaseUrl(env)}${urlTarea(t.key)}`;
  const btn = (l: { label: string; href: string }, dark = false) =>
    `<a href="${esc(l.href)}" style="display:inline-block;margin:4px 6px 4px 0;padding:10px 14px;border-radius:8px;text-decoration:none;font-weight:600;${dark ? "background:#16181c;color:#fff" : "background:#f5b400;color:#16181c"}">${esc(l.label)}</a>`;
  return `<p>${links.map((l) => btn(l)).join("")}${btn({ label: "Abrir en la Agenda", href: agenda }, true)}</p>`;
}

function correoCorto(titulo: string, linea: string, extraHtml: string, extraText: string): { subject: string; html: string; text: string } {
  return {
    subject: titulo,
    html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.45;color:#16181c;max-width:520px"><p style="font-size:18px;margin:0 0 8px"><b>${esc(titulo)}</b></p><p style="margin:0 0 8px">${esc(linea)}</p>${extraHtml}<p style="color:#666;font-size:13px">Agenda 360 Tyres · cambia tus avisos en el portal, sección Avisos.</p></div>`,
    text: `${titulo}\n${linea}\n${extraText}\n\nAgenda 360 Tyres · cambia tus avisos en el portal, sección Avisos.`,
  };
}

/** "15:35 (hora de Lima)". */
export const horaLima = (d: Date) => `${formatLimaTime(d)} (hora de Lima)`;

/** "En 10 minutos: llamar a Prisma" (antes de la hora). */
export function avisoTareaConHora(t: TareaAviso, o: { userId: number; minutos: number; now: Date; env: Env; horas: number; dedupeKey: string }): AvisoDatos {
  const titulo = `En ${o.minutos === 1 ? "1 minuto" : `${o.minutos} minutos`}: ${queHacer(t)}`;
  const push: PushPayload = { title: cap(queHacer(t)), body: `Hoy a las ${horaLima(t.dueAt)}, en ${o.minutos} min.`, url: urlTarea(t.key), tag: o.dedupeKey, actions: accionesPush(t.tipo, false) };
  // el correo no dice la hora: si se reprograma, Resend solo mueve el envío (PATCH) y el texto sigue siendo cierto
  const c = correoCorto(titulo, "Toca para abrirla en tu Agenda o regístrala con un toque cuando termines.", botones(t, o.userId, o.now, o.env, o.horas), `${portalBaseUrl(o.env)}${urlTarea(t.key)}`);
  return { dedupeKey: o.dedupeKey, taskKeys: [t.key], actionId: t.actionId, push, correo: c };
}

/** "¿Fuiste a visitar a Prisma?" (pasada la hora, sin registrar). */
export function avisoComoTeFue(t: TareaAviso, o: { userId: number; now: Date; env: Env; horas: number; dedupeKey: string }): AvisoDatos {
  const q = preguntaComoTeFue(t);
  const push: PushPayload = { title: q, body: `Era a las ${horaLima(t.dueAt)}. Regístralo con un toque.`, url: urlTarea(t.key), tag: o.dedupeKey, actions: accionesPush(t.tipo, true) };
  const c = correoCorto(q, `Era hoy a las ${horaLima(t.dueAt)} y aún no lo registras.`, botones(t, o.userId, o.now, o.env, o.horas), `${portalBaseUrl(o.env)}${urlTarea(t.key)}`);
  return { dedupeKey: o.dedupeKey, taskKeys: [t.key], actionId: t.actionId, push, correo: c };
}

const plural = (n: number, uno: string, varios: string) => (n === 1 ? `1 ${uno}` : `${n} ${varios}`);

/** "Tienes 3 tareas atrasadas" (todas en una; qué días: core.ts tocaAvisoAtraso). */
export function avisoVencidas(ts: (TareaAviso & { diasAtraso: number })[], o: { env: Env; dedupeKey: string }): AvisoDatos {
  const titulo = `Tienes ${plural(ts.length, "tarea atrasada", "tareas atrasadas")}`;
  const lineas = ts.slice(0, 3).map((t) => `${cap(queHacer(t))}${t.diasAtraso > 0 ? ` (${plural(t.diasAtraso, "día", "días")})` : ""}`);
  const body = `${lineas.join(" · ")}${ts.length > 3 ? ` y ${ts.length - 3} más` : ""}.`;
  const url = "/portal/agenda?tab=atrasadas";
  const full = `${portalBaseUrl(o.env)}${url}`;
  const c = correoCorto(titulo, body, `<p><a href="${esc(full)}" style="display:inline-block;padding:10px 14px;border-radius:8px;background:#16181c;color:#fff;text-decoration:none;font-weight:600">Ver atrasadas</a></p>`, full);
  return { dedupeKey: o.dedupeKey, taskKeys: ts.map((t) => t.key), push: { title: titulo, body, url, tag: o.dedupeKey }, correo: c };
}

/** "Prisma respondió la encuesta" (sin la nota: se ve en la pantalla bloqueada). */
export function avisoEncuesta(i: { empresa: string; companyId: number | null }, o: { env: Env; dedupeKey: string }): AvisoDatos {
  const quien = i.empresa || "Un cliente";
  const titulo = `${quien} respondió la encuesta`;
  const url = i.companyId !== null ? `/portal/empresas/${i.companyId}` : "/portal/agenda";
  const full = `${portalBaseUrl(o.env)}${url}`;
  const c = correoCorto(titulo, "Mira su respuesta en el portal.", `<p><a href="${esc(full)}" style="display:inline-block;padding:10px 14px;border-radius:8px;background:#16181c;color:#fff;text-decoration:none;font-weight:600">Ver respuesta</a></p>`, full);
  return { dedupeKey: o.dedupeKey, taskKeys: [], push: { title: titulo, body: "Toca para ver su respuesta.", url, tag: o.dedupeKey }, correo: c };
}

/** Corrida U: la tarea de la Agenda (lo mínimo para avisar) a partir de su fila. */
export async function tareaDeAccion(store: PortalStore, a: NextAction): Promise<TareaAviso> {
  const company = a.companyId !== null ? await store.getCompany(a.companyId).catch(() => null) : null;
  return { key: `na:${a.id}`, actionId: a.id, tipo: a.tipo, titulo: tipoLabel(loadPortalConfig().proximaAccion, a.tipo), razonSocial: company?.razonSocial ?? null, nota: a.nota, dueAt: a.dueAt, conHora: a.conHora };
}
