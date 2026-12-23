/**
 * Corrida T (parte D, 2d-ter) — aviso antes de que venza un proceso en pausa del bot (bot/pause.ts: se descarta a las 48 h).
 * Antes de que eso pase, el vendedor recibe UN aviso por proceso: "⏳ Quedó a medias: *pedido de ZBUSS* (falta fecha de
 * entrega). Se descarta *mañana a las 10:00*. ¿Lo continúas?" con *Continuar* (`continuar 2`), *Guardar 48 h más*
 * (`prorrogar 2`, una sola prórroga) y *Descartar* (`descartar 2`). Nunca se descarta nada sin haber intentado avisar.
 *
 * Cuándo toca (planAviso, puro, con reloj inyectado):
 *   - falta menos de AVISO_ANTES_MS (24 h) para que venza; o, sin dispositivo, la ventana de 24 h de WhatsApp (desde el
 *     último mensaje del vendedor) se cierra en menos de MARGEN_VENTANA_MS (2 h): se aprovecha el mensaje gratis antes de
 *     que haga falta la plantilla (no a la hora 47);
 *   - solo de 8:00 a 20:00 de Lima (HORARIO); un día sin avisos del vendedor espera a la mañana siguiente si el proceso
 *     sigue vivo a esa hora.
 * Canales, en este orden (el primero que entrega gana; los demás no se intentan):
 *   0. notificación del portal en el teléfono (notifyUser, tipo pausa_vence), si el vendedor tiene un dispositivo activo;
 *   1. WhatsApp libre, si la ventana de 24 h está abierta;
 *   2. la plantilla de WhatsApp, si WHATSAPP_TEMPLATE_RECORDATORIO y WHATSAPP_TEMPLATE_LANG están (pausa-plantilla.ts; si
 *      no, se salta sin error);
 *   3. correo (notifyUser), si tiene correo, con el enlace firmado /r/<token> (pausa-enlace.ts): Continuar abre el chat del
 *      bot con `continuar 2` escrito; Guardar 48 h más y Descartar se confirman en la página.
 *   Siempre: el proceso sigue en "¿en qué estábamos?", en `hoy`, en la Agenda y en el resumen de la mañana con "vence hoy".
 * Si ningún canal entrega (sin dispositivo, ventana cerrada, sin plantilla ni correo), la marca queda en "reintentar" y se
 * vuelve a mirar en el siguiente disparo (por ejemplo, cuando el vendedor escribe y se abre la ventana).
 *
 * Idempotencia: una marca por proceso en pause_notices (número, referencia y hora de la pausa), reservada de forma atómica
 * antes de enviar; dos disparos a la vez avisan una sola vez. La prórroga cambia la hora de la pausa: el proceso prorrogado
 * tiene su propio aviso (ya sin el botón de prórroga).
 *
 * Disparos (Vercel Hobby: un solo cron al día; no hay cron por hora): (a) cada mensaje entrante de cualquier vendedor
 * (pausaVenceAlMensaje, una línea en bot/index.ts; después de responder, a lo más una vez por minuto por instancia), (b)
 * el cron diario y el de avisos (correrDisparador) y (c) al abrir el portal (avisosAlUsar de la Agenda, que corre
 * correrDisparador).
 */
import { botWhatsapp } from "../auth/access";
import { atLimaHour } from "../agenda/fechas";
import { canalPush, notifyUser } from "../avisos/notify";
import { avisosGenerales, esDiaSinAvisos, limaMinutes, prefsDe } from "../avisos/prefs";
import { digits } from "../store/shared";
import type { PortalStore, PortalUser } from "../store/types";
import { addDays, formatLimaShort, formatLimaTime, limaDateKey } from "../ui/time";
import { fold } from "../../tyre/brands";
import { interactiveAsText, portalButtons, type ReplyButton } from "../../whatsapp/interactive";
import { enlacePausa, leerEnlacePausa } from "./pausa-enlace";
import { enviarPlantilla, plantillaConfig } from "./pausa-plantilla";
import { DISCARDED, discardPaused, findPaused } from "./pause";
import { replyButtons, type PortalContext } from "./registry";
import { PAUSED_TTL_MS, pausedExpired, pausedOf, pausedUntil, removePaused, type PausedProcess, type PortalConvState } from "./state";

type Env = Record<string, string | undefined>;

/** Se avisa cuando falta menos de esto para que venza. */
export const AVISO_ANTES_MS = 24 * 3600_000;
/** WhatsApp deja escribir sin plantilla durante esto desde el último mensaje del vendedor. */
export const VENTANA_MS = 24 * 3600_000;
/** Sin dispositivo, el WhatsApp libre sale cuando faltan menos de esto para que se cierre la ventana. */
export const MARGEN_VENTANA_MS = 2 * 3600_000;
/** Horario del aviso (minutos de Lima, [desde, hasta)). */
export const HORARIO = { desde: 8 * 60, hasta: 20 * 60 };
/** Disparo por mensaje entrante: a lo más una vez por esto por instancia. */
export const AL_MENSAJE_MIN_MS = 60_000;

const ROLES = new Set(["vendedor", "supervisor", "admin"]);

/** Un proceso en pausa con su prórroga (campos opcionales: los procesos de antes no los traen). */
export type PausaConProrroga = PausedProcess & { prorrogado?: boolean; pausadoPrimero?: string };

export const prorrogaUsada = (p: PausedProcess): boolean => !!(p as PausaConProrroga).prorrogado;

// ── textos ──

export function enHorarioPausa(now: Date): boolean {
  const m = limaMinutes(now);
  return m >= HORARIO.desde && m < HORARIO.hasta;
}

const DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

/** "hoy a las 10:00", "mañana a las 10:00", "el jue 24/12 a las 10:00" (hora de Lima). */
export function cuandoVence(vence: Date, now: Date): string {
  const hora = formatLimaTime(vence);
  const d = limaDateKey(vence);
  if (d === limaDateKey(now)) return `hoy a las ${hora}`;
  if (d === limaDateKey(addDays(now, 1))) return `mañana a las ${hora}`;
  const wd = DIAS[new Date(`${d}T12:00:00Z`).getUTCDay()];
  return `el ${wd} ${d.slice(8, 10)}/${d.slice(5, 7)} a las ${hora}`;
}

/** Para las listas (resumen de la mañana, `hoy`): "*vence hoy* a las 10:00" o "vence 24/12/2026 10:00". */
export function venceLinea(p: Pick<PausedProcess, "pausedAt">, now: Date): string {
  const v = pausedUntil(p);
  return limaDateKey(v) === limaDateKey(now) ? `*vence hoy* a las ${formatLimaTime(v)}` : `vence ${formatLimaShort(v)} ${formatLimaTime(v)}`;
}

export function textoAviso(p: PausedProcess, now: Date): string {
  const extra = prorrogaUsada(p) ? "\n_Ya usaste la prórroga de 48 h._" : "";
  return `⏳ Quedó a medias: *${p.label}* (${p.missing}). Se descarta *${cuandoVence(pausedUntil(p), now)}*. ¿Lo continúas?${extra}`;
}

/** Continuar / Guardar 48 h más (si no se usó la prórroga) / Descartar. */
export function botonesAviso(p: PausedProcess): ReplyButton[] {
  return [
    { id: `continuar ${p.ref}`, title: "Continuar" },
    ...(prorrogaUsada(p) ? [] : [{ id: `prorrogar ${p.ref}`, title: "Guardar 48 h más" }]),
    { id: `descartar ${p.ref}`, title: "Descartar" },
  ];
}

/** wa.me del bot con el texto escrito, o null si no hay número configurado. */
export function chatBot(texto: string, env: Env): string | null {
  const n = botWhatsapp(env);
  return n.length >= 8 ? `https://wa.me/${n}?text=${encodeURIComponent(texto)}` : null;
}

// ── cuándo y por dónde (puro) ──

export type CanalPausa = "push" | "whatsapp" | "plantilla" | "correo";

export type PlanAviso = { avisar: true; canales: CanalPausa[] } | { avisar: false; motivo: "vencido" | "fuera_de_horario" | "aun_no" };

export function planAviso(i: { now: Date; vence: Date; ultimoEntrante: Date | null; hayDispositivo: boolean }): PlanAviso {
  const t = i.now.getTime();
  const v = i.vence.getTime();
  if (t >= v) return { avisar: false, motivo: "vencido" };
  if (!enHorarioPausa(i.now)) return { avisar: false, motivo: "fuera_de_horario" };
  const toca = v - t <= AVISO_ANTES_MS;
  const cierre = i.ultimoEntrante ? i.ultimoEntrante.getTime() + VENTANA_MS : null;
  const abierta = cierre !== null && t < cierre;
  const porCerrar = abierta && t >= cierre - MARGEN_VENTANA_MS;
  if (i.hayDispositivo) return toca ? { avisar: true, canales: abierta ? ["push", "whatsapp", "plantilla", "correo"] : ["push", "plantilla", "correo"] } : { avisar: false, motivo: "aun_no" };
  if (abierta && (toca || porCerrar)) return { avisar: true, canales: ["whatsapp", "plantilla", "correo"] };
  if (toca) return { avisar: true, canales: ["plantilla", "correo"] };
  return { avisar: false, motivo: "aun_no" };
}

// ── la revisión (los tres disparos) ──

/** WhatsApp libre a un número (botones; si no se puede, texto). Lanza si WhatsApp lo rechaza (fuera de la ventana). */
export interface WaSender {
  enviar(to: string, body: string, buttons: ReplyButton[]): Promise<void>;
}

export interface RevisarDeps {
  now?: Date;
  env?: Env;
  log?: (m: string) => void;
  /** true: no envía ni marca; dice qué haría. */
  dryRun?: boolean;
  /** Solo estos usuarios (pruebas). */
  userIds?: number[];
  /** WhatsApp libre. undefined: Graph API desde el entorno (nunca con VITEST); null: sin WhatsApp libre. */
  whatsapp?: WaSender | null;
  /** Hora del último mensaje del vendedor (la ventana de 24 h). Por defecto, la tabla messages. */
  ultimoEntrante?: (phone: string) => Promise<Date | null>;
  /** Para la plantilla (Graph API). */
  fetch?: typeof fetch;
}

export interface RevisarResumen {
  revisados: number;
  avisos: { userId: number; ref: string; canal: CanalPausa; simulado?: true }[];
  omitidos: Record<string, number>;
  errores: string[];
}

/** El último mensaje del vendedor según el registro de mensajes (messages; las filas "route" y "transcript" no cuentan). */
async function ultimoEntranteDeMensajes(phone: string): Promise<Date | null> {
  const { getStore } = await import("../../store");
  const rows = await (await getStore()).listMessages(phone, 40);
  for (let i = rows.length - 1; i >= 0; i--) {
    const m = rows[i];
    if (m.direction === "in" && m.kind !== "route" && m.kind !== "transcript") return new Date(m.createdAt);
  }
  return null;
}

/** WhatsApp libre por la Graph API (como el cron diario: lo enviado queda en messages). */
async function whatsappDeEntorno(env: Env, log: (m: string) => void): Promise<WaSender | null> {
  if (env.VITEST || process.env.VITEST || !env.WHATSAPP_TOKEN || !env.WHATSAPP_PHONE_NUMBER_ID) return null;
  const [{ GraphWhatsAppClient }, { LoggingWhatsAppClient }, { getStore }, { deliverInteractive }] = await Promise.all([
    import("../../whatsapp/client"),
    import("../../whatsapp/logging-client"),
    import("../../store"),
    import("../../whatsapp/interactive"),
  ]);
  const client = new LoggingWhatsAppClient(new GraphWhatsAppClient({ token: env.WHATSAPP_TOKEN, phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID, version: env.GRAPH_API_VERSION || "v22.0" }), await getStore(), log);
  return {
    enviar: async (to, body, buttons) => {
      await deliverInteractive({ type: "button", body, buttons: portalButtons(buttons) }, { send: (m) => client.sendInteractive(to, m), sendText: (b) => client.sendText(to, b), log });
    },
  };
}

/** Clave del aviso en reminder_sends (teléfono y correo, por notifyUser). */
const avisoKey = (phone: string, p: PausedProcess) => `pausa:${phone}:${p.ref}:${p.pausedAt}`;

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** El enlace firmado del proceso (null sin PORTAL_SESSION_SECRET). Vale hasta su vencimiento más una prórroga. */
function enlaceDe(user: PortalUser, p: PausedProcess, env: Env): string | null {
  try {
    return enlacePausa({ userId: user.id, ref: p.ref, pausedAt: p.pausedAt, vence: new Date(pausedUntil(p).getTime() + PAUSED_TTL_MS), env });
  } catch {
    return null;
  }
}

/** El correo del aviso (Continuar abre el chat del bot; Guardar y Descartar, la página del enlace). */
export function correoAviso(user: PortalUser, p: PausedProcess, now: Date, env: Env): { subject: string; html: string; text: string } {
  const cuando = cuandoVence(pausedUntil(p), now);
  const enlace = enlaceDe(user, p, env);
  const chat = chatBot(`continuar ${p.ref}`, env);
  const links: { label: string; href: string }[] = [];
  if (chat ?? enlace) links.push({ label: "Continuar", href: (chat ?? enlace)! });
  if (enlace && !prorrogaUsada(p)) links.push({ label: "Guardar 48 h más", href: enlace });
  if (enlace) links.push({ label: "Descartar", href: enlace });
  const btn = (l: { label: string; href: string }, i: number) =>
    `<a href="${esc(l.href)}" style="display:inline-block;margin:4px 6px 4px 0;padding:10px 14px;border-radius:8px;text-decoration:none;font-weight:600;${i === 0 ? "background:#f5b400;color:#16181c" : "background:#16181c;color:#fff"}">${esc(l.label)}</a>`;
  const subject = `Se descarta ${cuando}: ${p.label}`;
  const linea = `Quedó a medias en el bot: ${p.label} (${p.missing}). Se descarta ${cuando} (hora de Lima) si no lo retomas.${prorrogaUsada(p) ? " Ya usaste la prórroga de 48 h." : ""}`;
  const pie = "Portal 360 Tyres · cambia tus avisos en el portal, sección Avisos.";
  return {
    subject,
    html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.45;color:#16181c;max-width:520px"><p style="font-size:18px;margin:0 0 8px"><b>${esc(cap(subject))}</b></p><p style="margin:0 0 8px">${esc(linea)}</p><p>${links.map(btn).join("")}</p><p style="color:#666;font-size:13px">También puedes escribirle al bot <b>continuar ${esc(p.ref)}</b> o <b>descartar ${esc(p.ref)}</b>. ${esc(pie)}</p></div>`,
    text: `${cap(subject)}\n${linea}\n${links.map((l) => `${l.label}: ${l.href}`).join("\n")}\nTambién puedes escribirle al bot «continuar ${p.ref}» o «descartar ${p.ref}».\n\n${pie}`,
  };
}

/** La mañana siguiente a las 8:00 de Lima. */
function mananaALas8(now: Date): Date {
  return atLimaHour(limaDateKey(addDays(now, 1)), "08:00") ?? addDays(now, 1);
}

interface Rev {
  now: Date;
  env: Env;
  log: (m: string) => void;
  dryRun: boolean;
  out: RevisarResumen;
  whatsapp: () => Promise<WaSender | null>;
  ultimoEntrante: (phone: string) => Promise<Date | null>;
  fetch?: typeof fetch;
  gen: Awaited<ReturnType<typeof avisosGenerales>> | null;
}

const omitir = (out: RevisarResumen, motivo: string) => (out.omitidos[motivo] = (out.omitidos[motivo] ?? 0) + 1);

/**
 * Revisa los procesos en pausa de todos los vendedores activos y avisa los que tocan. Nunca lanza por un usuario (lo
 * anota en `errores`). Fuera de 8:00–20:00 de Lima no lee nada.
 */
export async function revisarPausas(store: PortalStore, deps: RevisarDeps = {}): Promise<RevisarResumen> {
  const now = deps.now ?? new Date();
  const env = deps.env ?? (process.env as Env);
  const log = deps.log ?? (() => undefined);
  const out: RevisarResumen = { revisados: 0, avisos: [], omitidos: {}, errores: [] };
  if (!enHorarioPausa(now)) {
    omitir(out, "fuera_de_horario");
    return out;
  }
  let wa: Promise<WaSender | null> | null = null;
  const rev: Rev = {
    now,
    env,
    log,
    dryRun: !!deps.dryRun,
    out,
    whatsapp: () => (wa ??= deps.whatsapp !== undefined ? Promise.resolve(deps.whatsapp) : whatsappDeEntorno(env, log)),
    // en las pruebas nunca se lee el registro de mensajes real (cada prueba pasa el suyo)
    ultimoEntrante: deps.ultimoEntrante ?? (env.VITEST || process.env.VITEST ? async () => null : ultimoEntranteDeMensajes),
    fetch: deps.fetch,
    gen: null,
  };
  const users = (await store.listUsers()).filter((u) => u.activo && !!digits(u.whatsapp) && ROLES.has(u.rol) && (!deps.userIds || deps.userIds.includes(u.id)));
  for (const u of users) {
    try {
      await revisarUsuario(store, u, rev);
    } catch (err) {
      out.errores.push(`${u.nombre}: ${(err as Error).message}`);
      log(`pausa: ${u.nombre}: ${(err as Error).message}`);
    }
  }
  return out;
}

async function revisarUsuario(store: PortalStore, user: PortalUser, rev: Rev): Promise<void> {
  const { now, out } = rev;
  const phone = digits(user.whatsapp);
  const list = pausedOf(await store.getPortalConversation(phone)).filter((p) => !pausedExpired(p, now));
  if (!list.length) return;
  // lecturas perezosas: solo si algún proceso las necesita
  let ultimo: Promise<Date | null> | null = null;
  let disp: Promise<boolean> | null = null;
  const getUltimo = () => (ultimo ??= rev.ultimoEntrante(phone).catch(() => null));
  const getDisp = () =>
    (disp ??= (async () => {
      const ch = await canalPush();
      if (!ch || !ch.available(rev.env)) return false;
      return (await store.listPushSubscriptions({ userId: user.id })).length > 0;
    })().catch(() => false));
  for (const p of list) {
    out.revisados++;
    const vence = pausedUntil(p);
    const mark = await store.getPauseNotice(phone, p.ref, p.pausedAt);
    if (mark && mark.estado === "enviado") {
      omitir(out, "ya_avisado");
      continue;
    }
    const plan = planAviso({ now, vence, ultimoEntrante: await getUltimo(), hayDispositivo: await getDisp() });
    if (!plan.avisar) {
      omitir(out, plan.motivo);
      continue;
    }
    // día sin avisos del vendedor: se espera a la mañana siguiente si para entonces el proceso sigue vivo
    rev.gen ??= await avisosGenerales(store);
    if (esDiaSinAvisos(await prefsDe(store, user.id, rev.gen), now) && vence.getTime() > mananaALas8(now).getTime()) {
      omitir(out, "dia_sin_avisos");
      continue;
    }
    if (rev.dryRun) {
      out.avisos.push({ userId: user.id, ref: p.ref, canal: plan.canales[0], simulado: true });
      continue;
    }
    const claim = await store.claimPauseNotice({ phone, userId: user.id, ref: p.ref, pausedAt: p.pausedAt, venceAt: vence, at: now });
    if (!claim) {
      omitir(out, "ya_avisado");
      continue;
    }
    const intentos: string[] = [];
    let canal: CanalPausa | null = null;
    for (const c of plan.canales) {
      const r = await enviarPor(c, store, user, phone, p, rev);
      if (r === true) {
        canal = c;
        break;
      }
      intentos.push(`${c}: ${r}`);
    }
    const detalle = intentos.join(" · ") || null;
    await store.updatePauseNotice(claim.id, canal ? { estado: "enviado", canal, detalle, at: now } : { estado: "reintentar", detalle, at: now });
    if (canal) out.avisos.push({ userId: user.id, ref: p.ref, canal });
    else {
      omitir(out, "sin_canal");
      rev.log(`pausa: no pude avisar a ${user.nombre} de «${p.label}» (${detalle}); se reintenta en el próximo disparo`);
    }
  }
}

/** true si entregó; si no, el motivo. Nunca lanza. */
async function enviarPor(c: CanalPausa, store: PortalStore, user: PortalUser, phone: string, p: PausedProcess, rev: Rev): Promise<true | string> {
  const { now, env, log } = rev;
  const cuando = cuandoVence(pausedUntil(p), now);
  try {
    if (c === "push") {
      const enlace = enlaceDe(user, p, env);
      const url = enlace ? enlace.slice(enlace.indexOf("/r/")) : "/portal/agenda";
      const r = await notifyUser(store, user, "pausa_vence", { dedupeKey: avisoKey(phone, p), push: { title: "Quedó a medias en el bot", body: `${cap(p.label)} (${p.missing}). Se descarta ${cuando}.`, url } }, { now, env, log });
      return r.ok ? true : r.omitido;
    }
    if (c === "whatsapp") {
      const wa = await rev.whatsapp();
      if (!wa) return "sin_whatsapp";
      await wa.enviar(phone, textoAviso(p, now), botonesAviso(p));
      return true;
    }
    if (c === "plantilla") {
      if (!plantillaConfig(env)) return "sin_plantilla";
      const r = await enviarPlantilla(phone, [`${p.label} (${p.missing})`, cuando], [`continuar ${p.ref}`, `prorrogar ${p.ref}`, `descartar ${p.ref}`], { env, fetch: rev.fetch });
      return r.ok ? true : r.error;
    }
    if (!(user.email ?? "").trim()) return "sin_correo";
    const r = await notifyUser(store, user, "pausa_vence", { dedupeKey: avisoKey(phone, p), correo: correoAviso(user, p, now, env) }, { now, env, log });
    return r.ok ? true : r.omitido;
  } catch (err) {
    return `error: ${(err as Error).message}`;
  }
}

// ── prórroga (una sola) ──

export type ResultadoProrroga = { ok: true; p: PausedProcess } | { ok: false; motivo: "no_esta" | "ya_usada"; p?: PausedProcess };

/**
 * Guarda el proceso 48 h más desde ahora (una sola vez): su hora de pausa pasa a `now` (así vence a las 48 h y tiene su
 * propio aviso) y queda marcado. `pausedAt` (opcional) = el proceso que se quiere (el del enlace del correo: la hora
 * original también vale después de prorrogarlo).
 */
export async function prorrogarPausa(store: PortalStore, phone: string, sel: { ref: string; pausedAt?: string }, now: Date): Promise<ResultadoProrroga> {
  const conv = await store.getPortalConversation(phone);
  const list = pausedOf(conv) as PausaConProrroga[];
  const i = list.findIndex((x) => x.ref === sel.ref && (!sel.pausedAt || x.pausedAt === sel.pausedAt || x.pausadoPrimero === sel.pausedAt));
  if (i < 0) return { ok: false, motivo: "no_esta" };
  const cur = list[i];
  if (cur.prorrogado) return { ok: false, motivo: "ya_usada", p: cur };
  const next: PausaConProrroga = { ...cur, pausedAt: now.toISOString(), prorrogado: true, pausadoPrimero: cur.pausedAt };
  const paused = list.map((x, j) => (j === i ? next : x));
  await store.setPortalConversation(phone, { ...((conv?.state as PortalConvState) ?? {}), paused });
  return { ok: true, p: next };
}

// ── en el bot: `prorrogar 2` / *Guardar 48 h más* y el disparo por mensaje entrante ──

/** `prorrogar 2`, `prorroga`, `guardar 48 h más 2`, `guardar 48 horas zbuss` (texto plegado). */
const PRORROGA_RE = /^(?:prorrogar|prorroga|guardar (?:por )?48 ?h(?:oras)?(?: mas)?)(?: (.+))?$/;

export function parseProrroga(text: string): { arg: string } | null {
  const m = PRORROGA_RE.exec(fold(text ?? ""));
  return m ? { arg: (m[1] ?? "").trim() } : null;
}

const botonesTrasProrroga = (p: PausedProcess): ReplyButton[] => [
  { id: `continuar ${p.ref}`, title: "Continuar" },
  { id: `descartar ${p.ref}`, title: "Descartar" },
];

/** Responde a `prorrogar <arg>` (sin arg: el más reciente). */
export async function atenderProrroga(ctx: PortalContext, arg: string): Promise<void> {
  const list = pausedOf(await ctx.store.getPortalConversation(ctx.from)).filter((p) => !pausedExpired(p, ctx.now));
  const target = findPaused(list, arg);
  if (!target) {
    if (!list.length) await ctx.reply("No tienes nada en pausa que guardar.");
    else await ctx.reply(`No encuentro «${arg}» en pausa. Tienes: ${list.map((p) => `*${p.ref}.* ${p.label}`).join(" · ")}`);
    return;
  }
  const r = await prorrogarPausa(ctx.store, ctx.from, { ref: target.ref, pausedAt: target.pausedAt }, ctx.now);
  if (r.ok) {
    await replyButtons(ctx, `⏸ Lo guardo 48 h más: *${r.p.label}* (${r.p.missing}). Ahora se descarta *${cuandoVence(pausedUntil(r.p), ctx.now)}*. Es la única prórroga.`, botonesTrasProrroga(r.p));
    return;
  }
  const p = r.p ?? target;
  await replyButtons(ctx, `Ya usaste la prórroga de *${p.label}*: se descarta *${cuandoVence(pausedUntil(p), ctx.now)}*. ¿Lo continúas?`, botonesTrasProrroga(p));
}

let ultimaRevision = Number.NEGATIVE_INFINITY;
let revisionEnCurso = false;

/** Pruebas: vuelve a cero el freno del disparo por mensaje. */
export function __resetPausaVence(): void {
  ultimaRevision = Number.NEGATIVE_INFINITY;
  revisionEnCurso = false;
}

/**
 * La línea de bot/index.ts. Con cada mensaje de un vendedor: (1) deja programada la revisión de todos los procesos en
 * pausa (después de responder, con `defer`; a lo más una vez por minuto por instancia; nunca bloquea ni lanza) y (2) si el
 * texto es `prorrogar …` / *Guardar 48 h más*, lo atiende y devuelve true. `text` vacío = solo el disparo.
 * Con VITEST en el entorno el disparo no corre salvo PAUSA_VENCE_AL_MENSAJE=1 (no suma mensajes a otras pruebas).
 */
export async function pausaVenceAlMensaje(ctx: PortalContext, text: string, defer?: (fn: () => Promise<void>) => void): Promise<boolean> {
  programarRevision(ctx, defer);
  const pr = text ? parseProrroga(text) : null;
  if (!pr) return false;
  await atenderProrroga(ctx, pr.arg);
  return true;
}

function programarRevision(ctx: PortalContext, defer?: (fn: () => Promise<void>) => void): void {
  const env = ctx.env ?? (process.env as Env);
  if (env.VITEST && env.PAUSA_VENCE_AL_MENSAJE !== "1") return;
  if (env.PAUSA_VENCE_AL_MENSAJE === "0") return;
  const t = ctx.now.getTime();
  if (revisionEnCurso || t - ultimaRevision < AL_MENSAJE_MIN_MS) return;
  ultimaRevision = t;
  const yo = digits(ctx.from);
  // WhatsApp por el mismo canal del bot (en el simulador, la consola): al que escribe con botones; a los demás, texto
  const whatsapp: WaSender = {
    enviar: async (to, body, buttons) => {
      if (to === yo) await replyButtons(ctx, body, buttons);
      else await ctx.sendTextTo(to, interactiveAsText({ type: "button", body, buttons }));
    },
  };
  const run = async () => {
    revisionEnCurso = true;
    try {
      const r = await revisarPausas(ctx.store, { now: ctx.now, env, log: ctx.log, whatsapp, ultimoEntrante: async (phone) => (phone === yo ? ctx.now : env.VITEST || process.env.VITEST ? null : ultimoEntranteDeMensajes(phone)) });
      if (r.avisos.length) ctx.log(`pausa: ${r.avisos.length} aviso(s) de procesos por vencer`);
      await ctx.store.flush();
    } catch (err) {
      ctx.log(`pausa: la revisión falló: ${(err as Error).message}`);
    } finally {
      revisionEnCurso = false;
    }
  };
  if (defer) defer(run);
  else void run();
}

// ── el enlace del correo (/r/<token>) ──

export type PausaVista =
  | { kind: "vencido" }
  | { kind: "no_esta" }
  | { kind: "abierto"; token: string; label: string; missing: string; ref: string; cuando: string; prorrogaUsada: boolean; chat: string | null }
  | { kind: "prorrogado"; token: string; label: string; missing: string; ref: string; cuando: string; chat: string | null; yaUsada: boolean }
  | { kind: "descartado"; texto: string };

async function procesoDelEnlace(store: PortalStore, token: string, now: Date, env: Env): Promise<{ vista: PausaVista } | { phone: string; p: PausaConProrroga; userId: number; pausedAt: string } | null> {
  const r = leerEnlacePausa(token, now, env);
  if (!r.ok) return r.motivo === "vencido" ? { vista: { kind: "vencido" } } : null;
  const user = await store.getUser(r.payload.u);
  const phone = digits(user?.whatsapp);
  if (!user || !user.activo || !phone) return { vista: { kind: "no_esta" } };
  const p = (pausedOf(await store.getPortalConversation(phone)) as PausaConProrroga[]).find((x) => x.ref === r.payload.r && (x.pausedAt === r.payload.p || x.pausadoPrimero === r.payload.p));
  if (!p) return { vista: { kind: "no_esta" } };
  return { phone, p, userId: user.id, pausedAt: r.payload.p };
}

/** GET: muestra el proceso y los botones (no cambia nada). null = no es un enlace de pausa (es de la Agenda). */
export async function abrirEnlacePausa(store: PortalStore, token: string, o: { now?: Date; env?: Env } = {}): Promise<PausaVista | null> {
  const now = o.now ?? new Date();
  const env = o.env ?? (process.env as Env);
  const hit = await procesoDelEnlace(store, token, now, env);
  if (!hit) return null;
  if ("vista" in hit) return hit.vista;
  const { p } = hit;
  return { kind: "abierto", token, label: p.label, missing: p.missing, ref: p.ref, cuando: cuandoVence(pausedUntil(p), now), prorrogaUsada: prorrogaUsada(p), chat: chatBot(`continuar ${p.ref}`, env) };
}

/** POST (opcion = prorrogar | descartar). Repetirlo no hace nada dos veces. null = no es un enlace de pausa. */
export async function confirmarEnlacePausa(store: PortalStore, token: string, opcion: string | undefined, o: { now?: Date; env?: Env; log?: (m: string) => void } = {}): Promise<PausaVista | null> {
  const now = o.now ?? new Date();
  const env = o.env ?? (process.env as Env);
  const log = o.log ?? ((m: string) => console.warn(`[pausa] ${m}`));
  const hit = await procesoDelEnlace(store, token, now, env);
  if (!hit) return null;
  if ("vista" in hit) return hit.vista;
  const { phone, p } = hit;
  if (opcion === "descartar") {
    await removePaused(store, phone, p.ref);
    await discardPaused({ store, from: phone, now, log }, p);
    await store.flush();
    return { kind: "descartado", texto: DISCARDED(p) };
  }
  if (opcion === "prorrogar") {
    const r = await prorrogarPausa(store, phone, { ref: p.ref, pausedAt: p.pausedAt }, now);
    await store.flush();
    const q = r.ok ? r.p : (r.p ?? p);
    return { kind: "prorrogado", token, label: q.label, missing: q.missing, ref: q.ref, cuando: cuandoVence(pausedUntil(q), now), chat: chatBot(`continuar ${q.ref}`, env), yaUsada: !r.ok };
  }
  return abrirEnlacePausa(store, token, { now, env });
}
