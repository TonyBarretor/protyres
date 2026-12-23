/**
 * Corrida M (bot) — la Agenda por WhatsApp, por texto y por voz (una nota o varias seguidas).
 *
 *  - Programar (comando `agendar`, sin palabra fija: el router reconoce la frase): "llamar a Ancro mañana a las 10",
 *    "escribirle por WhatsApp a Movil Bus el viernes", "correo a Prisma en 3 días", "recuérdame llamar a Civa el lunes",
 *    "recuérdame llevar muestras a Prisma el lunes" (tarea libre). Si falta la empresa o la fecha, pregunta solo eso (paso
 *    agendar_empresa / agendar_fecha; la respuesta también por voz). Antes de guardar confirma con botones (*Sí, agendar* /
 *    *Cambiar fecha* / *No*) y dice "Reemplaza: …" si la empresa ya tenía un paso (la regla de una sola próxima acción:
 *    agenda/schedule.ts reemplaza). Guarda con scheduleNextAction (asigna la empresa sin dueño, espejo en la oportunidad).
 *    Una visita ("visitar a Prisma el viernes 10am") sigue por el comando `cita` (invitación de calendario, hora).
 *  - `pendientes`: lo atrasado (con días y "¿Fuiste?" en las visitas). `sin paso`: las empresas sin próxima acción.
 *  - El siguiente paso tras registrar un contacto en un reporte (bot/agenda-cierre.ts): *Sí, agendar* / *Otra fecha* /
 *    *No, por ahora* / *Soltar empresa*, o la lista de "elegir" (visita, cotización, llamar en 7 días, sin interés, completar
 *    sondeo); "Sin interés" pide el motivo con un toque. Todo acepta la respuesta escrita, con botón o dictada.
 *
 * Recordatorios: el bot no tiene plantillas de WhatsApp. Lo agendado sale en la Agenda del portal, en `agenda`/`hoy` y en el
 * resumen de la mañana (cron 8:00, notify/daily.ts); si el vendedor no escribió en las últimas 24 h, WhatsApp no deja
 * mandarle ese resumen y queda como aviso pendiente que se le muestra apenas escriba (notify/send.ts). Por eso la
 * confirmación no promete un aviso a la hora: dice dónde lo verá.
 */
import { etapasPorEmpresa, type Etapa } from "../../companies/etapa";
import { agendaConfig } from "../../agenda/settings";
import { actionShort, scheduleNextAction } from "../../agenda/schedule";
import { soltarEmpresa, perderOportunidad } from "../../agenda/complete";
import { inDays, dueAtFor } from "../../agenda/fechas";
import { loadAgenda } from "../../agenda/load";
import { tipoConfig, tipoLabel } from "../../agenda/config";
import type { AgendaTask } from "../../agenda/select";
import { portalBaseUrl } from "../../auth/tokens";
import type { Company, NextAction, NextActionTipo } from "../../store/types";
import { limaDateKey, formatLimaDateTime, formatLimaTime } from "../../ui/time";
import { normalizeSpoken } from "../../voice/dictation";
import { fechaPasada, motivoPerdidaDe, notaDe, parseAgendar, parseFechaAgenda, type AgendarTipo, type FechaAgenda } from "../agenda-text";
import { AGENDA_MOTIVO, AGENDA_SIGUIENTE, pedirMotivoPerdida, type AgendaMotivoStep, type AgendaSiguienteStep } from "../agenda-cierre";
import { findCompanies, mentionedCompanies, resolveCompany, shortName, splitCompany } from "../companies";
import { askAgain } from "../pause";
import { isConfirmation, isRejection } from "../../report/draft";
import { transcribeVoice } from "../report";
import { getCompanyAction, getPortalCommand, registerCompanyAction, registerPausable, registerPendingHandler, registerPortalCommand, replyButtons, type PortalContext } from "../registry";
import { clearPending, setPending, type PendingStep } from "../state";
import { setCitaVoiceHooks } from "./cita";
import { fold } from "../../../tyre/brands";

export const AGENDAR_USAGE = "Dímelo así (escrito o por voz): *llamar a Ancro mañana a las 10*, *WhatsApp a Movil Bus el viernes*, *correo a Prisma en 3 días* o *recuérdame llevar muestras a Prisma el lunes*.";
const FECHA_BUTTONS = [
  { id: "hoy", title: "Hoy" },
  { id: "mañana", title: "Mañana" },
  { id: "en 3 días", title: "En 3 días" },
];
const CONFIRM_BUTTONS = [
  { id: "sí", title: "Sí, agendar" },
  { id: "cambiar fecha", title: "Cambiar fecha" },
  { id: "no", title: "No" },
];
const YES_AGENDAR = /^(?:s[ií][\s,.!]*)?(?:ag[eé]nd(?:a|ar|alo|ala)|gu[aá]rd(?:a|alo|ar)|dale|ok)[\s.!]*$/i;
const CHANGE_DATE = /^(?:cambiar|cambia|otra|otro|elegir|mejor\s+otra)\s+(?:la\s+)?(?:fecha|d[ií]a|hora)[\s.!]*$|^otra\s+fecha$/i;

/** Texto de la respuesta: la transcripción de una nota de voz (normalizada) o lo escrito. null = ya se dijo el error. */
async function heard(ctx: PortalContext, text: string): Promise<string | null> {
  if (ctx.msg.type === "audio" && ctx.msg.media) {
    const t = await transcribeVoice(ctx, { id: ctx.msg.media.id, mimeType: ctx.msg.media.mimeType });
    return t === null ? null : normalizeSpoken(t);
  }
  return normalizeSpoken(text.trim());
}

const voz = (ctx: PortalContext) => ctx.msg.type === "audio";

// las respuestas de `cita` (no fui, reprogramar, día, hora, empresa) también por voz
setCitaVoiceHooks({ answer: (ctx) => heard(ctx, ""), normalize: normalizeSpoken });

// ── programar ──

interface AgendarDraft {
  tipo: Exclude<AgendarTipo, "visita">;
  companyId: number | null;
  /** ISO + si tiene hora. */
  fecha: { dueAt: string; conHora: boolean } | null;
  nota: string | null;
  recordatorio: boolean;
}

interface AgendarStep extends PendingStep {
  kind: "agendar_empresa" | "agendar_fecha" | "agendar_confirmar";
  draft: AgendarDraft;
}

function fechaDe(f: FechaAgenda): { dueAt: string; conHora: boolean } {
  const cfg = agendaConfig();
  if (!f.allDay) return { dueAt: f.date.toISOString(), conHora: true };
  return { dueAt: dueAtFor(f.date, null, cfg.horaSinHora)!.dueAt.toISOString(), conHora: false };
}

const tipoTexto = (tipo: string) => (tipo === "libre" ? "Tarea" : tipoLabel(agendaConfig(), tipo));
/** "llamar", "WhatsApp", "correo", "visita" (en minúscula salvo los nombres propios). */
const verbo = (tipo: string) => (tipo === "whatsapp" ? "WhatsApp" : tipoTexto(tipo).toLowerCase());
const iconoDe = (tipo: string) => tipoConfig(agendaConfig(), tipo).icono || "🗓️";

function cuandoTexto(f: { dueAt: string; conHora: boolean }): string {
  return actionShort(agendaConfig(), { tipo: "otro", dueAt: new Date(f.dueAt), conHora: f.conHora }).split(" · ")[1];
}

async function askFecha(ctx: PortalContext, draft: AgendarDraft, company: Company | null, prefix = ""): Promise<void> {
  const step: Omit<AgendarStep, "createdAt"> = { kind: "agendar_fecha", draft };
  await setPending(ctx.store, ctx.from, step, ctx.now);
  const what = draft.tipo === "libre" ? `«${draft.nota ?? "la tarea"}»` : `${verbo(draft.tipo)} a *${company ? shortName(company.razonSocial) : "la empresa"}*`;
  const body = `${prefix ? `${prefix}\n` : ""}¿Para cuándo ${what}? (p. ej. *mañana*, *el viernes 10am*, *en 3 días*)`;
  await replyButtons(ctx, body, FECHA_BUTTONS, { fallback: body });
}

async function askEmpresa(ctx: PortalContext, draft: AgendarDraft): Promise<void> {
  const step: Omit<AgendarStep, "createdAt"> = { kind: "agendar_empresa", draft };
  await setPending(ctx.store, ctx.from, step, ctx.now);
  await ctx.reply(`¿A qué empresa? (${tipoTexto(draft.tipo)}${draft.fecha ? ` · ${cuandoTexto(draft.fecha)}` : ""}) Dime el nombre o el RUC.`);
}

/** El paso pendiente que la nueva acción reemplazaría (solo los contactos: una tarea no reemplaza). */
async function pendingPaso(ctx: PortalContext, companyId: number | null, tipo: string): Promise<NextAction | null> {
  if (companyId === null || tipo === "libre") return null;
  const [p] = await ctx.store.listNextActions({ companyId, estado: "pendiente", esPaso: true });
  return p ?? null;
}

async function confirm(ctx: PortalContext, draft: AgendarDraft, prefix = ""): Promise<void> {
  const company = draft.companyId !== null ? await ctx.store.getCompany(draft.companyId) : null;
  const cfg = agendaConfig();
  const replaced = await pendingPaso(ctx, draft.companyId, draft.tipo);
  const step: Omit<AgendarStep, "createdAt"> = { kind: "agendar_confirmar", draft };
  await setPending(ctx.store, ctx.from, step, ctx.now);
  const head =
    draft.tipo === "libre"
      ? `${iconoDe("libre")} *Tarea*: ${draft.nota ?? ""}${company ? ` (*${shortName(company.razonSocial)}*)` : ""} — *${cuandoTexto(draft.fecha!)}*`
      : `${iconoDe(draft.tipo)} *${tipoTexto(draft.tipo)}* a *${company ? shortName(company.razonSocial) : "?"}* — *${cuandoTexto(draft.fecha!)}*`;
  const lines = [
    prefix || null,
    head,
    draft.tipo !== "libre" && draft.nota ? `Nota: ${draft.nota}` : null,
    replaced ? `Reemplaza: ${actionShort(cfg, replaced)}${replaced.nota && replaced.tipo !== "visita" ? ` — ${replaced.nota}` : ""}` : null,
    company && company.ownerUserId === null && draft.tipo !== "libre" ? "La empresa no tiene dueño: quedará asignada a ti." : null,
    "¿Lo agendo?",
  ].filter(Boolean);
  const body = lines.join("\n");
  await replyButtons(ctx, body, CONFIRM_BUTTONS, { fallback: `${body} Responde *sí*, otra fecha o *no*.` });
}

/** Con la empresa elegida (o ninguna, en una tarea libre): falta la fecha, o se confirma. */
async function continueAgendar(ctx: PortalContext, draft: AgendarDraft, company: Company | null, prefix = ""): Promise<void> {
  if (company && draft.tipo !== "libre" && company.ownerUserId !== null && company.ownerUserId !== ctx.user.id && ctx.user.rol === "vendedor") {
    await clearPending(ctx.store, ctx.from);
    const owner = await ctx.store.getUser(company.ownerUserId).catch(() => null);
    await ctx.reply(`*${company.razonSocial}* es de ${owner?.nombre ?? "otro vendedor"}: no puedo agendártela.`);
    return;
  }
  const d = { ...draft, companyId: company?.id ?? draft.companyId };
  if (!d.fecha) return askFecha(ctx, d, company, prefix);
  await confirm(ctx, d, prefix);
}

/** Lo que dice la confirmación sobre el recordatorio, sin prometer lo que WhatsApp no deja entregar. */
function recordatorioLine(draft: AgendarDraft, now: Date): string {
  const hoy = limaDateKey(new Date(draft.fecha!.dueAt)) === limaDateKey(now);
  if (hoy) return "Está en tu *agenda* de hoy.";
  const base = "Lo verás en tu *agenda* y en el resumen de la mañana de ese día.";
  return draft.recordatorio ? `${base}\n_WhatsApp solo me deja escribirte si me escribiste en las últimas 24 h: si ese día no te llega el resumen, te lo muestro apenas me escribas._` : base;
}

async function save(ctx: PortalContext, draft: AgendarDraft): Promise<void> {
  await clearPending(ctx.store, ctx.from);
  const r = await scheduleNextAction(ctx.store, {
    companyId: draft.companyId,
    tipo: draft.tipo as NextActionTipo,
    user: ctx.user,
    dueAt: new Date(draft.fecha!.dueAt),
    conHora: draft.fecha!.conHora,
    nota: draft.nota,
    origen: "bot",
    now: ctx.now,
    canal: voz(ctx) ? "voz" : "whatsapp",
  });
  if (!r.ok) {
    await ctx.reply(r.text);
    return;
  }
  const text = draft.tipo === "libre" ? r.text.replace(/^🗓️ Tarea/, "✅ Tarea") : r.text;
  await ctx.reply(`${text}\n${recordatorioLine(draft, ctx.now)}`);
}

/**
 * La empresa de una tarea libre: la que se nombra tras "a", "en", "para", "de", "con" o "donde" ("llevar muestras a Prisma",
 * "mandar la ficha técnica para ZBUSS") o con su nombre exacto. Una sola (las del vendedor primero); si no, ninguna.
 */
async function companyInTask(ctx: PortalContext, text: string): Promise<Company | null> {
  const words = text.split(/\s+/);
  for (let i = words.length - 2; i >= 0; i--) {
    if (!/^(?:a|al|en|para|de|del|con|donde)$/i.test(words[i])) continue;
    const split = await splitCompany(ctx.store, words.slice(i + 1).join(" "), { strict: true });
    if (!split) continue;
    const { rows } = await findCompanies(ctx.store, split.query, 10, { ownerUserId: ctx.user.id });
    const own = rows.filter((c) => c.ownerUserId === ctx.user.id);
    if (own.length === 1) return own[0];
    if (rows.length === 1) return rows[0];
  }
  const found = await mentionedCompanies(ctx.store, text);
  return found.length === 1 ? found[0] : null;
}

/** "llamar a Ancro mañana a las 10" (escrito o dictado). */
export async function startAgendar(ctx: PortalContext, raw: string): Promise<void> {
  const text = normalizeSpoken(raw);
  const p = parseAgendar(text, ctx.now);
  if (!p) {
    await ctx.reply(AGENDAR_USAGE);
    return;
  }
  if (p.fecha && fechaPasada(p.fecha, ctx.now)) {
    await ctx.reply(`Esa fecha ya pasó (${formatLimaDateTime(p.fecha.date).replace(/,\s*00:00$/, "")}). Dime otra.`);
    return;
  }
  if (p.tipo === "visita") {
    // la visita sigue por `cita`: hora, invitación de calendario, etapa Cita agendada
    const cita = getPortalCommand("cita");
    const when = p.fecha ? `${limaDateKey(p.fecha.date).split("-").reverse().join("/")}${p.fecha.allDay ? "" : ` ${formatLimaTime(p.fecha.date)}`}` : "";
    if (cita) await cita(ctx, [p.resto, when].filter(Boolean).join(" "));
    return;
  }
  const draft: AgendarDraft = { tipo: p.tipo, companyId: null, fecha: p.fecha ? fechaDe(p.fecha) : null, nota: null, recordatorio: p.recordatorio };
  if (p.tipo === "libre") {
    draft.nota = p.resto.slice(0, 200) || null;
    // la empresa nombrada en la tarea, si es una sola ("llevar muestras a Prisma"); si no, la tarea queda sin empresa
    const company = p.resto ? await companyInTask(ctx, p.resto).catch(() => null) : null;
    await continueAgendar(ctx, { ...draft, companyId: company?.id ?? null }, company);
    return;
  }
  if (!p.resto) {
    await askEmpresa(ctx, draft);
    return;
  }
  const split = await splitCompany(ctx.store, p.resto);
  draft.nota = split ? notaDe(split.rest) : null;
  const company = await resolveCompany(ctx, split?.query ?? p.resto, "agendar", { draft } as unknown as Record<string, unknown>, { preferOwn: true });
  if (company) await continueAgendar(ctx, draft, company);
}

registerPortalCommand("agendar", startAgendar);
registerCompanyAction("agendar", (ctx, company, args) => continueAgendar(ctx, (args as unknown as { draft: AgendarDraft }).draft, company));

registerPendingHandler("agendar_empresa", async (ctx, step, raw) => {
  const s = step as AgendarStep;
  const text = await heard(ctx, raw);
  if (text === null) return true;
  const split = await splitCompany(ctx.store, text.replace(/[.!?]+$/, ""));
  if (!split) return false;
  const draft = { ...s.draft, nota: s.draft.nota ?? notaDe(split.rest) };
  const company = await resolveCompany(ctx, split.query, "agendar", { draft } as unknown as Record<string, unknown>, { preferOwn: true });
  if (company) await continueAgendar(ctx, draft, company);
  return true;
});

registerPendingHandler("agendar_fecha", async (ctx, step, raw) => {
  const s = step as AgendarStep;
  const text = await heard(ctx, raw);
  if (text === null) return true;
  const f = parseFechaAgenda(text, ctx.now);
  if (!f) return false;
  if (fechaPasada(f, ctx.now)) {
    await ctx.reply("Esa fecha ya pasó. ¿Para cuándo, entonces? (o *cancelar*)");
    return true;
  }
  await confirm(ctx, { ...s.draft, fecha: fechaDe(f) });
  return true;
});

registerPendingHandler("agendar_confirmar", async (ctx, step, raw) => {
  const s = step as AgendarStep;
  const text = await heard(ctx, raw);
  if (text === null) return true;
  const t = text.trim();
  if (isConfirmation(t) || YES_AGENDAR.test(t)) {
    await save(ctx, s.draft);
    return true;
  }
  if (isRejection(t)) {
    await clearPending(ctx.store, ctx.from);
    await ctx.reply("Listo, no agendé nada.");
    return true;
  }
  const company = s.draft.companyId !== null ? await ctx.store.getCompany(s.draft.companyId) : null;
  if (CHANGE_DATE.test(t)) {
    await askFecha(ctx, s.draft, company);
    return true;
  }
  const f = parseFechaAgenda(t, ctx.now);
  if (!f) return false;
  if (fechaPasada(f, ctx.now)) {
    await ctx.reply("Esa fecha ya pasó. Dime otra (o *no*).");
    return true;
  }
  await confirm(ctx, { ...s.draft, fecha: fechaDe(f) });
  return true;
});

async function draftLabel(ctx: { store: PortalContext["store"] }, d: AgendarDraft): Promise<string> {
  const c = d.companyId !== null ? await ctx.store.getCompany(d.companyId).catch(() => null) : null;
  return d.tipo === "libre" ? `tarea «${d.nota ?? ""}»` : `${verbo(d.tipo)} a ${c ? shortName(c.razonSocial) : "una empresa"}`;
}

registerPausable("agendar_empresa", {
  async describe(ctx, step) {
    return { companyId: null, label: `agendar ${await draftLabel(ctx, (step as AgendarStep).draft)}`, missing: "falta la empresa" };
  },
  async resume(ctx, step, prefix) {
    await askAgain(ctx, step, prefix, "¿A qué empresa? Dime el nombre o el RUC.");
  },
  ayuda: () => ({ esperaba: "el nombre o el RUC de la empresa", ejemplo: "ZBUSS" }),
});
registerPausable("agendar_fecha", {
  async describe(ctx, step) {
    const d = (step as AgendarStep).draft;
    return { companyId: d.companyId, label: `agendar ${await draftLabel(ctx, d)}`, missing: "falta la fecha" };
  },
  async resume(ctx, step, prefix) {
    await askAgain(ctx, step, prefix, "¿Para cuándo? (p. ej. *mañana*, *el viernes 10am*, *en 3 días*)", FECHA_BUTTONS);
  },
  ayuda: () => ({ esperaba: "para cuándo", ejemplo: "mañana a las 10", opciones: [{ id: "hoy", title: "Hoy" }, { id: "mañana", title: "Mañana" }, { id: "en 3 días", title: "En 3 días" }] }),
});
registerPausable("agendar_confirmar", {
  async describe(ctx, step) {
    const d = (step as AgendarStep).draft;
    return { companyId: d.companyId, label: `agendar ${await draftLabel(ctx, d)}`, missing: "falta confirmar", confirm: true };
  },
  async resume(ctx, step, prefix) {
    await confirm(ctx, (step as AgendarStep).draft, prefix);
  },
  ayuda: () => ({ esperaba: "*sí* para agendar, otra fecha o *no*", ejemplo: "sí", opciones: CONFIRM_BUTTONS }),
});

// ── el siguiente paso tras un contacto (bot/agenda-cierre.ts) ──

const SOLTAR_RE = /^(?:soltar|suelta|sueltala|soltarla|liberar|liberarla)(?:\s+(?:la\s+)?empresa)?$/;
const NO_NEXT_RE = /^(?:no|no\s+por\s+ahora|por\s+ahora\s+no|nada|ninguno|ninguna|despues|luego|no\s+gracias|despues\s+veo|luego\s+veo)$/;
const OPCION_RE: [string, RegExp][] = [
  ["visita", /\b(?:visita|visitar|visitarlo|visitarla|agendar\s+visita|cita)\b/],
  ["cotizacion", /\b(?:cotizacion|cotizar|enviar\s+cotizacion|mandar\s+cotizacion)\b/],
  ["sin_interes", /\b(?:sin\s+interes|no\s+le\s+interesa|no\s+les\s+interesa|no\s+interesa)\b/],
  ["sondeo", /\b(?:sondeo|completar\s+sondeo)\b/],
  ["llamar_7", /\b(?:llamar\s+en\s+7\s+dias|llamar\s+en\s+una\s+semana|en\s+7\s+dias)\b/],
];

async function scheduleNext(ctx: PortalContext, s: AgendaSiguienteStep, company: Company, tipo: NextActionTipo, at: { dueAt: Date; conHora: boolean }): Promise<void> {
  await clearPending(ctx.store, ctx.from);
  const sameStreak = s.sinRespuesta && tipo === s.tipo;
  const r = await scheduleNextAction(ctx.store, {
    companyId: company.id,
    tipo,
    user: ctx.user,
    dueAt: at.dueAt,
    conHora: at.conHora,
    origen: "bot",
    ...(sameStreak ? { intento: s.intento + 1 } : {}),
    now: ctx.now,
    canal: voz(ctx) ? "voz" : "whatsapp",
  });
  await ctx.reply(r.text);
}

registerPendingHandler(AGENDA_SIGUIENTE, async (ctx, step, raw) => {
  const s = step as AgendaSiguienteStep;
  const text = await heard(ctx, raw);
  if (text === null) return true;
  const t = fold(text);
  if (!t) return false;
  const company = await ctx.store.getCompany(s.companyId);
  if (!company) {
    await clearPending(ctx.store, ctx.from);
    await ctx.reply("Esa empresa ya no está en el padrón.");
    return true;
  }
  const cfg = agendaConfig();
  const name = shortName(company.razonSocial);
  if (SOLTAR_RE.test(t)) {
    await clearPending(ctx.store, ctx.from);
    const r = await soltarEmpresa(ctx.store, { companyId: company.id, user: ctx.user, now: ctx.now, canal: voz(ctx) ? "voz" : "whatsapp" });
    await ctx.reply(r.text);
    return true;
  }
  if (NO_NEXT_RE.test(t)) {
    await clearPending(ctx.store, ctx.from);
    await ctx.reply(`Listo. *${name}* queda sin próximo paso: aparece en *sin paso* hasta que le agendes algo.`);
    return true;
  }
  // "llamar el lunes", "WhatsApp el viernes", "mejor visitarlo el jueves 10am": otro tipo y/o fecha
  const p = parseAgendar(text, ctx.now);
  if (p && p.tipo !== "libre" && (p.fecha || p.tipo === "visita")) {
    if (p.tipo === "visita") {
      await clearPending(ctx.store, ctx.from);
      const cita = getPortalCommand("cita");
      const when = p.fecha ? `${limaDateKey(p.fecha.date).split("-").reverse().join("/")}${p.fecha.allDay ? "" : ` ${formatLimaTime(p.fecha.date)}`}` : "";
      if (cita) await cita(ctx, `${company.ruc} ${when}`.trim());
      return true;
    }
    if (fechaPasada(p.fecha!, ctx.now)) {
      await ctx.reply("Esa fecha ya pasó. Dime otra (o *no*).");
      return true;
    }
    const f = fechaDe(p.fecha!);
    await scheduleNext(ctx, s, company, p.tipo, { dueAt: new Date(f.dueAt), conHora: f.conHora });
    return true;
  }
  if (s.propuesta.kind === "paso") {
    const tipo = (s.propuesta.tipo ?? s.tipo) as NextActionTipo;
    if (!s.askDate && (isConfirmation(text) || YES_AGENDAR.test(text.trim()))) {
      await scheduleNext(ctx, s, company, tipo, { dueAt: new Date(s.propuesta.dueAt!), conHora: false });
      return true;
    }
    if (CHANGE_DATE.test(text.trim()) || /^otra(?:\s+fecha)?$/.test(t)) {
      await setPending(ctx.store, ctx.from, { ...s, askDate: true }, ctx.now);
      const body = `¿Para cuándo ${verbo(tipo)} a *${name}*? (p. ej. *el viernes*, *en 3 días*)`;
      await replyButtons(ctx, body, FECHA_BUTTONS, { fallback: body });
      return true;
    }
    const f = parseFechaAgenda(text, ctx.now);
    if (!f) return false;
    if (fechaPasada(f, ctx.now)) {
      await ctx.reply("Esa fecha ya pasó. Dime otra (o *no*).");
      return true;
    }
    const fd = fechaDe(f);
    await scheduleNext(ctx, s, company, tipo, { dueAt: new Date(fd.dueAt), conHora: fd.conHora });
    return true;
  }
  // "elegir": el número de la lista, la opción dicha o una fecha (el mismo canal)
  const opciones = s.propuesta.opciones ?? [];
  const n = /^(?:(?:la|el|opcion|nro|numero)\s+)?(\d{1,2})$/.exec(t);
  let id: string | null = n ? (opciones[parseInt(n[1], 10) - 1] ?? null) : null;
  if (!id) id = opciones.find((o) => t === fold(o.replace(/_/g, " ")) || t === fold(cfg.opcionesElegir.find((x) => x.id === o)?.etiqueta ?? "")) ?? null;
  if (!id) id = OPCION_RE.find(([o, re]) => opciones.includes(o) && re.test(t))?.[0] ?? null;
  if (!id) {
    const f = parseFechaAgenda(text, ctx.now);
    if (!f || fechaPasada(f, ctx.now)) return false;
    const fd = fechaDe(f);
    await scheduleNext(ctx, s, company, s.tipo as NextActionTipo, { dueAt: new Date(fd.dueAt), conHora: fd.conHora });
    return true;
  }
  if (id === "sondeo") {
    await clearPending(ctx.store, ctx.from);
    const sondeo = getPortalCommand("sondeo");
    if (sondeo) await sondeo(ctx, company.ruc);
    return true;
  }
  const op = cfg.opcionesElegir.find((o) => o.id === id);
  if (!op) return false;
  if (op.sinInteres) {
    const opp = await ctx.store.getOpenOpportunity(company.id);
    if (!opp) {
      await clearPending(ctx.store, ctx.from);
      await ctx.reply(`Anotado: *${name}* sin interés. No tenía oportunidad abierta.`);
      return true;
    }
    await pedirMotivoPerdida(ctx, company, opp.id);
    return true;
  }
  if (op.tipo === "visita") {
    // la visita pide día y hora como `cita` (invitación de calendario)
    await clearPending(ctx.store, ctx.from);
    const next = getCompanyAction("cita_sin_fecha");
    if (next) await next(ctx, company, { lugar: null, conTecnico: false });
    return true;
  }
  if (!op.tipo) return false;
  await scheduleNext(ctx, s, company, op.tipo as NextActionTipo, inDays(ctx.now, op.enDias, cfg.horaSinHora));
  return true;
});

registerPendingHandler(AGENDA_MOTIVO, async (ctx, step, raw) => {
  const s = step as AgendaMotivoStep;
  const text = await heard(ctx, raw);
  if (text === null) return true;
  const cfg = agendaConfig();
  const motivo = motivoPerdidaDe(text, cfg.motivosPerdida);
  if (!motivo) return false;
  await clearPending(ctx.store, ctx.from);
  const r = await perderOportunidad(ctx.store, { opportunityId: s.opportunityId, user: ctx.user, motivo, now: ctx.now, canal: voz(ctx) ? "voz" : "whatsapp" });
  const company = await ctx.store.getCompany(s.companyId);
  await ctx.reply(r.ok ? `✔ *${company ? shortName(company.razonSocial) : "La empresa"}*: ${r.text}` : r.text);
  return true;
});

registerPausable(AGENDA_SIGUIENTE, {
  async describe(ctx, step) {
    const s = step as AgendaSiguienteStep;
    const c = await ctx.store.getCompany(s.companyId).catch(() => null);
    return { companyId: s.companyId, label: `siguiente paso con ${c ? shortName(c.razonSocial) : "la empresa"}`, missing: s.propuesta.texto ? `propuesto: ${s.propuesta.texto}` : "falta elegir" };
  },
  async resume(ctx, step, prefix) {
    const s = step as AgendaSiguienteStep;
    const opts = s.propuesta.kind === "paso" ? `Propongo: *${s.propuesta.texto}*. Responde *sí*, otra fecha o *no*.` : `Elige: ${(s.propuesta.opciones ?? []).map((o, i) => `*${i + 1}.* ${agendaConfig().opcionesElegir.find((x) => x.id === o)?.etiqueta ?? "Completar sondeo"}`).join(" · ")}`;
    await askAgain(ctx, step, prefix, `¿Qué sigue? ${opts}`);
  },
  ayuda: (_ctx, step) => { const s = step as AgendaSiguienteStep; return s.propuesta.kind === "paso" ? { esperaba: "*sí*, otra fecha o *no*", ejemplo: "el viernes", opciones: [{ id: "sí", title: "Sí, agendar" }, { id: "otra fecha", title: "Otra fecha" }, { id: "no", title: "No, por ahora" }] } : { esperaba: "una de las opciones o una fecha", ejemplo: "llamar el lunes", opciones: (s.propuesta.opciones ?? []).slice(0, 8).map((o, i) => ({ id: String(i + 1), title: (agendaConfig().opcionesElegir.find((x) => x.id === o)?.etiqueta ?? "Completar sondeo").slice(0, 20) })) }; },
});
registerPausable(AGENDA_MOTIVO, {
  async describe(ctx, step) {
    const s = step as AgendaMotivoStep;
    const c = await ctx.store.getCompany(s.companyId).catch(() => null);
    return { companyId: s.companyId, label: `sin interés de ${c ? shortName(c.razonSocial) : "la empresa"}`, missing: "falta el motivo" };
  },
  async resume(ctx, step, prefix) {
    const cfg = agendaConfig();
    await askAgain(ctx, step, prefix, `¿Por qué no le interesa? ${cfg.motivosPerdida.map((m, i) => `*${i + 1}.* ${m.etiqueta}`).join(" · ")}`);
  },
  ayuda: () => ({ esperaba: "el motivo", ejemplo: "ya tiene proveedor", opciones: agendaConfig().motivosPerdida.slice(0, 8).map((m, i) => ({ id: String(i + 1), title: m.etiqueta.slice(0, 20) })) }),
});

// ── pendientes y sin paso ──

const MAX_LIST = 10;

function taskLine(t: AgendaTask): string {
  const cfg = agendaConfig();
  const who = t.razonSocial ? shortName(t.razonSocial) : "";
  const when = t.diasAtraso > 0 ? `hace ${t.diasAtraso} ${t.diasAtraso === 1 ? "día" : "días"}` : t.conHora ? `hoy ${formatLimaTime(t.dueAt)}` : "hoy";
  const intento = t.intento > 1 && t.tipo !== "visita" ? ` · ${t.intento}.º intento` : "";
  const fuiste = t.fuiste && who ? ` — ¿Fuiste? *visité ${who}* o *no fui a ${who}*` : "";
  return `• ${iconoDe(t.tipo)} ${t.titulo || tipoLabel(cfg, t.tipo)}${who ? ` *${who}*` : ""}${t.nota && t.tipo !== "visita" ? ` — ${t.nota.slice(0, 60)}` : ""} _(${when}${intento})_${fuiste}`;
}

registerPortalCommand("pendientes", async (ctx) => {
  const data = await loadAgenda(ctx.store, ctx.user, { now: ctx.now, sugerencias: false });
  const link = `${portalBaseUrl(ctx.env)}/portal/agenda`;
  if (!data.atrasadas.length) {
    await ctx.reply(`👌 No tienes nada atrasado. Escribe *agenda* para ver lo de hoy.\n${link}`);
    return;
  }
  const lines = [`⚠️ *Atrasadas* (${data.atrasadas.length})`, ...data.atrasadas.slice(0, MAX_LIST).map(taskLine)];
  if (data.atrasadas.length > MAX_LIST) lines.push(`• …y ${data.atrasadas.length - MAX_LIST} más`);
  lines.push("", "Para registrar cómo te fue, cuéntamelo (_llamé a Ancro, no contestó_) o hazlo en la Agenda:", link);
  await ctx.reply(lines.join("\n"));
});

registerPortalCommand("sin_paso", async (ctx) => {
  const data = await loadAgenda(ctx.store, ctx.user, { now: ctx.now, sugerencias: false });
  const link = `${portalBaseUrl(ctx.env)}/portal/agenda`;
  if (!data.sinProximoPaso.length) {
    await ctx.reply("👌 Todas tus empresas tienen un próximo paso.");
    return;
  }
  // corrida U: cada una con su etapa (Asignada · sin agendar, Contactada…: la misma etiqueta que el portal)
  const shown = data.sinProximoPaso.slice(0, MAX_LIST);
  const etapas = await etapasPorEmpresa(ctx.store, shown.map((s) => ({ id: s.companyId, ownerUserId: ctx.user.id })), { now: ctx.now }).catch(() => new Map<number, Etapa>());
  const list = shown.map((s) => `• ${shortName(s.razonSocial)}${etapas.get(s.companyId) ? ` — ${etapas.get(s.companyId)!.label}` : ""}`);
  const first = shortName(data.sinProximoPaso[0].razonSocial);
  const lines = [`🧭 *Sin próximo paso* (${data.sinProximoPaso.length})`, ...list];
  if (data.sinProximoPaso.length > MAX_LIST) lines.push(`• …y ${data.sinProximoPaso.length - MAX_LIST} más`);
  lines.push("", `Agéndales algo (escrito o por voz): _llamar a ${first} mañana_, _WhatsApp a ${first} el viernes_.`, link);
  await ctx.reply(lines.join("\n"));
});

