/**
 * Corrida S, parte 3 — invitación por correo de llamadas y tareas CON HORA (las visitas siguen con la de la cita:
 * bot/commands/cita.ts). Solo con `calendario: "invitaciones"` y `calendarioAlcance: "todo_con_hora"`.
 *
 * Se concilia por usuario (syncTaskInvites): lo que DEBERÍA estar en su calendario (sus tareas pendientes con hora que no
 * son visita) contra lo que ya se le mandó (reminder_sends, tipos `calendario` = invitación/actualización y
 * `calendario_cancelar`). Así un solo gancho sirve para agendar, posponer, completar, reemplazar, soltar o cancelar, y
 * también cuando el usuario cambia de preferencia (pasar a "suscripcion" o "no", o a "solo visitas", cancela las
 * invitaciones que tenía: la suscripción y la invitación del mismo evento se verían dobles).
 *   - nueva (sin invitación entregada y la hora aún no pasó): REQUEST, SEQUENCE 0;
 *   - otra hora que la invitada: REQUEST con el mismo UID y SEQUENCE mayor (el cliente la mueve, no la duplica);
 *   - ya no pendiente (hecha, cancelada, reemplazada) o ya no corresponde: CANCEL con el mismo UID.
 * Sin duplicados: la clave `cal:na:<tarea>:<n>` (n = cuántos envíos tiene esa tarea) es única en reminder_sends, así que
 * dos conciliaciones a la vez no mandan lo mismo dos veces, y una tarea que ya tiene su invitación a esa hora no se toca.
 * Nunca lanza: el correo no debe hacer fallar la Agenda. Sin correo configurado (ni envío simulado) no hace nada.
 */
import { agendaConfig } from "../../agenda/settings";
import { contactLink } from "../../agenda/links";
import { calendarEmailStatus, calendarMailerConfigured, parseFromAddress, sendCalendarInvite } from "../../calendar/mail";
import { loadPortalConfig } from "../../config";
import { buildIcs, type IcsPerson } from "../../bot/ics";
import type { NextAction, PortalStore, ReminderSend } from "../../store/types";
import { formatLimaDateTime, limaDateKey } from "../../ui/time";
import { avisosGenerales, prefsDe } from "../prefs";
import { direccionCentro, eventoDe, fichaUrl, type TareaEvento } from "./eventos";

type Env = Record<string, string | undefined>;

export const INVITE_TIPO = "calendario";
export const INVITE_CANCEL_TIPO = "calendario_cancelar";
const KEY_RE = /^cal:na:(\d+):(\d+)$/;
const ENTREGADO = new Set(["enviado", "simulado"]);

export interface InviteSyncOpts {
  now?: Date;
  env?: Env;
  log?: (m: string) => void;
}

export interface InviteSyncResult {
  /** Tareas con invitación (o actualización) enviada. */
  invitadas: number[];
  canceladas: number[];
}

/** ¿Hay con qué mandar invitaciones? (sin consultas) */
export function invitacionesDisponibles(env: Env = process.env): boolean {
  if (!loadPortalConfig().appointments.invite.enabled) return false;
  return calendarEmailStatus(env).ready || calendarMailerConfigured();
}

/** La tarea entra a las invitaciones por correo (las visitas van por la cita). */
export const invitable = (a: Pick<NextAction, "tipo" | "conHora" | "estado">): boolean => a.estado === "pendiente" && a.conHora && a.tipo !== "visita";

interface Estado {
  envios: number;
  /** Lo último entregado de verdad: invitación a una hora, o cancelación. */
  ultimo: { cancelada: boolean; hora: Date | null } | null;
}

function estados(rows: ReminderSend[]): Map<number, Estado> {
  const out = new Map<number, Estado>();
  for (const r of [...rows].sort((a, b) => a.id - b.id)) {
    const m = KEY_RE.exec(r.dedupeKey);
    if (!m) continue;
    const id = Number(m[1]);
    const e = out.get(id) ?? { envios: 0, ultimo: null };
    e.envios = Math.max(e.envios, Number(m[2]) + 1);
    if (ENTREGADO.has(r.estado)) e.ultimo = { cancelada: r.tipo === INVITE_CANCEL_TIPO, hora: r.programadoPara };
    out.set(id, e);
  }
  return out;
}

/** Concilia las invitaciones de llamadas y tareas con hora de un usuario. Nunca lanza. */
export async function syncTaskInvites(store: PortalStore, userId: number, opts: InviteSyncOpts = {}): Promise<InviteSyncResult> {
  const result: InviteSyncResult = { invitadas: [], canceladas: [] };
  const env = opts.env ?? process.env;
  const log = opts.log ?? ((m: string) => console.log(`[portal] ${m}`));
  const now = opts.now ?? new Date();
  try {
    if (!invitacionesDisponibles(env)) return result;
    const generales = await avisosGenerales(store);
    const [prefs, user, sends] = await Promise.all([prefsDe(store, userId, generales), store.getUser(userId), store.listReminderSends({ userId, tipos: [INVITE_TIPO, INVITE_CANCEL_TIPO] })]);
    const quiere = prefs.calendario === "invitaciones" && prefs.calendarioAlcance === "todo_con_hora" && !!user?.email && !!user.activo;
    const estado = estados(sends);
    const activas = [...estado.entries()].filter(([, e]) => e.ultimo && !e.ultimo.cancelada).map(([id]) => id);
    if (!quiere && !activas.length) return result;
    const pendientes = quiere ? (await store.listNextActions({ userId, estado: "pendiente" })).filter(invitable) : [];
    const deseadas = new Map(pendientes.map((a) => [a.id, a]));

    const enviar: { action: NextAction; cancelar: boolean }[] = [];
    for (const a of pendientes) {
      const e = estado.get(a.id);
      const ult = e?.ultimo;
      if (ult && !ult.cancelada && ult.hora?.getTime() === a.dueAt.getTime()) continue;
      // sin invitación vigente: no se invita a algo cuya hora ya pasó
      if ((!ult || ult.cancelada) && a.dueAt.getTime() <= now.getTime()) continue;
      enviar.push({ action: a, cancelar: false });
    }
    for (const id of activas) {
      if (deseadas.has(id)) continue;
      const a = await store.getNextAction(id);
      if (a) enviar.push({ action: a, cancelar: true });
    }
    if (!enviar.length) return result;
    if (!user?.email) return result;

    const status = calendarEmailStatus(env);
    const from = status.ready ? status.from : parseFromAddress(env.EMAIL_FROM ?? "") ? env.EMAIL_FROM!.trim() : "Portal 360 Tyres (simulación) <citas@simulacion.invalid>";
    const org = parseFromAddress(from)!;
    const organizer: IcsPerson = { email: org.email, name: org.name ?? "360 Tyres" };
    const companyIds = [...new Set(enviar.map((x) => x.action.companyId).filter((x): x is number => x !== null))];
    const [companies, contacts, places] = companyIds.length
      ? await Promise.all([store.getCompaniesByIds(companyIds), store.listContactsFor(companyIds), store.listPlacesFor(companyIds).catch(() => [])])
      : [[], [], []];
    const portal = loadPortalConfig();
    const cfg = agendaConfig();

    for (const { action: a, cancelar } of enviar) {
      const n = estado.get(a.id)?.envios ?? 0;
      const c = companies.find((x) => x.id === a.companyId) ?? null;
      const cs = contacts.filter((x) => x.companyId === a.companyId);
      const te: TareaEvento = {
        key: `na:${a.id}`,
        actionId: a.id,
        tipo: a.tipo,
        appointmentId: null,
        companyId: a.companyId,
        razonSocial: c?.razonSocial ?? null,
        ruc: c?.ruc ?? null,
        dueAt: a.dueAt,
        conHora: true,
        nota: a.nota,
        contacto: contactLink(a.tipo, cs, { contactId: a.contactId }).contacto,
        lugar: direccionCentro(places.filter((p) => p.companyId === a.companyId)),
      };
      const ev = eventoDe(te, { cfg, duracionVisita: portal.appointments.durationMinutes, minutosAntes: generales.minutosAntes, minutosAntesVisita: generales.minutosAntesVisita, env });
      const claim = await store.claimReminderSend({
        userId,
        tipo: cancelar ? INVITE_CANCEL_TIPO : INVITE_TIPO,
        canal: "correo",
        dedupeKey: `cal:na:${a.id}:${n}`,
        dia: limaDateKey(a.dueAt),
        taskKeys: [`na:${a.id}`],
        actionId: a.id,
        asunto: ev.summary,
        estado: "omitido",
        programadoPara: a.dueAt,
        at: now,
      });
      if (!claim) continue; // otra conciliación ya mandó este mismo envío
      const method = cancelar ? "CANCEL" : "REQUEST";
      const ics = buildIcs({
        uid: ev.uid,
        start: ev.start,
        durationMinutes: ev.durationMinutes,
        summary: ev.summary,
        location: ev.location,
        description: ev.description,
        url: ev.url,
        stamp: now,
        alarmMinutes: ev.alarmMinutes,
        sequence: n,
        method,
        organizer,
        attendees: [{ email: user.email, name: user.nombre }],
      });
      const when = formatLimaDateTime(a.dueAt);
      const subject = cancelar ? `Cancelada: ${ev.summary} (${when})` : n > 0 ? `Reprogramada: ${ev.summary}, ${when}` : `${ev.summary}, ${when}`;
      const how = cancelar
        ? "Ya no está pendiente en tu Agenda: ábrela en tu calendario y pulsa «Quitar del calendario»."
        : n > 0
          ? "Ábrela y pulsa Aceptar: se mueve en tu calendario (no se duplica)."
          : `Ábrela y pulsa Aceptar para guardarla en tu calendario (te avisa ${generales.minutosAntes} minutos antes).`;
      const text = [`${ev.summary} — ${when}.`, how, "", ...(a.companyId ? [`Ficha: ${fichaUrl(a.companyId, env)}`, ""] : []), "Portal comercial 360 Tyres (mensaje automático)."].join("\n");
      const r = await sendCalendarInvite({ from, to: [user.email], subject, text, ics, method, fileName: `tarea-${a.id}.ics` }, env, portal.appointments.invite.transport);
      await store.updateReminderSend(claim.id, { estado: !r.configured ? "omitido" : r.sent ? "enviado" : "error", providerId: r.id ?? null, error: r.sent ? null : (r.error ?? null) });
      if (r.sent) (cancelar ? result.canceladas : result.invitadas).push(a.id);
      else log(`calendario: no pude enviar la ${cancelar ? "cancelación" : "invitación"} de la tarea ${a.id}: ${r.error ?? "?"}`);
    }
  } catch (err) {
    log(`calendario: invitaciones del usuario ${userId}: ${(err as Error)?.message ?? String(err)}`);
  }
  return result;
}
