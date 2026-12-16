/**
 * Corrida S — una tarea de la Agenda dentro de un correo: empresa, qué hacer, hora (Lima) si tiene, la persona con su
 * teléfono si existe y los botones de un toque (enlaces firmados de avisos/enlaces.ts). Puro: los contactos llegan
 * leídos (contactosDeTareas) y la Agenda de loadAgenda (no se duplican sus reglas).
 */
import { shortName } from "../../bot/companies";
import { GRUPOS, type AgendaGrupoId, type AgendaTask } from "../../agenda/select";
import { contactLink } from "../../agenda/links";
import type { Contact, PortalStore } from "../../store/types";
import { formatLimaDateTime, formatLimaTime } from "../../ui/time";
import { ACCION_LABEL, accionesDe, enlaceTarea, type AccionEnlace } from "../enlaces";
import { COLOR, boton, enumerar, esc, plural, tarjeta } from "./plantilla";

type Env = Record<string, string | undefined>;

export interface EnlaceOpts {
  userId: number;
  now: Date;
  /** Vigencia de los enlaces (avisos.enlaceHoras). */
  horas: number;
  env: Env;
}

/** Contactos de las empresas de estas tareas (la visita y las tareas no traen contacto en la Agenda). Una consulta. */
export async function contactosDeTareas(store: Pick<PortalStore, "listContactsFor">, tareas: AgendaTask[]): Promise<Map<number, Contact[]>> {
  const ids = [...new Set(tareas.filter((t) => t.companyId !== null && !t.link?.contacto).map((t) => t.companyId!))];
  const out = new Map<number, Contact[]>();
  if (!ids.length) return out;
  for (const c of await store.listContactsFor(ids)) {
    const l = out.get(c.companyId);
    if (l) l.push(c);
    else out.set(c.companyId, [c]);
  }
  return out;
}

export interface PersonaTarea {
  nombre: string;
  /** "+51 987 654 321" o el correo. */
  destino: string | null;
  /** tel:, wa.me o mailto: */
  href: string | null;
}

/** La persona de la tarea: la del enlace de la Agenda (llamar, WhatsApp, correo) o, si no, el contacto con teléfono de la empresa. */
export function personaDe(t: AgendaTask, contactos?: Map<number, Contact[]>): PersonaTarea | null {
  if (t.link?.contacto) return { nombre: t.link.contacto.nombre, destino: t.link.destino, href: t.link.href };
  if (t.companyId === null) return null;
  const list = contactos?.get(t.companyId) ?? [];
  if (!list.length) return null;
  const l = contactLink("llamar", list, { contactId: t.contactId });
  const c = l.contacto ?? list[0];
  return { nombre: c.nombre, destino: l.contacto ? l.destino : null, href: l.contacto ? l.href : null };
}

const CONTACTO = new Set(["llamar", "whatsapp", "correo", "encuesta"]);

/** "Hecho" en llamadas, WhatsApp y correos; "Hecha" en las tareas. */
export function accionLabel(tipo: string, a: AccionEnlace): string {
  if (a === "hecho" && !CONTACTO.has(tipo)) return "Hecha";
  return ACCION_LABEL[a];
}

export function botonesDe(t: AgendaTask, o: EnlaceOpts): { label: string; href: string; accion: AccionEnlace }[] {
  return accionesDe(t.tipo).map((a) => ({ accion: a, label: accionLabel(t.tipo, a), href: enlaceTarea({ userId: o.userId, taskKey: t.key, accion: a, now: o.now, horas: o.horas, env: o.env }) }));
}

export const empresaDe = (t: AgendaTask): string => t.razonSocial ?? "Sin empresa";
export const empresaCorta = (t: AgendaTask): string => (t.razonSocial ? shortName(t.razonSocial) : "la empresa");

/** "hace 2 días", "desde ayer", "era hoy a las 07:30". */
export function atrasoTexto(t: AgendaTask): string {
  if (t.diasAtraso <= 0) return t.conHora ? `era hoy a las ${formatLimaTime(t.dueAt)}` : "desde hoy";
  if (t.diasAtraso === 1) return "desde ayer";
  return `hace ${t.diasAtraso} días`;
}

/** Línea de qué hacer: "Llamar · 10:00" / "Enviar cotización · sin hora" / atrasada: "Llamar · hace 2 días (lun, 14 dic, 10:00)". */
export function queHacer(t: AgendaTask, atrasada: boolean): string {
  if (atrasada) return `${t.titulo} · ${atrasoTexto(t)}${t.conHora && t.diasAtraso > 0 ? ` (${formatLimaDateTime(t.dueAt)})` : ""}`;
  return `${t.titulo} · ${t.conHora ? formatLimaTime(t.dueAt) : "sin hora"}`;
}

/** Pregunta directa del cierre ("¿Fuiste a visitar a Prisma?"). */
export function preguntaDe(t: Pick<AgendaTask, "tipo" | "titulo" | "nota">, empresa: string): string {
  switch (t.tipo) {
    case "visita":
      return `¿Fuiste a visitar a ${empresa}?`;
    case "llamar":
      return `¿Llamaste a ${empresa}?`;
    case "encuesta":
      return `¿Llamaste a ${empresa} por la encuesta?`;
    case "whatsapp":
      return `¿Le escribiste por WhatsApp a ${empresa}?`;
    case "correo":
      return `¿Le enviaste el correo a ${empresa}?`;
    case "cotizacion":
      return `¿Enviaste la cotización a ${empresa}?`;
    case "seguimiento_cotizacion":
      return `¿Hiciste el seguimiento de la cotización a ${empresa}?`;
    case "pedido":
      return `¿Registraste el pedido de ${empresa}?`;
    case "sondeo":
      return `¿Completaste el sondeo de ${empresa}?`;
    default: {
      const que = (t.nota ?? "").trim() || t.titulo;
      return `¿Hiciste «${que}» (${empresa})?`;
    }
  }
}

export interface TareaRender {
  html: string;
  text: string;
}

/** Tarjeta de una tarea. `pregunta`: encabezado del cierre en vez de la empresa sola. */
export function renderTarea(t: AgendaTask, o: EnlaceOpts & { atrasada?: boolean; pregunta?: string | null; contactos?: Map<number, Contact[]> }): TareaRender {
  const atrasada = o.atrasada ?? false;
  const persona = personaDe(t, o.contactos);
  const botones = botonesDe(t, o);
  const nota = (t.nota ?? "").trim();
  const html: string[] = [];
  if (o.pregunta) html.push(`<div style="font-size:16px;font-weight:bold;margin:0 0 2px">${esc(o.pregunta)}</div>`, `<div style="color:${COLOR.muted}">${esc(empresaDe(t))} · ${esc(queHacer(t, atrasada))}</div>`);
  else html.push(`<div style="font-size:16px;font-weight:bold;margin:0 0 2px">${esc(empresaDe(t))}</div>`, `<div${atrasada ? ` style="color:${COLOR.danger}"` : ""}>${esc(queHacer(t, atrasada))}</div>`);
  if (nota && !o.pregunta?.includes(nota)) html.push(`<div style="color:${COLOR.muted}">${esc(nota)}</div>`);
  if (persona) {
    const dest = persona.destino ? (persona.href ? ` · <a href="${esc(persona.href)}" style="color:${COLOR.ink}">${esc(persona.destino)}</a>` : ` · ${esc(persona.destino)}`) : "";
    html.push(`<div style="color:${COLOR.muted}">${esc(persona.nombre)}${dest}</div>`);
  }
  html.push(`<div>${botones.map((b, i) => boton(b.href, b.label, i === 0)).join("")}</div>`);

  const text: string[] = [o.pregunta ? `• ${o.pregunta}` : `• ${empresaDe(t)} — ${queHacer(t, atrasada)}`];
  if (o.pregunta) text.push(`  ${empresaDe(t)} — ${queHacer(t, atrasada)}`);
  if (nota && !o.pregunta?.includes(nota)) text.push(`  ${nota}`);
  if (persona) text.push(`  ${persona.nombre}${persona.destino ? ` · ${persona.destino}` : ""}`);
  for (const b of botones) text.push(`  ${b.label}: ${b.href}`);
  return { html: tarjeta(html.join(""), atrasada ? COLOR.danger : COLOR.accent), text: text.join("\n") };
}

const GRUPO_UNIDAD: Record<AgendaGrupoId, [string, string]> = {
  llamadas: ["llamada", "llamadas"],
  whatsapp: ["WhatsApp", "WhatsApp"],
  correos: ["correo", "correos"],
  visitas: ["visita", "visitas"],
  tareas: ["tarea", "tareas"],
};

/** "1 llamada, 1 WhatsApp, 1 visita" en el orden de la Agenda (solo los grupos con algo). */
export function contarPorGrupo(tareas: Pick<AgendaTask, "grupo">[]): string[] {
  return GRUPOS.map((g) => ({ g, n: tareas.filter((t) => t.grupo === g.id).length }))
    .filter((x) => x.n > 0)
    .map((x) => plural(x.n, GRUPO_UNIDAD[x.g.id][0], GRUPO_UNIDAD[x.g.id][1]));
}

export const contarFrase = (tareas: Pick<AgendaTask, "grupo">[]): string => enumerar(contarPorGrupo(tareas));
