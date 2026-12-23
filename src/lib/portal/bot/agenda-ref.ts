/**
 * Corrida T (2d-bis) — referencias a la Agenda: _la visita de mañana_, _la llamada que no contestó_, _lo de ZBUSS_,
 * _reprograma la de las 10_, _reprograma la llamada de ZBUSS para el viernes_. Se resuelven contra la Agenda del vendedor
 * que escribe (loadAgenda con su usuario: nunca ve tareas de otro vendedor). Comando `agenda_ref` (router.ts, sin palabra
 * fija: la frase la reconoce parseAgendaRef).
 *
 *  - Una candidata: se muestra con sus acciones (botones del paso `agenda_ref`): una visita *Visité* / *No fui* /
 *    *Reprogramar*; una llamada *Contestó* / *No contestó* / *Reprogramar*; un WhatsApp o correo *Respondió* / *Sin
 *    respuesta* / *Reprogramar*. El resultado va por el reporte de siempre (cierra la tarea con planCierre) y reprogramar
 *    por `cita_cambio` (visita) o `agendar` (el resto: confirma y dice "Reemplaza: …").
 *  - "reprograma … para el viernes": reprograma directo con esa fecha (los mismos comandos, que confirman).
 *  - Varias: lista para elegir (el mismo paso, respuesta = el número). Ninguna: lo dice, con *Mi agenda*.
 */
import { loadAgenda } from "../agenda/load";
import type { AgendaTask } from "../agenda/select";
import { agendaConfig } from "../agenda/settings";
import { tipoLabel } from "../agenda/config";
import type { Company } from "../store/types";
import { addDays, formatLimaDateTime, formatLimaTime, limaDateKey } from "../ui/time";
import { fold } from "../../tyre/brands";
import { findCompanies, shortName } from "./companies";
import { parseSpanishDateTime } from "./dates";
import { getPortalCommand, handleReport, registerPausable, registerPendingHandler, registerPortalCommand, replyButtons, replyList, type PortalContext } from "./registry";
import { parseAgendaRef, type AgendaRef, type RefTipo } from "./agenda-ref-text";
import { clearPending, setPending, type PendingStep } from "./state";

const TAREA_TIPO = (t: AgendaTask): RefTipo => (t.tipo === "visita" ? "visita" : t.tipo === "llamar" ? "llamar" : t.tipo === "whatsapp" ? "whatsapp" : t.tipo === "correo" ? "correo" : "tarea");

/** Las tareas de `tasks` que encajan con la referencia (puro). */
export function filtrarTareas(tasks: AgendaTask[], ref: AgendaRef, now: Date, companyIds: number[] | null): AgendaTask[] {
  let out = tasks;
  if (companyIds) out = out.filter((t) => t.companyId !== null && companyIds.includes(t.companyId));
  if (ref.tipo) out = out.filter((t) => TAREA_TIPO(t) === ref.tipo);
  if (ref.cuando) {
    const hits = [parseSpanishDateTime(ref.cuando, now), parseSpanishDateTime(ref.cuando, addDays(now, -7))].filter((d): d is NonNullable<typeof d> => !!d);
    const timeOnly = hits[0]?.timeOnly;
    const hhmm = (d: Date) => formatLimaTime(d);
    out = out.filter((t) =>
      hits.some((h) => {
        if (timeOnly) return t.conHora && hhmm(t.dueAt) === hhmm(h.date);
        if (limaDateKey(t.dueAt) !== limaDateKey(h.date)) return false;
        return h.allDay || (t.conHora && hhmm(t.dueAt) === hhmm(h.date));
      }),
    );
  }
  return out;
}

export interface Candidata {
  key: string;
  tipo: RefTipo;
  companyId: number | null;
  ruc: string | null;
  nombre: string | null;
  titulo: string;
  cuando: string;
}

export type RefData = {
  kind: "agenda_ref";
  candidatas: Candidata[];
  /** Índice de la elegida (null = falta elegir). */
  elegida: number | null;
  reprogramar: boolean;
  nuevaFecha: string | null;
};
export type AgendaRefStep = PendingStep & RefData;

const cuandoTexto = (t: AgendaTask) => (t.conHora ? formatLimaDateTime(t.dueAt) : formatLimaDateTime(t.dueAt).replace(/,\s*\d{1,2}:\d{2}$/, ""));
const candLabel = (c: Candidata) => `${c.titulo}${c.nombre ? ` ${c.nombre}` : ""} — ${c.cuando}`;

/** Botones de la tarea elegida (id = lo que entiende el paso). */
export function accionesDe(c: Candidata): { id: string; title: string }[] {
  if (c.tipo === "visita")
    return [
      { id: "visite", title: "Visité" },
      { id: "no fui", title: "No fui" },
      { id: "reprogramar", title: "Reprogramar" },
    ];
  if (c.tipo === "llamar")
    return [
      { id: "contesto", title: "Contestó" },
      { id: "no contesto", title: "No contestó" },
      { id: "reprogramar", title: "Reprogramar" },
    ];
  if (c.tipo === "whatsapp" || c.tipo === "correo")
    return [
      { id: "respondio", title: "Respondió" },
      { id: "sin respuesta", title: "Sin respuesta" },
      { id: "reprogramar", title: "Reprogramar" },
    ];
  return [];
}

async function mostrarElegida(ctx: PortalContext, s: RefData, prefix = ""): Promise<void> {
  const c = s.candidatas[s.elegida!];
  const acciones = accionesDe(c);
  const body = `${prefix ? `${prefix}\n` : ""}🗓️ ${candLabel(c)}`;
  if (!acciones.length || !c.ruc) {
    await clearPending(ctx.store, ctx.from);
    await ctx.reply(`${body}\nMárcala en tu Agenda del portal cuando la hagas.`);
    return;
  }
  await setPending(ctx.store, ctx.from, s, ctx.now);
  await replyButtons(ctx, `${body}\n¿Qué pasó?`, acciones, { fallback: `${body}\n¿Qué pasó? Responde ${acciones.map((a) => `*${a.id}*`).join(", ")}.` });
}

async function reprogramar(ctx: PortalContext, c: Candidata, fecha: string | null): Promise<void> {
  await clearPending(ctx.store, ctx.from);
  if (!c.ruc) {
    await ctx.reply("Esa tarea no es de una empresa: cámbiala en tu Agenda del portal.");
    return;
  }
  if (c.tipo === "visita") {
    const h = getPortalCommand("cita_cambio");
    if (h) await h(ctx, `reprogramar visita de ${c.ruc}${fecha ? ` ${fecha}` : ""}`);
    return;
  }
  const verbo = c.tipo === "whatsapp" ? "WhatsApp a" : c.tipo === "correo" ? "correo a" : "llamar a";
  const h = getPortalCommand("agendar");
  if (h) await h(ctx, `${verbo} ${c.ruc}${fecha ? ` ${fecha}` : ""}`);
}

async function elegir(ctx: PortalContext, s: RefData, i: number, prefix = ""): Promise<void> {
  const next = { ...s, elegida: i };
  if (s.reprogramar) return reprogramar(ctx, s.candidatas[i], s.nuevaFecha);
  await mostrarElegida(ctx, next, prefix);
}

/** Atiende la referencia (comando `agenda_ref`). */
export async function atenderAgendaRef(ctx: PortalContext, raw: string): Promise<void> {
  const ref = parseAgendaRef(raw);
  if (!ref) return;
  const agenda = await loadAgenda(ctx.store, ctx.user, { now: ctx.now, sugerencias: false });
  let companyIds: number[] | null = null;
  if (ref.empresa) {
    const { rows } = await findCompanies(ctx.store, ref.empresa, 10, { ownerUserId: ctx.user.id });
    companyIds = rows.map((r) => r.id);
    if (!companyIds.length) {
      await ctx.reply(`No encuentro «${ref.empresa}» en el padrón. Escribe *agenda* para ver lo que tienes.`);
      return;
    }
  }
  const base = ref.sinRespuesta
    ? agenda.hechas.filter((t) => agendaConfig().sinRespuesta.includes(t.resultado ?? ""))
    : agenda.pendientes.filter((t) => t.estado === "pendiente");
  const hits = filtrarTareas(base, ref, ctx.now, companyIds).slice(0, 9);
  if (!hits.length) {
    const what = ref.empresa ? ` con ${ref.empresa}` : "";
    await replyButtons(ctx, `No encuentro esa tarea${what} en tu Agenda${ref.sinRespuesta ? " (contactos sin respuesta de los últimos días)" : ""}.`, [
      { id: "agenda", title: "Mi agenda" },
      { id: "en que estabamos", title: "¿En qué estábamos?" },
    ]);
    return;
  }
  const ids = [...new Set(hits.map((h) => h.companyId).filter((x): x is number => x !== null))];
  const companies = ids.length ? await ctx.store.getCompaniesByIds(ids).catch(() => [] as Company[]) : [];
  const candidatas: Candidata[] = hits.map((t) => {
    const co = companies.find((x) => x.id === t.companyId) ?? null;
    return { key: t.key, tipo: TAREA_TIPO(t), companyId: t.companyId, ruc: co?.ruc ?? null, nombre: t.razonSocial ? shortName(t.razonSocial) : null, titulo: t.titulo || tipoLabel(agendaConfig(), t.tipo), cuando: ref.sinRespuesta && t.doneAt ? `${t.resultado === "no_contesto" ? "no contestó" : "sin respuesta"} ${cuandoTexto({ ...t, dueAt: t.doneAt, conHora: true })}` : cuandoTexto(t) };
  });
  const s: RefData = { kind: "agenda_ref", candidatas, elegida: null, reprogramar: ref.reprogramar, nuevaFecha: ref.nuevaFecha };
  if (candidatas.length === 1) return elegir(ctx, s, 0);
  await preguntarCual(ctx, s);
}

async function preguntarCual(ctx: PortalContext, s: RefData, prefix = ""): Promise<void> {
  await setPending(ctx.store, ctx.from, { ...s, elegida: null }, ctx.now);
  const body = `${prefix ? `${prefix}\n\n` : ""}Encontré ${s.candidatas.length} en tu Agenda. ¿Cuál?\n${s.candidatas.map((c, i) => `*${i + 1}.* ${candLabel(c)}`).join("\n")}`;
  await replyList(
    ctx,
    body,
    "Elegir",
    s.candidatas.map((c, i) => ({ id: String(i + 1), title: `${c.titulo} ${c.nombre ?? ""}`.trim().slice(0, 24), description: c.cuando.slice(0, 72) })),
    { fallback: body },
  );
}

registerPortalCommand("agenda_ref", atenderAgendaRef);

registerPendingHandler("agenda_ref", async (ctx, step, raw) => {
  const s = step as AgendaRefStep;
  const t = fold(raw).replace(/[.!]+$/, "");
  if (s.elegida === null) {
    const n = /^(?:(?:la|el|opcion|nro|numero)\s+)?(\d{1,2})$/.exec(t);
    const i = n ? parseInt(n[1], 10) - 1 : -1;
    if (i < 0 || i >= s.candidatas.length) return false;
    await elegir(ctx, s, i);
    return true;
  }
  const c = s.candidatas[s.elegida];
  if (/^(?:reprogramar|reprograma|otra\s+fecha|cambiar\s+fecha)$/.test(t)) {
    await reprogramar(ctx, c, null);
    return true;
  }
  const name = c.nombre ?? c.ruc ?? "";
  const report: Record<string, string> = {
    visite: `visité ${name}`,
    contesto: `llamé a ${name}, contestó`,
    "no contesto": `llamé a ${name}, no contestó`,
    respondio: `le escribí a ${name} por ${c.tipo === "correo" ? "correo" : "WhatsApp"} y respondió`,
    "sin respuesta": `le escribí a ${name} por ${c.tipo === "correo" ? "correo" : "WhatsApp"}, no respondió`,
  };
  if (/^no\s+fui$/.test(t) && c.tipo === "visita") {
    await clearPending(ctx.store, ctx.from);
    const h = getPortalCommand("cita_cambio");
    if (h) await h(ctx, `no fui a ${c.ruc}`);
    return true;
  }
  const r = report[t] ?? (t === "visite" || t === "visité" ? report.visite : undefined);
  if (!r) return false;
  await clearPending(ctx.store, ctx.from);
  await handleReport(ctx, r, { occurredAt: ctx.now });
  return true;
});

registerPausable("agenda_ref", {
  async describe(_ctx, step) {
    const s = step as AgendaRefStep;
    const c = s.elegida !== null ? s.candidatas[s.elegida] : null;
    return { companyId: c?.companyId ?? null, label: c ? `la tarea ${candLabel(c)}` : "elegir una tarea de la Agenda", missing: c ? "falta decir qué pasó" : `falta elegir entre ${s.candidatas.length}` };
  },
  async resume(ctx, step, prefix) {
    const s = step as AgendaRefStep;
    const rest: RefData = { kind: "agenda_ref", candidatas: s.candidatas, elegida: s.elegida, reprogramar: s.reprogramar, nuevaFecha: s.nuevaFecha };
    if (s.elegida === null) return preguntarCual(ctx, rest, prefix);
    await mostrarElegida(ctx, rest, prefix);
  },
  ayuda(_ctx, step) {
    const s = step as AgendaRefStep;
    if (s.elegida === null) return { esperaba: "el número de la tarea", ejemplo: "1", opciones: s.candidatas.map((c, i) => ({ id: String(i + 1), title: `${i + 1}. ${c.nombre ?? c.titulo}`.slice(0, 20) })) };
    const c = s.candidatas[s.elegida];
    return { esperaba: "qué pasó con la tarea", ejemplo: accionesDe(c)[0]?.title ?? "reprogramar", opciones: accionesDe(c) };
  },
});
