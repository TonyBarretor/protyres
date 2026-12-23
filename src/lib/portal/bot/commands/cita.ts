/**
 * `cita <empresa> <día y hora> [en <lugar>] [con danyer]`
 *   -> cita (appointments, con_tecnico), oportunidad abierta (en Prospecto si no hay) movida a Cita agendada (solo hacia
 *      adelante), próxima acción "Visita" en la fecha de la cita, actividad `cita`, y al vendedor: la invitación de
 *      calendario por correo (corrida J: METHOD:REQUEST, Outlook la muestra con Aceptar; al técnico también si va), el
 *      resumen, y el .ics como documento SIN leyenda de respaldo. Sin correo configurado o si falla, una línea lo dice y
 *      la cita sigue igual.
 * `cita cancelar <empresa> [día y hora]` -> la cita programada queda cancelada y sale la cancelación (METHOD:CANCEL).
 *   -> "con danyer" / "con el ing. danyer" / "con técnico": aviso por WhatsApp al jefe del Dpto. Técnico (config/portal.json
 *      `techLead`); sin número configurado, se le dice al vendedor que avise él.
 * La empresa es lo que va antes de la fecha (varias coincidencias -> lista y la cita sigue al elegir). Sin hora -> la pide.
 * Texto de más tras el nombre ("cita zbuss para revisar llantas el viernes 10am") se ignora y se dice en una línea; sin
 * día -> lo pregunta (paso cita_fecha); sin empresa -> la pregunta (paso cita_empresa).
 *
 * Corrida M (punto 8): la visita que no se hizo y reprogramar, por texto o por voz, por este mismo comando y su paso de
 * reprogramación: "no fui a Prisma, reprográmala para el viernes a las 10", "reprogramar visita de Prisma al lunes", "la
 * visita de Prisma no se hizo, el cliente canceló" (comando `cita_cambio`, también `cita no fui …` / `cita reprogramar …`).
 * Usa noFui / reprogramarVisita de la Agenda (agenda/reschedule.ts): la cita vieja queda en el historial como no realizada
 * o reprogramada (no se mueve ni se borra), se crea la nueva con su invitación (calendarHookFor: cancelación de la vieja e
 * invitación de la nueva) y la etapa no retrocede. Falta el motivo -> lo pregunta con un toque; falta la fecha -> "no fui"
 * queda registrado y ofrece reprogramar; varias visitas abiertas de la empresa -> pregunta cuál. Las respuestas a todas
 * las preguntas de `cita` aceptan nota de voz.
 */
import { canEditCompany } from "../../auth/permissions";
import { loadPortalConfig, type PortalTechLeadConfig } from "../../config";
import { stageIndex, stageLabel } from "../../stages";
import { digits, foldText } from "../../store/shared";
import type { Appointment, Company, Contact, PortalUser } from "../../store/types";
import { companyUrl, leftover, resolveCompany, shortName, splitCompany, unusedNote } from "../companies";
import { atLimaTime, formatCitaDate, parseSpanishDateTime, parseTimeOfDay } from "../dates";
import { googleCalendarUrl, outlookWebUrl } from "../../calendar/links";
import { cancelRowsForAppointment, followAppointmentMove } from "../../agenda/sync";
import type { CalendarHook } from "../../agenda/reschedule";
import { calendarEmailStatus, calendarMailerConfigured, parseFromAddress, sendCalendarInvite } from "../../calendar/mail";
import { buildIcs, ICS_MIME, type IcsEvent, type IcsPerson } from "../ics";
import { askAgain } from "../pause";
import { companyProgressLine } from "../progress";
import { registerCompanyAction, registerPausable, registerPendingHandler, registerPortalCommand, replyButtons, replyList, type PortalContext } from "../registry";
import { clearPending, setPending, type PendingStep } from "../state";
import { addDays, limaDateKey, limaStartOfDay } from "../../ui/time";
import { noFui, reprogramarVisita } from "../../agenda/reschedule";
import { agendaConfig } from "../../agenda/settings";
import { claimForSchedule } from "../../agenda/schedule";
import { motivoLabel } from "../../agenda/config";
import { motivoNoFuiDe, parseCambioVisita, type CambioVisita } from "../agenda-text";
import { prefsDe } from "../../avisos/prefs";
import { calendarioTrasCambio } from "../../agenda/calendario";

export const CITA_USAGE = "Escríbelo así: *cita ZBUSS martes 10am en su base de Ate* (añade *con danyer* si va el Ing. Danyer).";
export const NO_TECH_NUMBER = "No tengo el número del Ing. Danyer; avísale tú o pide a Tony que lo configure.";

/** "con danyer", "con el ing. danyer saavedra", "con el ingeniero", "con técnico", "con el técnico". */
const TECH_RE = /(?:^|[\s,;])(?:y\s+)?con\s+(?:el\s+|un\s+)?(?:(?:ing(?:eniero)?|ing°|ingº)\.?\s+)?(?:danyer(?:\s+saavedra)?|t[eé]cnico|ingeniero)(?=$|[\s,.;])/i;

export interface ParsedCita {
  empresa: string;
  date: Date;
  /** Se dio el día pero no la hora: hay que pedirla. */
  allDay: boolean;
  lugar: string | null;
  conTecnico: boolean;
}

/** Lo que falta en el comando: "fecha" (sin día; `text` = el resto sin "con danyer") o "empresa" (`partial` = lo demás). */
export interface CitaParseError {
  error: string;
  missing: "fecha" | "empresa";
  text?: string;
  partial?: Omit<ParsedCita, "empresa">;
}

/** Separa empresa, fecha, lugar y "con danyer". */
export function parseCitaArgs(args: string, now: Date): ParsedCita | CitaParseError {
  let text = args.trim();
  const tech = TECH_RE.exec(text);
  const conTecnico = !!tech;
  if (tech) text = `${text.slice(0, tech.index)} ${text.slice(tech.index + tech[0].length)}`.trim();
  const dm = parseSpanishDateTime(text, now);
  if (!dm) return { error: `No entendí el día y la hora. ${CITA_USAGE}`, missing: "fecha", text };
  let empresa = dm.before.replace(/^(?:con|a|para)\s+/i, "").replace(/[\s,;:-]+(?:para|el)?$/i, "").trim();
  let lugar: string | null = dm.after.replace(/^[\s,;:.-]+/, "").replace(/^(?:en|lugar:?)\s+/i, "").replace(/[\s,;.]+$/, "").trim() || null;
  if (!lugar) {
    // "cita zbuss en su base de Ate martes 10am"
    const m = /^(.+?)\s+en\s+(.+)$/i.exec(empresa);
    if (m) {
      empresa = m[1].trim();
      lugar = m[2].trim();
    }
  }
  if (!empresa) return { error: `Falta la empresa. ${CITA_USAGE}`, missing: "empresa", partial: { date: dm.date, allDay: !!dm.allDay, lugar: lugar ? lugar.slice(0, 200) : null, conTecnico } };
  return { empresa, date: dm.date, allDay: !!dm.allDay, lugar: lugar ? lugar.slice(0, 200) : null, conTecnico };
}

// ── jefe técnico ──

export function techLeadConfig(): PortalTechLeadConfig {
  return loadPortalConfig().techLead;
}

export function techLeadNumber(cfg: PortalTechLeadConfig, env: Record<string, string | undefined>): string | null {
  const fixed = digits(cfg.whatsapp);
  if (fixed) return fixed;
  const fromEnv = (env[cfg.whatsappEnv] ?? "")
    .split(",")
    .map((s) => digits(s))
    .find(Boolean);
  return fromEnv || null;
}

/** WhatsApp rechaza mensajes libres fuera de las 24 h desde el último mensaje del destinatario (error 131047). */
export function isWindowError(err: unknown): boolean {
  return /131047|re-?engagement|24\s*h|24 hours|customer service window|outside .*window/i.test(String((err as Error)?.message ?? err));
}

export type TechNotice = { status: "enviado"; to: string } | { status: "sin_numero" } | { status: "ventana" | "error"; to: string; error: string };

async function notifyTechLead(ctx: PortalContext, company: Company, appt: Appointment, contacts: Contact[]): Promise<TechNotice> {
  const cfg = techLeadConfig();
  const number = techLeadNumber(cfg, ctx.env);
  if (!number) return { status: "sin_numero" };
  try {
    // el bot solo escribe a usuarios internos: el jefe técnico configurado se registra como `tecnico` si aún no está
    // (si el número ya es de otro usuario, se respeta ese usuario y su rol)
    let tech = await ctx.store.getUserByWhatsapp(number);
    if (!tech) {
      tech = await ctx.store.upsertUser({ nombre: cfg.nombre, whatsapp: number, rol: "tecnico" });
      ctx.log(`portal: ${cfg.nombre} registrado como tecnico (${number})`);
    }
    const c = contacts[0];
    const body = [
      "👷 *Cita con el Dpto. Técnico*",
      `${ctx.user.nombre} agendó una visita a *${company.razonSocial}* (RUC ${company.ruc}) el *${formatCitaDate(appt.startsAt)}*${appt.lugar ? ` en ${appt.lugar}` : ""}, y pidió que lo acompañes.`,
      c ? `Contacto: ${contactLine(c)}` : null,
      `Ficha: ${companyUrl(company.id, ctx.env)}`,
    ]
      .filter(Boolean)
      .join("\n");
    await ctx.sendTextTo(number, body);
    ctx.log(`portal: aviso de cita ${appt.id} enviado al jefe técnico (${number})`);
    return { status: "enviado", to: number };
  } catch (err) {
    const error = (err as Error).message ?? String(err);
    ctx.log(`portal: no pude avisar al jefe técnico (${number}): ${error}`);
    return { status: isWindowError(err) ? "ventana" : "error", to: number, error };
  }
}

function techLine(notice: TechNotice | null, nombre: string): string | null {
  if (!notice) return null;
  if (notice.status === "enviado") return `👷 Avisé al Ing. ${nombre} por WhatsApp.`;
  if (notice.status === "sin_numero") return NO_TECH_NUMBER;
  if (notice.status === "ventana") return `⚠️ No pude avisar al Ing. ${nombre}: WhatsApp solo me deja escribirle si me escribió en las últimas 24 h. Avísale tú (o que me mande un mensaje y vuelve a agendar).`;
  return `⚠️ No pude avisar al Ing. ${nombre} (${notice.error.slice(0, 120)}). Avísale tú.`;
}

// ── la cita ──

function contactLine(c: Contact): string {
  return `${c.nombre}${c.cargo ? ` (${c.cargo})` : ""}${c.telefono ? ` · ${c.telefono}` : ""}${c.email ? ` · ${c.email}` : ""}`;
}

function slug(s: string): string {
  return foldText(s).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "empresa";
}

export function icsFileName(company: Company, start: Date): string {
  return `cita-${slug(shortName(company.razonSocial))}-${limaDateKey(start).replace(/-/g, "")}.ics`;
}

export interface CitaInput {
  date: Date;
  lugar: string | null;
  conTecnico: boolean;
  /** "No usé: «…»." (texto de más en el comando). */
  note?: string;
}

/** Cita programada de la empresa en el mismo minuto (misma empresa, fecha y hora), de cualquier vendedor. */
export async function findDuplicateCita(store: PortalContext["store"], companyId: number, date: Date, exceptId?: number): Promise<Appointment | null> {
  const from = new Date(Math.floor(date.getTime() / 60_000) * 60_000);
  const to = new Date(from.getTime() + 60_000);
  const rows = await store.listAppointments({ companyId, estado: "programada", from, to });
  return rows.find((a) => a.id !== exceptId) ?? null;
}

/** Lo común del .ics de una cita (respaldo e invitación): mismo UID, textos y horario. */
async function citaEvent(ctx: PortalContext, company: Company, appt: Appointment, contacts: Contact[]): Promise<IcsEvent> {
  const cfg = loadPortalConfig();
  const url = companyUrl(company.id, ctx.env);
  const vendedor = appt.userId && appt.userId !== ctx.user.id ? ((await ctx.store.getUser(appt.userId).catch(() => null))?.nombre ?? ctx.user.nombre) : ctx.user.nombre;
  const description = [
    `Visita a ${company.razonSocial} (RUC ${company.ruc})`,
    ...contacts.slice(0, 3).map((c) => `Contacto: ${contactLine(c)}`),
    appt.conTecnico ? `Con el Ing. ${cfg.techLead.nombre} (Dpto. Técnico)` : null,
    `Vendedor: ${vendedor}`,
    `Ficha: ${url}`,
  ]
    .filter(Boolean)
    .join("\n");
  return {
    uid: `cita-${appt.id}-${company.ruc}@portal.360tyres`,
    start: appt.startsAt,
    durationMinutes: cfg.appointments.durationMinutes,
    summary: `Visita: ${company.razonSocial}`,
    location: appt.lugar,
    description,
    url,
    stamp: ctx.now,
    alarmMinutes: cfg.appointments.alarmMinutes,
  };
}

/** Manda el .ics de la cita como documento sin leyenda (si WhatsApp no acepta text/calendar, como text/plain). Respaldo. */
async function sendCitaIcs(ctx: PortalContext, company: Company, appt: Appointment, contacts: Contact[], sequence = 0): Promise<void> {
  // corrida S: con la suscripción (o "ninguno") el archivo de respaldo duplicaría el evento
  if ((await calendarioDe(ctx, appt.userId ?? ctx.user.id)) !== "invitaciones") return;
  const ics = buildIcs({ ...(await citaEvent(ctx, company, appt, contacts)), sequence });
  const file = Buffer.from(ics, "utf8");
  const name = icsFileName(company, appt.startsAt);
  try {
    await ctx.sendDocument(file, name, "", ICS_MIME);
  } catch (err) {
    // la API de WhatsApp no acepta text/calendar al subir: mismo archivo .ics como texto plano
    ctx.log(`portal: .ics como ${ICS_MIME} falló (${(err as Error).message}); reintento como text/plain`);
    await ctx.sendDocument(file, name, "", "text/plain");
  }
}

/**
 * SEQUENCE del próximo cambio de la cita, creciente sin columna nueva: segundos desde que se creó + cuántas actividades
 * `cita` tiene ya esa cita (la de creación y cada cambio). Dos cambios en el mismo segundo igual suben (el segundo tiene
 * una actividad más), y nunca queda por debajo de las SEQUENCE en segundos que se mandaron antes de la corrida J.
 * Se calcula antes de anotar la actividad del cambio.
 */
async function nextSequence(store: PortalContext["store"], appt: Appointment, now: Date): Promise<number> {
  const secs = Math.max(0, Math.floor((now.getTime() - appt.createdAt.getTime()) / 1000));
  const acts = await store.listActivities(appt.opportunityId ? { opportunityId: appt.opportunityId } : { companyId: appt.companyId }).catch(() => []);
  const changes = acts.filter((a) => a.tipo === "cita" && (a.data as { appointmentId?: unknown } | null)?.appointmentId === appt.id).length;
  return Math.max(1, secs + changes);
}

// ── invitación por correo (corrida J, punto 4) ──

type InviteKind = "crear" | "reprogramar" | "cancelar";
type TechInvite = "enviado" | "sin_correo" | null;

/** Resultado de la invitación (va en la actividad y arma la línea del mensaje). */
export type InviteOutcome =
  | { status: "enviado"; to: string[]; id?: string; tecnico: TechInvite }
  | { status: "apagado"; reason: string }
  | { status: "sin_correo" }
  | { status: "error"; error: string }
  /** Corrida S: el vendedor eligió la suscripción al calendario o "ninguno" en Avisos (al técnico sí, si él lo quiere). */
  | { status: "preferencia"; calendario: "suscripcion" | "no"; tecnico: TechInvite };

/**
 * Corrida S: cómo quiere el usuario la Agenda en su calendario (Avisos). La invitación por correo y el .ics de respaldo
 * salen solo con "invitaciones" (lo de siempre, y el valor por defecto): con la suscripción el evento ya llega por la
 * dirección privada y una invitación lo duplicaría (son calendarios distintos); con "no", nada. Si no se puede leer,
 * lo de siempre.
 */
async function calendarioDe(ctx: PortalContext, userId: number): Promise<"invitaciones" | "suscripcion" | "no"> {
  try {
    return (await prefsDe(ctx.store, userId)).calendario;
  } catch {
    return "invitaciones";
  }
}

/** El jefe técnico como usuario interno: por su número configurado o, sin número, el técnico activo con su nombre. */
async function techLeadUser(ctx: PortalContext): Promise<PortalUser | null> {
  const cfg = techLeadConfig();
  const number = techLeadNumber(cfg, ctx.env);
  if (number) return ctx.store.getUserByWhatsapp(number).catch(() => null);
  const want = foldText(cfg.nombre);
  return (await ctx.store.listUsers().catch(() => [] as PortalUser[])).find((u) => u.activo && u.rol === "tecnico" && foldText(u.nombre) === want) ?? null;
}

/**
 * Manda la invitación (REQUEST) o la cancelación (CANCEL) de la cita a su vendedor y, si va el técnico, al técnico.
 * Solo usuarios internos (tabla users) con correo: nunca contactos de la empresa ni otra dirección. Nunca lanza.
 *
 * ORGANIZER = el remitente del bot (EMAIL_FROM), ATTENDEE = los usuarios. Si el organizador fuera el propio vendedor,
 * Outlook la trataría como una reunión suya (sin Aceptar). Con el mismo UID y ORGANIZER, un REQUEST con SEQUENCE mayor
 * actualiza la cita que ya está en el calendario y un CANCEL la quita (RFC 5546 §2.1.4-2.1.5, §3.2.2 y §3.2.5).
 */
async function sendCitaInvite(ctx: PortalContext, company: Company, appt: Appointment, contacts: Contact[], kind: InviteKind, sequence: number): Promise<InviteOutcome> {
  try {
    const cfg = loadPortalConfig().appointments.invite;
    if (!cfg.enabled) return { status: "apagado", reason: "desactivada en config/portal.json (appointments.invite.enabled)" };
    const status = calendarEmailStatus(ctx.env);
    if (!status.ready && !calendarMailerConfigured()) return { status: "apagado", reason: status.reason };
    // con el envío simulado (pruebas, simulador) y sin EMAIL_FROM válido, un organizador de mentira
    const simFrom = "Portal 360 Tyres (simulación) <citas@simulacion.invalid>";
    const from = status.ready ? status.from : parseFromAddress(ctx.env.EMAIL_FROM ?? "") ? ctx.env.EMAIL_FROM!.trim() : simFrom;
    const org = parseFromAddress(from)!;
    const organizer: IcsPerson = { email: org.email, name: org.name ?? "360 Tyres" };
    const vendedor = appt.userId && appt.userId !== ctx.user.id ? ((await ctx.store.getUser(appt.userId).catch(() => null)) ?? ctx.user) : ctx.user;
    const modo = await calendarioDe(ctx, vendedor.id);
    if (modo === "invitaciones" && !vendedor.email) return { status: "sin_correo" };
    const attendees: IcsPerson[] = modo === "invitaciones" && vendedor.email ? [{ email: vendedor.email, name: vendedor.nombre }] : [];
    let tecnico: TechInvite = null;
    if (appt.conTecnico) {
      // sin usuario técnico (falta su número) ya lo dice techLine; aquí solo si existe y no tiene correo
      const tech = await techLeadUser(ctx);
      if (tech && tech.id !== vendedor.id && tech.activo && (await calendarioDe(ctx, tech.id)) === "invitaciones") {
        if (tech.email) {
          attendees.push({ email: tech.email, name: tech.nombre });
          tecnico = "enviado";
        } else tecnico = "sin_correo";
      }
    }
    if (modo !== "invitaciones" && !attendees.length) return { status: "preferencia", calendario: modo, tecnico: tecnico === "sin_correo" ? "sin_correo" : null };
    const method = kind === "cancelar" ? "CANCEL" : "REQUEST";
    const ics = buildIcs({ ...(await citaEvent(ctx, company, appt, contacts)), sequence, method, organizer, attendees });
    const when = formatCitaDate(appt.startsAt);
    const subject =
      kind === "cancelar" ? `Cita cancelada: ${company.razonSocial} (${when})` : kind === "reprogramar" ? `Cita reprogramada: ${company.razonSocial}, ${when}` : `Cita: ${company.razonSocial}, ${when}`;
    const how =
      kind === "cancelar"
        ? "Ábrela en Outlook y pulsa «Quitar del calendario»."
        : kind === "reprogramar"
          ? "Ábrela en Outlook y pulsa Aceptar: la cita se mueve en tu calendario (no se duplica)."
          : "Ábrela en Outlook y pulsa Aceptar para guardarla en tu calendario.";
    const text = [
      kind === "cancelar" ? `Se canceló la visita a ${company.razonSocial} del ${when}.` : `Visita a ${company.razonSocial} el ${when}${appt.lugar ? ` en ${appt.lugar}` : ""}.`,
      how,
      "",
      `Ficha: ${companyUrl(company.id, ctx.env)}`,
      "",
      "Portal comercial 360 Tyres (mensaje automático).",
    ].join("\n");
    const r = await sendCalendarInvite({ from, to: attendees.map((a) => a.email), subject, text, ics, method, fileName: icsFileName(company, appt.startsAt) }, ctx.env, cfg.transport);
    if (!r.configured) return { status: "apagado", reason: r.error ?? "correo no configurado" };
    if (!r.sent) {
      ctx.log(`portal: no pude enviar la invitación de la cita ${appt.id} por correo: ${r.error ?? "?"}`);
      return { status: "error", error: (r.error ?? "error desconocido").slice(0, 200) };
    }
    ctx.log(`portal: invitación (${method}) de la cita ${appt.id} enviada por correo a ${r.to.length} destinatario(s)${r.id ? ` (id ${r.id})` : ""}`);
    if (modo !== "invitaciones") return { status: "preferencia", calendario: modo, tecnico };
    return { status: "enviado", to: r.to, ...(r.id ? { id: r.id } : {}), tecnico };
  } catch (err) {
    const error = ((err as Error)?.message ?? String(err)).slice(0, 200);
    ctx.log(`portal: la invitación de la cita ${appt.id} falló: ${error}`);
    return { status: "error", error };
  }
}

/** La línea del mensaje de WhatsApp según cómo salió la invitación (el archivo .ics queda de respaldo). */
function inviteLines(o: InviteOutcome, kind: InviteKind, techName: string): string[] {
  const fallback =
    kind === "cancelar"
      ? "Bórrala a mano de tu calendario de Outlook."
      : kind === "reprogramar"
        ? "Actualízala en Outlook abriendo el archivo .ics que te mando abajo."
        : "Agrégala a Outlook abriendo el archivo .ics que te mando abajo.";
  if (o.status === "enviado") {
    const main =
      kind === "cancelar"
        ? "✉️ Te envié la cancelación a tu correo; ábrela en Outlook y pulsa Quitar del calendario."
        : kind === "reprogramar"
          ? "✉️ Te envié la actualización a tu correo; ábrela en Outlook y pulsa Aceptar (la cita se mueve, no se duplica). El archivo .ics de abajo es solo de respaldo."
          : "✉️ Te envié la invitación a tu correo; ábrela en Outlook y pulsa Aceptar. El archivo .ics de abajo es solo de respaldo.";
    const tech = o.tecnico === "enviado" ? ` También se la envié al Ing. ${techName}.` : o.tecnico === "sin_correo" ? ` El Ing. ${techName} no tiene correo registrado: no le llegó.` : "";
    return [`${main}${tech}`];
  }
  if (o.status === "preferencia") {
    const tech = o.tecnico === "enviado" ? `Al Ing. ${techName} le envié la invitación por correo.` : o.tecnico === "sin_correo" ? `El Ing. ${techName} no tiene correo registrado: no le llegó la invitación.` : null;
    const main = o.calendario === "suscripcion" ? "📅 Tu calendario suscrito lo mostrará solo (los cambios pueden tardar unas horas en verse)." : null;
    return [main, tech].filter((x): x is string => !!x);
  }
  if (o.status === "sin_correo") return [`✉️ No tengo tu correo para enviarte la invitación (pide a Tony que lo registre). ${fallback}`];
  if (o.status === "apagado") return [`✉️ No te envié la invitación por correo: el correo del bot no está configurado. ${fallback}`];
  return [`⚠️ No pude enviarte la invitación por correo. ${fallback}`];
}

/** Enlaces opcionales (usuario con calendarLinks): Outlook web y Google Calendar. */
async function calendarLinkLines(ctx: PortalContext, company: Company, appt: Appointment, contacts: Contact[]): Promise<string[]> {
  if (!ctx.user.calendarLinks) return [];
  const ev = await citaEvent(ctx, company, appt, contacts);
  return [`Agregar a Outlook web: ${outlookWebUrl(ev)}`, `Agregar a Google Calendar: ${googleCalendarUrl(ev)}`];
}

/** Resumen de la invitación para la actividad. */
function inviteData(o: InviteOutcome): Record<string, unknown> {
  if (o.status === "enviado") return { status: o.status, to: o.to, tecnico: o.tecnico };
  if (o.status === "error") return { status: o.status, error: o.error };
  if (o.status === "apagado") return { status: o.status, reason: o.reason };
  if (o.status === "preferencia") return { status: o.status, calendario: o.calendario, tecnico: o.tecnico };
  return { status: o.status };
}

/**
 * Crea la cita y responde (.ics sin leyenda + resumen). La fecha ya viene con hora. Si la empresa ya tiene una cita
 * programada en ese mismo día y hora, no crea otra: lo dice y ofrece reprogramar la existente (paso cita_reprogramar).
 * Empresa sin dueño: queda asignada a quien agenda, atómico y con la actividad de asignación, igual que agendar una
 * llamada, un WhatsApp o un correo (agenda/schedule.ts). Si otro vendedor la tomó entretanto, no crea nada.
 */
export async function createCita(ctx: PortalContext, company0: Company, input: CitaInput): Promise<Appointment | null> {
  const { store, user, now } = ctx;
  const cfg = loadPortalConfig();
  let company = company0;
  let assigned = false;
  if (company.ownerUserId === null || !canEditCompany(user, company)) {
    const claim = await claimForSchedule(store, company.id, user, { now, canal: "whatsapp", motivo: "al agendar la visita" });
    if (!claim.ok) {
      await ctx.reply(claim.text);
      return null;
    }
    company = claim.company;
    assigned = claim.assigned;
  }
  const dup = await findDuplicateCita(store, company.id, input.date);
  if (dup) {
    await offerReschedule(ctx, company, dup, input.note);
    return dup;
  }
  let opp = await store.getOpenOpportunity(company.id);
  if (!opp) opp = await store.createOpportunity({ companyId: company.id, ownerUserId: company.ownerUserId ?? user.id, etapa: "prospecto", createdBy: user.id, at: now });
  const appt = await store.addAppointment({ companyId: company.id, opportunityId: opp.id, userId: user.id, startsAt: input.date, lugar: input.lugar, conTecnico: input.conTecnico, estado: "programada" });
  const fromStage = opp.etapa;
  // solo hacia adelante: una oportunidad ya en Visita realizada o más allá no retrocede
  const moved = stageIndex(fromStage) < stageIndex("cita_agendada");
  if (moved) opp = (await store.moveStage(opp.id, "cita_agendada", user.id, now)) ?? opp;
  opp = (await store.updateOpportunity(opp.id, { proximaAccion: "Visita", proximaAccionAt: input.date })) ?? opp;
  // corrida M: la visita es la próxima acción tipada de la empresa (reemplaza el paso pendiente; el espejo ya quedó arriba)
  const made = await store
    .createNextAction(
      { companyId: company.id, opportunityId: opp.id, userId: company.ownerUserId ?? user.id, tipo: "visita", dueAt: input.date, conHora: true, nota: input.lugar, origen: "bot", appointmentId: appt.id, createdBy: user.id, at: now },
      { replacePending: true },
    )
    .catch((err) => void ctx.log(`portal: no pude crear la tarea de la cita ${appt.id}: ${(err as Error).message}`));
  // corrida S: si la visita reemplazó una llamada o tarea con hora, su invitación por correo se cancela
  if (made?.replaced && made.replaced.tipo !== "visita") await calendarioTrasCambio(store, [made.replaced.userId], now);

  const contacts = await store.listContacts(company.id);
  const notice = input.conTecnico ? await notifyTechLead(ctx, company, appt, contacts) : null;
  const when = formatCitaDate(input.date);
  const techName = cfg.techLead.nombre;
  // la invitación por correo nunca hace fallar la cita (sendCitaInvite no lanza)
  const invite = await sendCitaInvite(ctx, company, appt, contacts, "crear", 0);
  await store.addActivity({
    companyId: company.id,
    opportunityId: opp.id,
    userId: user.id,
    tipo: "cita",
    texto: `Cita agendada para el ${when}${input.lugar ? ` en ${input.lugar}` : ""}${input.conTecnico ? ` con el Ing. ${techName}` : ""}.`,
    canal: "whatsapp",
    occurredAt: now,
    data: { appointmentId: appt.id, startsAt: input.date.toISOString(), lugar: input.lugar, conTecnico: input.conTecnico, avisoTecnico: notice, invitacion: inviteData(invite) },
  });

  const lines = [`📅 Cita con *${company.razonSocial}* el *${when}*${input.lugar ? ` en ${input.lugar}` : ""}.`, ...inviteLines(invite, "crear", techName)];
  if (assigned) lines.push("La empresa quedó asignada a ti.");
  if (input.note) lines.push(input.note);
  lines.push(moved ? `Oportunidad: ${stageLabel(fromStage)} → *${stageLabel("cita_agendada")}* · próxima acción: Visita` : `Oportunidad: sigue en *${stageLabel(opp.etapa)}* · próxima acción: Visita`);
  const tl = techLine(notice, techName);
  if (tl) lines.push(tl);
  const progress = await companyProgressLine(store, company, 3);
  if (progress) lines.push(progress);
  lines.push(...(await calendarLinkLines(ctx, company, appt, contacts)));
  await ctx.reply(lines.join("\n"));
  // el archivo, solo de respaldo, después del resumen
  await sendCitaIcs(ctx, company, appt, contacts);
  return appt;
}

/**
 * Corrida K: invitación de una cita creada por otro camino (visita de Match Venta, scheduleMatchVisit). Manda el correo
 * como `cita` (nunca lanza) y devuelve las líneas para el resumen; `sendIcs` manda el .ics de respaldo después del resumen.
 */
export async function inviteForNewAppointment(ctx: PortalContext, company: Company, appt: Appointment): Promise<{ lines: string[]; sendIcs: () => Promise<void> }> {
  const contacts = await ctx.store.listContacts(company.id);
  const invite = await sendCitaInvite(ctx, company, appt, contacts, "crear", 0);
  const lines = [...inviteLines(invite, "crear", loadPortalConfig().techLead.nombre), ...(await calendarLinkLines(ctx, company, appt, contacts))];
  return { lines, sendIcs: () => sendCitaIcs(ctx, company, appt, contacts) };
}

/**
 * Corrida M: la invitación de calendario cuando la Agenda reprograma una visita (la cita vieja queda `reprogramada` y
 * se crea otra: agenda/reschedule.ts) o la deja sin nueva fecha: cancelación (CANCEL) de la vieja y, si hay, invitación
 * (REQUEST) de la nueva. Devuelve las líneas para el mensaje; nunca lanza (sendCitaInvite no lanza).
 */
export function calendarHookFor(ctx: PortalContext): CalendarHook {
  return async (change) => {
    const contacts = await ctx.store.listContacts(change.company.id);
    const techName = loadPortalConfig().techLead.nombre;
    const cancel = await sendCitaInvite(ctx, change.company, { ...change.anterior, estado: "cancelada" }, contacts, "cancelar", await nextSequence(ctx.store, change.anterior, ctx.now));
    if (!change.nueva) return inviteLines(cancel, "cancelar", techName);
    const invite = await sendCitaInvite(ctx, change.company, change.nueva, contacts, "crear", 0);
    return inviteLines(invite, "reprogramar", techName);
  };
}

// ── cita duplicada: reprogramar ──

/**
 * Paso pendiente: la cita pedida ya existía; se ofrece reprogramarla (nuevo día y hora) o dejarla así. La oferta
 * (`cita_reprogramar`) no se pausa: si el vendedor manda otra cosa, se deja (la cita existente sigue igual, no se pierde
 * nada). Tras elegir *Reprogramar* (`cita_reprogramar_fecha`) ya está a mitad de algo y sí pasa a pausa como los demás.
 */
export interface CitaReprogramarStep extends PendingStep {
  kind: "cita_reprogramar" | "cita_reprogramar_fecha";
  appointmentId: number;
  companyId: number;
  /** Ya eligió *Reprogramar*: solo falta el día y la hora. */
  asked?: boolean;
  /** Dio el día sin hora: ISO de la medianoche (Lima) de ese día. */
  day?: string;
  /**
   * Corrida M: qué hace la nueva fecha. Sin modo, mueve la misma cita (cita duplicada, como antes). "reprogramar": la
   * vieja queda reprogramada y se crea otra (reprogramarVisita). "nofui": la vieja queda no realizada con `motivo` y se crea
   * otra (noFui con nueva fecha; *Dejarla así* la deja no realizada sin otra). "nueva": el "no fui" ya quedó registrado y
   * se agenda una visita nueva (mismo lugar y técnico).
   */
  modo?: "reprogramar" | "nofui" | "nueva";
  motivo?: string | null;
}

export const RESCHEDULE_BUTTONS = [
  { id: "reprogramar", title: "Reprogramar" },
  { id: "dejarla así", title: "Dejarla así" },
];
const RESCHEDULE_WORD = /^(?:reprogramar(?:la)?|reprograma(?:la)?|cambiar(?:la)?(?: de)?(?: fecha| hora)?|mover(?:la)?|s[ií])[.!]*$/i;
const KEEP_WORD = /^(?:dejar(?:la)?(?: as[ií])?|d[eé]jala(?: as[ií])?|as[ií] est[aá] bien|no|no gracias|est[aá] bien)[.!]*$/i;
const RESCHEDULE_FILLER = /^(?:(?:mejor|para|pasala|p[aá]sala|mu[eé]vela|c[aá]mbiala|reprogr[a-z]*|al?|el|la|las|de|en|y|ok|s[ií]|mejor)[\s,.!]*)*$/i;
const rescheduleQuestion = (company: Company) => `¿Para qué día y hora reprogramo la cita con *${company.razonSocial}*? (p. ej. *jueves 4pm* o *19/11 9:00*, o *cancelar*)`;

async function offerReschedule(ctx: PortalContext, company: Company, appt: Appointment, note?: string): Promise<void> {
  const step: Omit<CitaReprogramarStep, "createdAt"> = { kind: "cita_reprogramar", appointmentId: appt.id, companyId: company.id };
  await setPending(ctx.store, ctx.from, step, ctx.now);
  const body = [
    `📅 Ya existe una cita con *${company.razonSocial}* el *${formatCitaDate(appt.startsAt)}*${appt.lugar ? ` en ${appt.lugar}` : ""}. No creé otra.`,
    note || null,
    "¿Quieres reprogramarla? Responde el nuevo día y hora, o elige.",
  ]
    .filter(Boolean)
    .join("\n");
  await replyButtons(ctx, body, RESCHEDULE_BUTTONS);
}

/** Mueve la cita existente: misma cita (mismo UID en el .ics, SEQUENCE mayor), próxima acción y actividad. */
async function rescheduleCita(ctx: PortalContext, company: Company, appt: Appointment, date: Date): Promise<void> {
  const { store, user, now } = ctx;
  const from = appt.startsAt;
  const moved = (await store.updateAppointment(appt.id, { startsAt: date })) ?? { ...appt, startsAt: date };
  const opp = appt.opportunityId ? await store.getOpportunity(appt.opportunityId).catch(() => null) : null;
  // la próxima acción solo sigue a la cita si apuntaba a ella (no se pisa una próxima acción posterior distinta)
  if (opp && opp.proximaAccion === "Visita" && opp.proximaAccionAt?.getTime() === from.getTime()) await store.updateOpportunity(opp.id, { proximaAccionAt: date });
  await followAppointmentMove(store, appt.id, date).catch(() => undefined); // corrida M: la tarea sigue a la cita
  // mismo UID y SEQUENCE mayor: Outlook mueve la cita que ya tenía en vez de crear otra
  const sequence = await nextSequence(store, appt, now);
  const contacts = await store.listContacts(company.id);
  const invite = await sendCitaInvite(ctx, company, moved, contacts, "reprogramar", sequence);
  await store.addActivity({
    companyId: company.id,
    opportunityId: appt.opportunityId,
    userId: user.id,
    tipo: "cita",
    texto: `Cita reprogramada del ${formatCitaDate(from)} al ${formatCitaDate(date)}.`,
    canal: "whatsapp",
    occurredAt: now,
    data: { appointmentId: appt.id, startsAt: date.toISOString(), antes: from.toISOString(), reprogramada: true, invitacion: inviteData(invite) },
  });
  const lines = [
    `🔁 Reprogramé la cita con *${company.razonSocial}*: del ${formatCitaDate(from)} al *${formatCitaDate(date)}*${moved.lugar ? ` en ${moved.lugar}` : ""}.`,
    ...inviteLines(invite, "reprogramar", loadPortalConfig().techLead.nombre),
    ...(await calendarLinkLines(ctx, company, moved, contacts)),
  ];
  await ctx.reply(lines.join("\n"));
  await sendCitaIcs(ctx, company, moved, contacts, sequence);
}

const reprogramarHandler: Parameters<typeof registerPendingHandler>[1] = async (ctx, step, raw) => {
  const s = step as CitaReprogramarStep;
  const heardText = await citaAnswer(ctx, raw);
  if (heardText === null) return true;
  const t = heardText.trim().replace(/[.!]+$/, "");
  const [company, appt] = await Promise.all([ctx.store.getCompany(s.companyId), ctx.store.getAppointment(s.appointmentId)]);
  if (!company || !appt || (s.modo !== "nueva" && appt.estado !== "programada")) {
    await clearPending(ctx.store, ctx.from);
    await ctx.reply("Esa cita ya no está programada; no la cambié.");
    return true;
  }
  if (KEEP_WORD.test(t) || (s.modo && /^(?:sin\s+(?:nueva\s+)?fecha|no\s+la\s+reprogramo|despu[eé]s\s+veo|luego\s+veo)$/i.test(t))) {
    await clearPending(ctx.store, ctx.from);
    if (s.modo === "nofui") await applyNoFui(ctx, company, appt, s.motivo ?? "otro", null);
    else if (s.modo === "nueva") await ctx.reply(`Listo. *${shortName(company.razonSocial)}* queda sin nueva visita: aparece en *sin paso* hasta que le agendes algo.`);
    else await ctx.reply(`Listo. Queda la cita con *${company.razonSocial}* el *${formatCitaDate(appt.startsAt)}*.`);
    return true;
  }
  if (RESCHEDULE_WORD.test(t)) {
    if (!canEditCompany(ctx.user, company)) {
      await clearPending(ctx.store, ctx.from);
      await ctx.reply(notYours(company));
      return true;
    }
    await setPending(ctx.store, ctx.from, { ...s, kind: "cita_reprogramar_fecha", asked: true }, ctx.now);
    await ctx.reply(rescheduleQuestion(company));
    return true;
  }
  // el nuevo día y hora (o solo la hora, si ya dio el día)
  let date: Date | null = null;
  let allDay = false;
  // solo una fecha (con relleno corto: "mejor el jueves 4pm", "para el 19/11 a las 9"): un reporte o una cotización que
  // menciona un día ("quedamos en mandarle la cotización el jueves") no es la respuesta
  const dm0 = parseSpanishDateTime(t, ctx.now);
  // con el día ya dado, una hora sola ("10am") es la hora de ese día, no de hoy
  const dm = dm0 && RESCHEDULE_FILLER.test(dm0.rest) && !(s.day && dm0.timeOnly) ? dm0 : null;
  if (dm) {
    date = dm.date;
    allDay = !!dm.allDay;
  } else if (s.day) {
    const tod = parseTimeOfDay(t);
    if (tod) date = atLimaTime(new Date(s.day), tod);
  }
  if (!date) return false;
  if (!canEditCompany(ctx.user, company)) {
    await clearPending(ctx.store, ctx.from);
    await ctx.reply(notYours(company));
    return true;
  }
  if (isPast(date, allDay, ctx.now)) {
    await ctx.reply(`${pastReply(date, allDay)} (o *cancelar*)`);
    return true;
  }
  if (allDay) {
    await setPending(ctx.store, ctx.from, { ...s, kind: "cita_reprogramar_fecha", asked: true, day: date.toISOString() }, ctx.now);
    await ctx.reply(hourQuestion(company, date));
    return true;
  }
  const clash = await findDuplicateCita(ctx.store, company.id, date, appt.id);
  if (clash) {
    await ctx.reply(`📅 Ya existe una cita con *${company.razonSocial}* el *${formatCitaDate(clash.startsAt)}*. Elige otro día u hora (o *cancelar*).`);
    return true;
  }
  await clearPending(ctx.store, ctx.from);
  if (s.modo === "nofui") {
    await applyNoFui(ctx, company, appt, s.motivo ?? "otro", date);
    return true;
  }
  if (s.modo === "nueva") {
    await newVisitAfterNoFui(ctx, company, appt, date);
    return true;
  }
  if (date.getTime() === appt.startsAt.getTime()) {
    await ctx.reply(`La cita con *${company.razonSocial}* ya es el *${formatCitaDate(date)}*; no cambié nada.`);
    return true;
  }
  if (s.modo === "reprogramar") await applyReprogramar(ctx, company, appt, date);
  else await rescheduleCita(ctx, company, appt, date);
  return true;
};
registerPendingHandler("cita_reprogramar", reprogramarHandler);
registerPendingHandler("cita_reprogramar_fecha", reprogramarHandler);

registerPausable("cita_reprogramar_fecha", {
  async describe(ctx, step) {
    const s = step as CitaReprogramarStep;
    const c = await citaCompany(ctx, s.companyId);
    const what = s.modo === "nueva" ? "nueva visita a" : "reprogramar la cita con";
    return { companyId: s.companyId, label: `${what} ${c ? shortName(c.razonSocial) : "la empresa"}`, missing: s.day ? "falta la hora" : "falta el nuevo día y hora" };
  },
  async resume(ctx, step, prefix) {
    const c = await citaCompany(ctx, (step as CitaReprogramarStep).companyId);
    if (!c) return void (await ctx.reply("Esa empresa ya no está en el padrón."));
    await askAgain(ctx, step, prefix, rescheduleQuestion(c));
  },
  ayuda: () => ({ esperaba: "el nuevo día y hora", ejemplo: "jueves 3pm", opciones: [{ id: "mañana 10am", title: "Mañana 10am" }, { id: "pasado mañana 10am", title: "Pasado mañana 10am" }] }),
});

// ── corrida M: la visita que no se hizo, y reprogramar (noFui / reprogramarVisita) ──

/**
 * La voz en las respuestas de `cita` y la normalización de lo dictado ("a las diez" -> "a las 10"): las engancha
 * commands/agenda.ts (setCitaVoiceHooks). Así este módulo, que también importan el cron diario y otras entradas públicas
 * (isWindowError), no arrastra Deepgram ni el modelo (auth/public-entries.test.ts).
 */
export interface CitaVoiceHooks {
  /** La transcripción normalizada de la nota de voz del mensaje; null = ya se respondió el error. */
  answer(ctx: PortalContext): Promise<string | null>;
  normalize(text: string): string;
}
let voiceHooks: CitaVoiceHooks | null = null;

export function setCitaVoiceHooks(hooks: CitaVoiceHooks | null): void {
  voiceHooks = hooks;
}

/** Respuesta escrita o dictada (la transcripción con los números en cifras). null = ya se respondió el error de la voz. */
async function citaAnswer(ctx: PortalContext, text: string): Promise<string | null> {
  if (ctx.msg.type === "audio" && ctx.msg.media && voiceHooks) return voiceHooks.answer(ctx);
  return text;
}

const normalizeSpoken = (text: string) => (voiceHooks ? voiceHooks.normalize(text) : text);

export const CAMBIO_USAGE = "Dímelo así (escrito o por voz): *no fui a ZBUSS, el cliente canceló*, *no fui a ZBUSS, reprográmala para el viernes a las 10* o *reprogramar visita de ZBUSS al lunes 10am*.";

/** Lo de la frase que sigue al elegir la empresa (y la visita). */
interface CambioArgs {
  modo: CambioVisita["modo"];
  /** ISO; con allDay, la medianoche de Lima. */
  fecha: string | null;
  allDay: boolean;
  /** Id de motivosNoFui (o null: se pregunta). */
  motivo: string | null;
}

const cambioName = (c: Company) => shortName(c.razonSocial);

/** Paso: elegir entre varias visitas abiertas de la empresa (`ids` en el orden mostrado). */
interface CitaCualStep extends PendingStep {
  kind: "cita_cual";
  companyId: number;
  ids: number[];
  args: CambioArgs;
}

/** Paso: falta el motivo del "no fui". */
interface CitaNoFuiMotivoStep extends PendingStep {
  kind: "cita_nofui_motivo";
  companyId: number;
  appointmentId: number;
  args: CambioArgs;
}

/** La frase completa ("no fui a Prisma, el cliente canceló"; `cita no fui …`, `cita reprogramar …`). */
export async function cambioVisita(ctx: PortalContext, raw: string): Promise<void> {
  const p = parseCambioVisita(normalizeSpoken(raw), ctx.now);
  if (!p) {
    await ctx.reply(CAMBIO_USAGE);
    return;
  }
  const cfg = agendaConfig();
  const args: CambioArgs = { modo: p.modo, fecha: p.fecha ? p.fecha.date.toISOString() : null, allDay: !!p.fecha?.allDay, motivo: p.motivoTexto ? motivoNoFuiDe(p.motivoTexto, cfg.motivosNoFui) : null };
  if (p.fecha && isPast(p.fecha.date, p.fecha.allDay, ctx.now)) {
    await ctx.reply(pastReply(p.fecha.date, p.fecha.allDay));
    return;
  }
  const split = await splitCompany(ctx.store, p.resto);
  const company = await resolveCompany(ctx, split?.query ?? p.resto, "cita_cambio", args as unknown as Record<string, unknown>, { preferOwn: true });
  if (company) await cambioConEmpresa(ctx, company, args);
}

async function cambioConEmpresa(ctx: PortalContext, company: Company, args: CambioArgs): Promise<void> {
  if (!canEditCompany(ctx.user, company)) {
    await ctx.reply(notYours(company));
    return;
  }
  const rows = (await ctx.store.listAppointments({ companyId: company.id, estado: "programada" })).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  // "no fui": la visita que ya pasó o es de hoy (si no hay, cualquiera abierta)
  const endToday = addDays(limaStartOfDay(ctx.now), 1).getTime();
  const pasadas = rows.filter((r) => r.startsAt.getTime() < endToday);
  const open = args.modo === "nofui" && pasadas.length ? pasadas : rows;
  if (!open.length) {
    await ctx.reply(`No encuentro una visita programada con *${cambioName(company)}*. Para agendar una: *cita ${cambioName(company)} viernes 10am*.`);
    return;
  }
  if (open.length > 1) {
    const shown = open.slice(0, 10);
    const step: Omit<CitaCualStep, "createdAt"> = { kind: "cita_cual", companyId: company.id, ids: shown.map((r) => r.id), args };
    await setPending(ctx.store, ctx.from, step, ctx.now);
    const body = `*${cambioName(company)}* tiene ${open.length} visitas abiertas. ¿Cuál?\n${shown.map((r, i) => `*${i + 1}.* ${formatCitaDate(r.startsAt)}${r.lugar ? ` — ${r.lugar}` : ""}`).join("\n")}`;
    const rowsList = shown.map((r, i) => ({ id: String(i + 1), title: formatCitaDate(r.startsAt).slice(0, 24), ...(r.lugar ? { description: r.lugar.slice(0, 72) } : {}) }));
    await replyList(ctx, body, "Elegir visita", rowsList, { fallback: body });
    return;
  }
  await aplicarCambio(ctx, company, open[0], args);
}

async function aplicarCambio(ctx: PortalContext, company: Company, appt: Appointment, args: CambioArgs): Promise<void> {
  const date = args.fecha ? new Date(args.fecha) : null;
  if (args.modo === "nofui" && !args.motivo) {
    const step: Omit<CitaNoFuiMotivoStep, "createdAt"> = { kind: "cita_nofui_motivo", companyId: company.id, appointmentId: appt.id, args };
    await setPending(ctx.store, ctx.from, step, ctx.now);
    const cfg = agendaConfig();
    const body = `¿Qué pasó con la visita a *${cambioName(company)}* del ${formatCitaDate(appt.startsAt)}?\n${cfg.motivosNoFui.map((m, i) => `*${i + 1}.* ${m.etiqueta}`).join("\n")}`;
    await replyList(ctx, body, "Motivo", cfg.motivosNoFui.map((m, i) => ({ id: String(i + 1), title: m.etiqueta.slice(0, 24) })), { fallback: body });
    return;
  }
  const askDate = async (day: Date | null) => {
    const step: Omit<CitaReprogramarStep, "createdAt"> = { kind: "cita_reprogramar_fecha", appointmentId: appt.id, companyId: company.id, asked: true, modo: args.modo, motivo: args.motivo, ...(day ? { day: day.toISOString() } : {}) };
    await setPending(ctx.store, ctx.from, step, ctx.now);
    await ctx.reply(day ? hourQuestion(company, day) : rescheduleQuestion(company));
  };
  if (args.modo === "reprogramar") {
    if (!date) return askDate(null);
    if (args.allDay) return askDate(date);
    const clash = await findDuplicateCita(ctx.store, company.id, date, appt.id);
    if (clash) {
      await ctx.reply(`📅 Ya existe una cita con *${company.razonSocial}* el *${formatCitaDate(clash.startsAt)}*. Elige otro día u hora (o *cancelar*).`);
      return askDate(null);
    }
    await applyReprogramar(ctx, company, appt, date);
    return;
  }
  // no fui: con el día sin hora, se pide la hora (y entonces queda registrado con la nueva visita)
  if (date && args.allDay) return askDate(date);
  await applyNoFui(ctx, company, appt, args.motivo!, date);
}

/** Envía el .ics de respaldo de la nueva cita (la invitación por correo ya la mandó calendarHookFor). */
async function sendNewIcs(ctx: PortalContext, company: Company, appt: Appointment | null): Promise<void> {
  if (!appt) return;
  await sendCitaIcs(ctx, company, appt, await ctx.store.listContacts(company.id)).catch((err: Error) => ctx.log(`portal: no pude mandar el .ics de la cita ${appt.id}: ${err.message}`));
}

async function applyReprogramar(ctx: PortalContext, company: Company, appt: Appointment, date: Date): Promise<void> {
  const r = await reprogramarVisita(ctx.store, { appointmentId: appt.id, user: ctx.user, dueAt: date, conHora: true, now: ctx.now, canal: ctx.msg.type === "audio" ? "voz" : "whatsapp", calendar: calendarHookFor(ctx) });
  if (!r.ok) {
    await ctx.reply(r.text);
    return;
  }
  const lines = [
    `🔁 Reprogramé la visita a *${company.razonSocial}*: del ${formatCitaDate(appt.startsAt)} al *${formatCitaDate(date)}*${appt.lugar ? ` en ${appt.lugar}` : ""}.`,
    "La anterior queda en el historial como reprogramada.",
    ...r.calendarLines,
  ];
  await ctx.reply(lines.join("\n"));
  await sendNewIcs(ctx, company, r.appointment);
}

async function applyNoFui(ctx: PortalContext, company: Company, appt: Appointment, motivo: string, date: Date | null): Promise<void> {
  const cfg = agendaConfig();
  const r = await noFui(ctx.store, { appointmentId: appt.id, user: ctx.user, motivo, nuevaFecha: date ? { dueAt: date, conHora: true } : null, now: ctx.now, canal: ctx.msg.type === "audio" ? "voz" : "whatsapp", calendar: calendarHookFor(ctx) });
  if (!r.ok) {
    await ctx.reply(r.text);
    return;
  }
  const head = `✔ Visita a *${company.razonSocial}* del ${formatCitaDate(appt.startsAt)}: *no realizada* (${motivoLabel(cfg.motivosNoFui, motivo)}). Queda en el historial.`;
  if (date) {
    await ctx.reply([head, `📅 Nueva visita: *${formatCitaDate(date)}*${appt.lugar ? ` en ${appt.lugar}` : ""}.`, ...r.calendarLines].join("\n"));
    await sendNewIcs(ctx, company, r.appointment);
    return;
  }
  // sin nueva fecha: se ofrece reprogramar en el acto (el "no fui" ya quedó)
  const step: Omit<CitaReprogramarStep, "createdAt"> = { kind: "cita_reprogramar", appointmentId: appt.id, companyId: company.id, modo: "nueva", motivo };
  await setPending(ctx.store, ctx.from, step, ctx.now);
  const body = [head, ...r.calendarLines, "¿La reprogramo? Dime el nuevo día y hora, o elige."].join("\n");
  await replyButtons(ctx, body, RESCHEDULE_BUTTONS);
}

/** Tras un "no fui" sin fecha: la visita nueva (mismo lugar y técnico; su visita de Match Venta si la tenía). */
async function newVisitAfterNoFui(ctx: PortalContext, company: Company, old: Appointment, date: Date): Promise<void> {
  const appt = await createCita(ctx, company, { date, lugar: old.lugar, conTecnico: old.conTecnico });
  if (!appt || appt.id === old.id || appt.startsAt.getTime() !== date.getTime()) return;
  const [mv] = await ctx.store.listMatchVisits({ appointmentIds: [old.id] }).catch(() => []);
  if (mv && !(await ctx.store.listMatchVisits({ appointmentIds: [appt.id] }).catch(() => [])).length) {
    await ctx.store.addMatchVisit({ appointmentId: appt.id, companyId: mv.companyId, userId: mv.userId, productCode: mv.productCode, motivo: mv.motivo }).catch(() => undefined);
  }
}

registerPortalCommand("cita_cambio", cambioVisita);
registerCompanyAction("cita_cambio", (ctx, company, args) => cambioConEmpresa(ctx, company, args as unknown as CambioArgs));

registerPendingHandler("cita_cual", async (ctx, step, raw) => {
  const s = step as CitaCualStep;
  const text = await citaAnswer(ctx, raw);
  if (text === null) return true;
  const m = /^(?:(?:la|el|opci[oó]n|nro|n[uú]mero|visita)\s*)?(\d{1,2})[.!]?$/i.exec(text.trim());
  let id: number | null = m ? (s.ids[parseInt(m[1], 10) - 1] ?? null) : null;
  if (!id) {
    // o la fecha de la visita ("la del jueves"): el día de semana más reciente o el próximo
    const appts = (await Promise.all(s.ids.map((i) => ctx.store.getAppointment(i)))).filter((a): a is Appointment => !!a);
    const days = [parseSpanishDateTime(text, ctx.now), parseSpanishDateTime(text, addDays(ctx.now, -7))].filter((d): d is NonNullable<typeof d> => !!d).map((d) => limaDateKey(d.date));
    const hit = appts.filter((a) => days.includes(limaDateKey(a.startsAt)));
    if (hit.length === 1) id = hit[0].id;
  }
  if (!id) return false;
  const [company, appt] = await Promise.all([ctx.store.getCompany(s.companyId), ctx.store.getAppointment(id)]);
  await clearPending(ctx.store, ctx.from);
  if (!company || !appt || appt.estado !== "programada") {
    await ctx.reply("Esa visita ya no está programada; no la cambié.");
    return true;
  }
  await aplicarCambio(ctx, company, appt, s.args);
  return true;
});

registerPendingHandler("cita_nofui_motivo", async (ctx, step, raw) => {
  const s = step as CitaNoFuiMotivoStep;
  const text = await citaAnswer(ctx, raw);
  if (text === null) return true;
  const motivo = motivoNoFuiDe(text, agendaConfig().motivosNoFui);
  if (!motivo) return false;
  const [company, appt] = await Promise.all([ctx.store.getCompany(s.companyId), ctx.store.getAppointment(s.appointmentId)]);
  await clearPending(ctx.store, ctx.from);
  if (!company || !appt || appt.estado !== "programada") {
    await ctx.reply("Esa visita ya no está programada; no la cambié.");
    return true;
  }
  await aplicarCambio(ctx, company, appt, { ...s.args, motivo });
  return true;
});

registerPausable("cita_cual", {
  async describe(ctx, step) {
    const s = step as CitaCualStep;
    const c = await citaCompany(ctx, s.companyId);
    return { companyId: s.companyId, label: `${s.args.modo === "nofui" ? "visita no realizada" : "reprogramar la visita"} de ${c ? shortName(c.razonSocial) : "la empresa"}`, missing: `falta elegir entre ${s.ids.length} visitas` };
  },
  async resume(ctx, step, prefix) {
    const s = step as CitaCualStep;
    const appts = (await Promise.all(s.ids.map((i) => ctx.store.getAppointment(i)))).filter((a): a is Appointment => !!a);
    await askAgain(ctx, step, prefix, `¿Cuál visita? ${appts.map((a, i) => `*${i + 1}.* ${formatCitaDate(a.startsAt)}`).join(" · ")}`);
  },
  ayuda: (_ctx, step) => ({ esperaba: "el número de la visita", ejemplo: "1", opciones: ((step as CitaCualStep).ids ?? []).slice(0, 8).map((_id, i) => ({ id: String(i + 1), title: `Visita ${i + 1}` })) }),
});

registerPausable("cita_nofui_motivo", {
  async describe(ctx, step) {
    const s = step as CitaNoFuiMotivoStep;
    const c = await citaCompany(ctx, s.companyId);
    return { companyId: s.companyId, label: `visita no realizada de ${c ? shortName(c.razonSocial) : "la empresa"}`, missing: "falta el motivo" };
  },
  async resume(ctx, step, prefix) {
    await askAgain(ctx, step, prefix, `¿Qué pasó? ${agendaConfig().motivosNoFui.map((m, i) => `*${i + 1}.* ${m.etiqueta}`).join(" · ")}`);
  },
  ayuda: () => ({ esperaba: "el motivo", ejemplo: "el cliente canceló", opciones: agendaConfig().motivosNoFui.slice(0, 8).map((m, i) => ({ id: String(i + 1), title: m.etiqueta.slice(0, 20) })) }),
});

// ── flujo del comando ──

interface CitaArgs {
  fecha: string;
  allDay: boolean;
  lugar: string | null;
  conTecnico: boolean;
  note?: string;
}

/** Paso pendiente: la cita tiene día pero falta la hora. */
export interface CitaHoraStep extends PendingStep {
  kind: "cita_hora";
  companyId: number;
  /** ISO de la medianoche (Lima) del día. */
  day: string;
  lugar: string | null;
  conTecnico: boolean;
}

/** Paso pendiente: la cita tiene empresa pero falta el día (y la hora). */
export interface CitaFechaStep extends PendingStep {
  kind: "cita_fecha";
  companyId: number;
  lugar: string | null;
  conTecnico: boolean;
}

/** Paso pendiente: la cita tiene día pero falta la empresa. */
export interface CitaEmpresaStep extends PendingStep {
  kind: "cita_empresa";
  args: CitaArgs;
}

const notYours = (company: Company) => `*${company.razonSocial}* no es tuya. Primero: *asignarme ${company.ruc}* (o pide al supervisor).`;

const hourQuestion = (company: Company, day: Date) => `¿A qué hora es la cita con *${company.razonSocial}* el ${formatCitaDate(day, true)}? Responde la hora (p. ej. *10am* o *15:30*).`;
const dateQuestion = (company: Company) => `¿Qué día y a qué hora es la cita con *${company.razonSocial}*? (p. ej. *martes 10am* o *15/11 9:00*)`;
const companyQuestion = (a: Pick<CitaArgs, "fecha" | "allDay">) => `¿Con qué empresa es la cita del ${formatCitaDate(new Date(a.fecha), a.allDay)}? Escribe el nombre o el RUC.`;

async function askHour(ctx: PortalContext, company: Company, day: Date, lugar: string | null, conTecnico: boolean, note = ""): Promise<void> {
  const step: Omit<CitaHoraStep, "createdAt"> = { kind: "cita_hora", companyId: company.id, day: day.toISOString(), lugar, conTecnico };
  await setPending(ctx.store, ctx.from, step, ctx.now);
  await ctx.reply(`${note ? `${note}\n` : ""}${hourQuestion(company, day)}`);
}

/** Puede agendarle una visita: la puede editar, o no tiene dueño y es vendedor activo (createCita se la asigna). */
const canBookCita = (user: PortalContext["user"], company: Company) => canEditCompany(user, company) || (company.ownerUserId === null && user.activo && user.rol === "vendedor");

async function continueCita(ctx: PortalContext, company: Company, a: CitaArgs): Promise<void> {
  if (!canBookCita(ctx.user, company)) {
    await ctx.reply(notYours(company));
    return;
  }
  const date = new Date(a.fecha);
  if (a.allDay) {
    await askHour(ctx, company, date, a.lugar, a.conTecnico, a.note);
    return;
  }
  await createCita(ctx, company, { date, lugar: a.lugar, conTecnico: a.conTecnico, note: a.note });
}

/** Empresa sin día: pregunta el día y la hora (paso cita_fecha). */
async function askCitaDate(ctx: PortalContext, company: Company, a: { lugar: string | null; conTecnico: boolean; note?: string }): Promise<void> {
  if (!canBookCita(ctx.user, company)) {
    await ctx.reply(notYours(company));
    return;
  }
  const step: Omit<CitaFechaStep, "createdAt"> = { kind: "cita_fecha", companyId: company.id, lugar: a.lugar, conTecnico: a.conTecnico };
  await setPending(ctx.store, ctx.from, step, ctx.now);
  await ctx.reply(`${a.note ? `${a.note}\n` : ""}${dateQuestion(company)}`);
}

function pastReply(date: Date, allDay: boolean): string {
  return `Esa fecha ya pasó (${formatCitaDate(date, allDay)}). Escribe otro día y hora.`;
}

const isPast = (date: Date, allDay: boolean, now: Date) => (allDay ? date.getTime() < limaStartOfDay(now).getTime() : date.getTime() <= now.getTime());

// ── cancelar una cita (corrida J, punto 4: la cancelación también llega al calendario) ──

export const CITA_CANCEL_USAGE = "Escríbelo así: *cita cancelar ZBUSS* (si tiene varias citas, añade el día y la hora: *cita cancelar ZBUSS jueves 4pm*).";

/** "cancelar zbuss", "anular la cita con zbuss jueves 4pm" (lo que sigue a `cita`). */
const CANCEL_RE = /^(?:cancelar|cancela|anular|anula)(?:\s+(?:la\s+)?(?:cita\s+)?(?:con\s+|de\s+)?(.*))?$/i;

interface CitaCancelArgs {
  /** Día (y hora) para elegir entre varias citas. */
  fecha: string | null;
  allDay: boolean;
}

/** Marca la cita como cancelada, despeja la próxima acción si apuntaba a ella, anota la actividad y manda la cancelación. */
async function cancelCita(ctx: PortalContext, company: Company, appt: Appointment): Promise<void> {
  const { store, user, now } = ctx;
  const cancelled = (await store.updateAppointment(appt.id, { estado: "cancelada" })) ?? { ...appt, estado: "cancelada" as const };
  const opp = appt.opportunityId ? await store.getOpportunity(appt.opportunityId).catch(() => null) : null;
  if (opp && opp.proximaAccion === "Visita" && opp.proximaAccionAt?.getTime() === appt.startsAt.getTime()) await store.updateOpportunity(opp.id, { proximaAccion: null, proximaAccionAt: null });
  await cancelRowsForAppointment(store, appt.id, { userId: user.id, at: now }).catch(() => undefined); // corrida M
  const contacts = await store.listContacts(company.id);
  const invite = await sendCitaInvite(ctx, company, cancelled, contacts, "cancelar", await nextSequence(store, appt, now));
  const when = formatCitaDate(appt.startsAt);
  await store.addActivity({
    companyId: company.id,
    opportunityId: appt.opportunityId,
    userId: user.id,
    tipo: "cita",
    texto: `Cita del ${when} cancelada.`,
    canal: "whatsapp",
    occurredAt: now,
    data: { appointmentId: appt.id, startsAt: appt.startsAt.toISOString(), cancelada: true, invitacion: inviteData(invite) },
  });
  await ctx.reply([`🗑️ Cancelé la cita con *${company.razonSocial}* del *${when}*${appt.lugar ? ` en ${appt.lugar}` : ""}.`, ...inviteLines(invite, "cancelar", loadPortalConfig().techLead.nombre)].join("\n"));
}

async function cancelForCompany(ctx: PortalContext, company: Company, a: CitaCancelArgs): Promise<void> {
  if (!canEditCompany(ctx.user, company)) {
    await ctx.reply(notYours(company));
    return;
  }
  let rows = (await ctx.store.listAppointments({ companyId: company.id, estado: "programada", from: ctx.now })).sort((x, y) => x.startsAt.getTime() - y.startsAt.getTime());
  const date = a.fecha ? new Date(a.fecha) : null;
  if (date) {
    rows = a.allDay
      ? rows.filter((r) => limaDateKey(r.startsAt) === limaDateKey(date))
      : rows.filter((r) => Math.floor(r.startsAt.getTime() / 60_000) === Math.floor(date.getTime() / 60_000));
  }
  if (!rows.length) {
    await ctx.reply(`No hay citas programadas con *${company.razonSocial}*${date ? ` el ${formatCitaDate(date, a.allDay)}` : ""}; no cancelé nada.`);
    return;
  }
  if (rows.length > 1) {
    const list = rows.slice(0, 5).map((r) => `*${formatCitaDate(r.startsAt)}*`).join(", ");
    await ctx.reply(`*${company.razonSocial}* tiene ${rows.length} citas programadas: ${list}. ¿Cuál cancelo? ${CITA_CANCEL_USAGE}`);
    return;
  }
  await cancelCita(ctx, company, rows[0]);
}

async function cancelCitaCommand(ctx: PortalContext, rest: string): Promise<void> {
  let query = rest.trim();
  let args: CitaCancelArgs = { fecha: null, allDay: false };
  const dm = parseSpanishDateTime(query, ctx.now);
  if (dm && dm.before.trim()) {
    query = dm.before.replace(/[\s,;:-]+(?:para|el|del)?$/i, "").trim();
    args = { fecha: dm.date.toISOString(), allDay: !!dm.allDay };
  }
  if (!query) {
    await ctx.reply(`¿De qué empresa es la cita? ${CITA_CANCEL_USAGE}`);
    return;
  }
  const split = await splitCompany(ctx.store, query);
  const company = await resolveCompany(ctx, split?.query ?? query, "cita_cancelar", args as unknown as Record<string, unknown>);
  if (company) await cancelForCompany(ctx, company, args);
}

registerCompanyAction("cita_cancelar", (ctx, company, args) => cancelForCompany(ctx, company, args as unknown as CitaCancelArgs));

registerCompanyAction("cita", (ctx, company, args) => continueCita(ctx, company, args as unknown as CitaArgs));
registerCompanyAction("cita_sin_fecha", (ctx, company, args) => askCitaDate(ctx, company, args as unknown as { lugar: string | null; conTecnico: boolean }));

registerPortalCommand("cita", async (ctx, args) => {
  // corrida M: `cita no fui zbuss, el cliente canceló` / `cita reprogramar zbuss lunes 10am`
  const cambio = /^(no\s+fui|reprogramar|reprograma|mover)\s+(?:(?:la\s+)?(?:cita|visita)\s+)?(?:(?:a|al|de|del|con)\s+)?(\S.*)$/i.exec(args.trim());
  if (cambio) {
    await cambioVisita(ctx, /^no/i.test(cambio[1]) ? `no fui a ${cambio[2]}` : `reprogramar visita de ${cambio[2]}`);
    return;
  }
  const cancel = CANCEL_RE.exec(args.trim());
  if (cancel) {
    await cancelCitaCommand(ctx, cancel[1] ?? "");
    return;
  }
  const p = parseCitaArgs(args, ctx.now);
  if ("error" in p) {
    if (p.missing === "fecha" && p.text) {
      // "cita zbuss": la empresa sí está, falta el día -> se pregunta
      const split = await splitCompany(ctx.store, p.text);
      if (split) {
        const tech = TECH_RE.test(args);
        // lo que sobra suele ser una fecha que no se entendió ("la próxima semana"): se dice así
        const rest = leftover(split.rest);
        const a = { lugar: null, conTecnico: tech, note: rest ? `No entendí el día y la hora («${rest}»).` : undefined };
        const company = await resolveCompany(ctx, split.query, "cita_sin_fecha", a, { note: a.note });
        if (company) await askCitaDate(ctx, company, a);
        return;
      }
    }
    if (p.missing === "empresa" && p.partial) {
      // "cita el viernes 10am": falta la empresa -> se pregunta (paso cita_empresa)
      const d = p.partial;
      if (isPast(d.date, d.allDay, ctx.now)) {
        await ctx.reply(pastReply(d.date, d.allDay));
        return;
      }
      const citaArgs: CitaArgs = { fecha: d.date.toISOString(), allDay: d.allDay, lugar: d.lugar, conTecnico: d.conTecnico };
      const step: Omit<CitaEmpresaStep, "createdAt"> = { kind: "cita_empresa", args: citaArgs };
      await setPending(ctx.store, ctx.from, step, ctx.now);
      await ctx.reply(companyQuestion(citaArgs));
      return;
    }
    await ctx.reply(p.error);
    return;
  }
  if (isPast(p.date, p.allDay, ctx.now)) {
    await ctx.reply(pastReply(p.date, p.allDay));
    return;
  }
  // texto de más entre la empresa y la fecha ("zbuss para revisar llantas"): se usa la empresa y se dice lo demás
  const split = await splitCompany(ctx.store, p.empresa);
  const note = split ? unusedNote(split.rest) : "";
  const a: CitaArgs = { fecha: p.date.toISOString(), allDay: p.allDay, lugar: p.lugar, conTecnico: p.conTecnico, ...(note ? { note } : {}) };
  const company = await resolveCompany(ctx, split?.query ?? p.empresa, "cita", a as unknown as Record<string, unknown>, { note });
  if (company) await continueCita(ctx, company, a);
});

/** Respuesta a "¿qué día y a qué hora?": un día (con o sin hora). Otro texto no es respuesta. */
registerPendingHandler("cita_fecha", async (ctx, step, raw) => {
  const s = step as CitaFechaStep;
  const text = await citaAnswer(ctx, raw);
  if (text === null) return true;
  const dm = parseSpanishDateTime(text, ctx.now);
  if (!dm) return false;
  const allDay = !!dm.allDay;
  if (isPast(dm.date, allDay, ctx.now)) {
    await ctx.reply(`${pastReply(dm.date, allDay)} (o *cancelar*)`);
    return true;
  }
  await clearPending(ctx.store, ctx.from);
  const company = await ctx.store.getCompany(s.companyId);
  if (!company) {
    await ctx.reply("Esa empresa ya no está en el padrón.");
    return true;
  }
  if (allDay) await askHour(ctx, company, dm.date, s.lugar, s.conTecnico);
  else await createCita(ctx, company, { date: dm.date, lugar: s.lugar, conTecnico: s.conTecnico });
  return true;
});

/** Respuesta a "¿con qué empresa?": nombre o RUC (con texto de más). Si no nombra una empresa, no es respuesta. */
registerPendingHandler("cita_empresa", async (ctx, step, raw) => {
  const s = step as CitaEmpresaStep;
  const text = await citaAnswer(ctx, raw);
  if (text === null) return true;
  const split = await splitCompany(ctx.store, text.replace(/[.!?]+$/, ""));
  if (!split) return false;
  const note = unusedNote(split.rest);
  const a: CitaArgs = { ...s.args, ...(note ? { note } : {}) };
  const company = await resolveCompany(ctx, split.query, "cita", a as unknown as Record<string, unknown>, { note });
  if (company) await continueCita(ctx, company, a);
  return true;
});

/** Respuesta a "¿a qué hora?": "10", "10am", "a las 3 y media", "15:30". Otro texto no es respuesta. */
registerPendingHandler("cita_hora", async (ctx, step, raw) => {
  const s = step as CitaHoraStep;
  const text = await citaAnswer(ctx, raw);
  if (text === null) return true;
  const t = parseTimeOfDay(text);
  if (!t) return false;
  const date = atLimaTime(new Date(s.day), t);
  if (date.getTime() <= ctx.now.getTime()) {
    await ctx.reply(`${pastReply(date, false)} ¿A qué hora, entonces? (o *cancelar*)`);
    return true;
  }
  await clearPending(ctx.store, ctx.from);
  const company = await ctx.store.getCompany(s.companyId);
  if (!company) {
    await ctx.reply("Esa empresa ya no está en el padrón.");
    return true;
  }
  await createCita(ctx, company, { date, lugar: s.lugar, conTecnico: s.conTecnico });
  return true;
});

// ── en pausa (corrida D, punto 7): "cita con ZBUSS (falta día y hora)"; *Continuar* repite la pregunta ──

async function citaCompany(ctx: { store: PortalContext["store"] }, id: number): Promise<Company | null> {
  return ctx.store.getCompany(id).catch(() => null);
}

registerPausable("cita_fecha", {
  async describe(ctx, step) {
    const s = step as CitaFechaStep;
    const c = await citaCompany(ctx, s.companyId);
    return { companyId: s.companyId, label: `cita con ${c ? shortName(c.razonSocial) : "la empresa"}`, missing: "falta día y hora" };
  },
  async resume(ctx, step, prefix) {
    const c = await citaCompany(ctx, (step as CitaFechaStep).companyId);
    if (!c) return void (await ctx.reply("Esa empresa ya no está en el padrón."));
    await askAgain(ctx, step, prefix, dateQuestion(c));
  },
  ayuda: () => ({ esperaba: "el día y la hora de la cita", ejemplo: "martes 10am", opciones: [{ id: "mañana 10am", title: "Mañana 10am" }, { id: "pasado mañana 10am", title: "Pasado mañana 10am" }] }),
});

registerPausable("cita_hora", {
  async describe(ctx, step) {
    const s = step as CitaHoraStep;
    const c = await citaCompany(ctx, s.companyId);
    return { companyId: s.companyId, label: `cita con ${c ? shortName(c.razonSocial) : "la empresa"} el ${formatCitaDate(new Date(s.day), true)}`, missing: "falta la hora" };
  },
  async resume(ctx, step, prefix) {
    const s = step as CitaHoraStep;
    const c = await citaCompany(ctx, s.companyId);
    if (!c) return void (await ctx.reply("Esa empresa ya no está en el padrón."));
    await askAgain(ctx, step, prefix, hourQuestion(c, new Date(s.day)));
  },
  ayuda: () => ({ esperaba: "la hora de la cita", ejemplo: "10am", opciones: [{ id: "9am", title: "9am" }, { id: "11am", title: "11am" }, { id: "3pm", title: "3pm" }] }),
});

registerPausable("cita_empresa", {
  async describe(_ctx, step) {
    const s = step as CitaEmpresaStep;
    return { companyId: null, label: `cita del ${formatCitaDate(new Date(s.args.fecha), s.args.allDay)}`, missing: "falta la empresa" };
  },
  async resume(ctx, step, prefix) {
    await askAgain(ctx, step, prefix, companyQuestion((step as CitaEmpresaStep).args));
  },
  ayuda: () => ({ esperaba: "el nombre o el RUC de la empresa", ejemplo: "ZBUSS" }),
});
