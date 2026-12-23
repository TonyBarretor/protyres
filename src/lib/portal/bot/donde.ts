/**
 * Corrida T (2b, 2d-bis) — "¿en qué estábamos?" / "dónde me quedé" (escrito o por voz) y el aviso al volver tras una
 * interrupción. La memoria del bot son los datos del portal, no el chat: tres capas, de la más corta a la más duradera.
 *
 *  1. Lo que está a medias en el chat: el paso en curso y los procesos en pausa (state.ts / pause.ts), con su vencimiento.
 *  2. Contexto corto: la última empresa mencionada (bot/contexto.ts, 30 min).
 *  3. La Agenda y la ficha (loadAgenda del vendedor que escribe; nunca las de otro): lo vencido y lo de hoy (máximo
 *     `maxAgendaDonde`, con un botón por tarea que la abre: `lo de <RUC>`) y lo que falta por empresa (sondeo incompleto,
 *     centro de compra, pedido por registrar; la tarea "Pedir OC" de la parte A sale como una tarea más de la Agenda).
 *
 * resumenTresCapas(ctx) es el mismo resumen en texto corto, sin botones: lo usa el intérprete (parte C) como contexto.
 *
 * Al volver (avisoAlVolver, desde routePortal): si pasaron más de `interrupcionMinutos` desde el último mensaje y hay
 * algo a medias, una línea "📍 Estábamos en: pedido de ZBUSS, falta la fecha de entrega" antes de atender el mensaje; sin
 * nada a medias, si hay tareas vencidas o para la próxima hora, una línea de la Agenda (como mucho una vez cada
 * `avisoAgendaHoras`).
 */
import type { ListRow } from "../../whatsapp/interactive";
import { loadAgenda, type AgendaData } from "../agenda/load";
import type { AgendaTask } from "../agenda/select";
import { agendaConfig } from "../agenda/settings";
import { tipoConfig, tipoLabel } from "../agenda/config";
import type { Company, PortalConversation } from "../store/types";
import { formatLimaDateTime, formatLimaTime } from "../ui/time";
import { shortName } from "./companies";
import { conversacionConfig } from "./conversacion-config";
import { setResumenTresCapas } from "./interprete";
import { venceLinea } from "./pausa-vence";
import { ultimaEmpresa } from "./contexto";
import { SIN_PASO_BUTTONS } from "./no-entendi";
import { getPausable, registerPortalCommand, replyButtons, replyList, type DropContext, type PortalContext } from "./registry";
import { pausedExpired, pausedOf, pausedUntil, pendingOf, type PausedProcess, type PendingStep } from "./state";

const unwrap = (step: PendingStep | null): PendingStep | null => (step?.kind === "route_choice" ? ((step.prev as PendingStep | null) ?? null) : step);

export interface EnCurso {
  label: string;
  missing: string;
}

export interface TresCapas {
  enCurso: EnCurso | null;
  pausa: PausedProcess[];
  empresa: Company | null;
  /** Vencidas primero, luego las de hoy (ya cortadas a maxAgendaDonde). */
  agenda: AgendaTask[];
  /** Cuántas había en total (vencidas + hoy). */
  agendaTotal: number;
  /** "ZBUSS: completar el sondeo (faltan 3 clave)". */
  porEmpresa: { companyId: number; texto: string }[];
  /** RUC de las empresas de las tareas (para los botones). */
  rucs: Map<number, string>;
}

/** Lo que está a medias en el chat (capa 1): el paso en curso descrito como en la pausa. */
export async function enCursoDe(dctx: DropContext, step: PendingStep | null): Promise<EnCurso | null> {
  const real = unwrap(step);
  const pz = real ? getPausable(real.kind) : undefined;
  if (!real || !pz) return null;
  const info = await pz.describe(dctx, real).catch(() => null);
  return info ? { label: info.label, missing: info.missing } : null;
}

async function agendaDe(ctx: PortalContext): Promise<AgendaData | null> {
  return loadAgenda(ctx.store, ctx.user, { now: ctx.now }).catch((err: Error) => {
    ctx.log(`portal: no pude leer la agenda para «en qué estábamos»: ${err.message}`);
    return null;
  });
}

/** Las tres capas para el vendedor que escribe. */
export async function tresCapas(ctx: PortalContext, conv?: PortalConversation | null): Promise<TresCapas> {
  const c = conv === undefined ? await ctx.store.getPortalConversation(ctx.from).catch(() => null) : conv;
  const dctx: DropContext = { store: ctx.store, from: ctx.from, now: ctx.now, log: ctx.log };
  const [enCurso, empresa, agenda] = await Promise.all([
    enCursoDe(dctx, pendingOf(c, ctx.now)),
    ultimaEmpresa(ctx.store, c, ctx.now).then((u) => u.company ?? u.duda[0] ?? null).catch(() => null),
    agendaDe(ctx),
  ]);
  const cfg = conversacionConfig();
  const hoy = agenda ? [...agenda.atrasadas, ...agenda.hoy.grupos.flatMap((g) => g.tareas).sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime())] : [];
  const tareas = hoy.filter((t) => t.estado === "pendiente");
  const shown = tareas.slice(0, cfg.maxAgendaDonde);
  const porEmpresa = (agenda?.hoy.paraAvanzar ?? []).slice(0, 3).map((t) => ({ companyId: t.companyId!, texto: `${t.razonSocial ? shortName(t.razonSocial) : "Empresa"}: ${t.nota ?? t.titulo}` }));
  const ids = [...new Set([...shown, ...(agenda?.hoy.paraAvanzar ?? []).slice(0, 3)].map((t) => t.companyId).filter((x): x is number => x !== null))];
  const companies = ids.length ? await ctx.store.getCompaniesByIds(ids).catch(() => [] as Company[]) : [];
  return {
    enCurso,
    pausa: pausedOf(c).filter((p) => !pausedExpired(p, ctx.now)),
    empresa,
    agenda: shown,
    agendaTotal: tareas.length,
    porEmpresa,
    rucs: new Map(companies.map((x) => [x.id, x.ruc])),
  };
}

const icono = (tipo: string) => tipoConfig(agendaConfig(), tipo).icono || "🗓️";

function tareaLinea(t: AgendaTask): string {
  const who = t.razonSocial ? ` *${shortName(t.razonSocial)}*` : "";
  const when = t.atrasada ? (t.diasAtraso > 0 ? `vencida hace ${t.diasAtraso} ${t.diasAtraso === 1 ? "día" : "días"}` : `vencida, ${formatLimaTime(t.dueAt)}`) : t.conHora ? `hoy ${formatLimaTime(t.dueAt)}` : "hoy";
  return `• ${t.atrasada ? "⚠️" : icono(t.tipo)} ${t.titulo || tipoLabel(agendaConfig(), t.tipo)}${who}${t.nota && t.tipo !== "visita" ? ` — ${t.nota.length > 60 ? `${t.nota.slice(0, 59).trimEnd()}…` : t.nota}` : ""} _(${when})_`;
}

/** El texto de "¿en qué estábamos?" (sin botones). */
export function dondeTexto(capas: TresCapas, now: Date = new Date()): string {
  const out: string[] = ["📍 *En qué estábamos*"];
  const chat: string[] = [];
  if (capas.enCurso) chat.push(`• En curso: ${capas.enCurso.label} — ${capas.enCurso.missing}`);
  // parte D: "*vence hoy* a las 10:00" / "vence 24/12 10:00" (con la prórroga ya contada)
  for (const p of capas.pausa) chat.push(`• ⏸ *${p.ref}.* ${p.label} — ${p.missing} _(${venceLinea(p, now)})_`);
  out.push(chat.length ? "*En el chat:*" : "*En el chat:* nada a medias.");
  out.push(...chat);
  if (capas.empresa) out.push(`*Hablábamos de:* ${shortName(capas.empresa.razonSocial)}`);
  if (capas.agenda.length) {
    out.push(`*Agenda (vencido y hoy):*`, ...capas.agenda.map((t) => tareaLinea(t)));
    if (capas.agendaTotal > capas.agenda.length) out.push(`• …y ${capas.agendaTotal - capas.agenda.length} más: escribe *agenda*`);
  } else out.push("*Agenda:* nada vencido ni para hoy.");
  if (capas.porEmpresa.length) out.push("*Falta por empresa:*", ...capas.porEmpresa.map((p) => `• ${p.texto}`));
  return out.join("\n");
}

/** Botones / filas de "¿en qué estábamos?": seguir lo en curso, continuar lo pausado y abrir las tareas. */
export function dondeFilas(capas: TresCapas): ListRow[] {
  const rows: ListRow[] = [];
  if (capas.enCurso) rows.push({ id: "repetir la pregunta", title: "Seguir lo en curso", description: capas.enCurso.label.slice(0, 72) });
  for (const p of capas.pausa) rows.push({ id: `continuar ${p.ref}`, title: `Continuar ${p.ref}`, description: p.label.slice(0, 72) });
  const seen = new Set<number>();
  for (const t of capas.agenda) {
    if (t.companyId === null || seen.has(t.companyId) || !capas.rucs.get(t.companyId)) continue;
    seen.add(t.companyId);
    rows.push({ id: `lo de ${capas.rucs.get(t.companyId)}`, title: `${t.titulo || tipoLabel(agendaConfig(), t.tipo)} ${t.razonSocial ? shortName(t.razonSocial) : ""}`.trim().slice(0, 24), description: t.atrasada ? "vencida" : "hoy" });
  }
  return rows.slice(0, 10);
}

/** "¿en qué estábamos?": las tres capas con botones. */
export async function responderDonde(ctx: PortalContext): Promise<void> {
  const capas = await tresCapas(ctx);
  const body = dondeTexto(capas, ctx.now);
  const rows = dondeFilas(capas);
  if (!rows.length) {
    await replyButtons(ctx, `${body}\n\n¿Qué hacemos?`, SIN_PASO_BUTTONS.slice(1), { fallback: `${body}\n\n¿Qué hacemos? Escribe *agenda* o *ayuda portal*.` });
    return;
  }
  if (rows.length <= 3) {
    await replyButtons(
      ctx,
      body,
      rows.map((r) => ({ id: r.id, title: r.title.slice(0, 20) })),
      { fallback: `${body}\n\nResponde: ${rows.map((r) => `*${r.id}*`).join(", ")}.` },
    );
    return;
  }
  await replyList(ctx, body, "Elegir", rows, { fallback: `${body}\n\nResponde: ${rows.map((r) => `*${r.id}*`).join(", ")}.` });
}

registerPortalCommand("donde", async (ctx) => responderDonde(ctx));

// parte C: el intérprete con modelo recibe este resumen como contexto (solo del vendedor que escribe)
setResumenTresCapas((ctx) => resumenTresCapas(ctx));

/** Resumen corto de las tres capas para el intérprete (parte C): solo del vendedor que escribe. */
export async function resumenTresCapas(ctx: PortalContext): Promise<string> {
  const capas = await tresCapas(ctx);
  const lines: string[] = [];
  if (capas.enCurso) lines.push(`En curso: ${capas.enCurso.label} (${capas.enCurso.missing}).`);
  for (const p of capas.pausa) lines.push(`En pausa ${p.ref}: ${p.label} (${p.missing}).`);
  if (capas.empresa) lines.push(`Última empresa mencionada: ${capas.empresa.razonSocial}.`);
  for (const t of capas.agenda) lines.push(`Agenda: ${t.titulo || t.tipo}${t.razonSocial ? ` ${t.razonSocial}` : ""} ${t.atrasada ? "vencida" : "hoy"}${t.conHora ? ` ${formatLimaTime(t.dueAt)}` : ""}.`);
  for (const p of capas.porEmpresa) lines.push(`Falta: ${p.texto}.`);
  return lines.join("\n") || "Nada a medias ni pendiente.";
}

// ── al volver tras una interrupción ──

/** "📍 Estábamos en: pedido de ZBUSS, falta la fecha de entrega" (el en curso; si no, el último en pausa). */
export function estabamosLinea(enCurso: EnCurso | null, pausa: PausedProcess[]): string | null {
  if (enCurso) return `📍 Estábamos en: ${enCurso.label}, ${enCurso.missing}.${pausa.length ? ` Además tienes ${pausa.length} en pausa (*en qué estábamos* para verlos).` : ""}`;
  const last = pausa[pausa.length - 1];
  if (!last) return null;
  return `📍 Estábamos en: ${last.label}, ${last.missing} (en pausa: *continuar ${last.ref}*).${pausa.length > 1 ? ` Tienes ${pausa.length} en pausa (*en qué estábamos*).` : ""}`;
}

/** Línea de la Agenda al volver sin nada a medias: vencidas o con hora en la próxima hora. null = nada que decir. */
export function agendaLinea(agenda: AgendaData, now: Date, proximosMin: number): string | null {
  const vencidas = agenda.atrasadas.filter((t) => t.estado === "pendiente");
  const hasta = now.getTime() + proximosMin * 60_000;
  const pronto = agenda.pendientes.filter((t) => t.estado === "pendiente" && !t.atrasada && t.conHora && t.dueAt.getTime() >= now.getTime() && t.dueAt.getTime() <= hasta);
  if (!vencidas.length && !pronto.length) return null;
  const parts: string[] = [];
  if (vencidas.length) parts.push(`${vencidas.length} ${vencidas.length === 1 ? "tarea vencida" : "tareas vencidas"}`);
  if (pronto.length) {
    const t = pronto[0];
    parts.push(`${t.titulo || tipoLabel(agendaConfig(), t.tipo)}${t.razonSocial ? ` ${shortName(t.razonSocial)}` : ""} a las ${formatLimaTime(t.dueAt)}${pronto.length > 1 ? ` (+${pronto.length - 1})` : ""}`);
  }
  return `🗓️ En tu Agenda: ${parts.join(" · ")}. Escribe *en qué estábamos* para verlas.`;
}
