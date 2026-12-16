/**
 * Corrida S, parte 3 — la suscripción al calendario: GET /api/calendario/<token>.ics (también webcal://).
 *
 * Contenido: la Agenda de ESE usuario (loadAgenda: las mismas tareas y reglas que ve en el portal), en la ventana de 30
 * días atrás a 90 adelante (días de Lima):
 *   - sus visitas con hora, siempre; con `calendarioAlcance: "todo_con_hora"`, también llamadas y tareas con hora;
 *   - las tareas sin hora (del mismo alcance) como eventos de día completo solo con `feedSinHora` (apagado por defecto);
 *   - nunca las sugerencias de "Para avanzar" (sondeo): no son tareas con fecha.
 * Las tareas hechas, canceladas, reemplazadas o no realizadas DESAPARECEN (no quedan marcadas): el calendario refleja lo
 * que falta hacer, igual que la Agenda; lo hecho queda en la ficha. Marcarlas dependería de cada cliente (STATUS:CANCELLED
 * en una suscripción unos lo tachan y otros lo muestran igual, con su aviso), mientras que un evento que ya no viene en el
 * archivo todos lo quitan en el siguiente refresco. Sin costos, márgenes ni datos de otros vendedores.
 *
 * Respuestas: 200 text/calendar con caché corta privada (private, max-age=300); 404 sin detalle si el token no existe o
 * su usuario está inactivo; 429 con Retry-After pasado el límite de intentos (ámbito calendarFeed, por IP y por token).
 */
import { checkRateLimit, clientIp, type RateLimitDeps } from "../../auth/rate-limit";
import { agendaConfig } from "../../agenda/settings";
import { loadAgenda } from "../../agenda/load";
import type { AgendaTask } from "../../agenda/select";
import { loadPortalConfig } from "../../config";
import type { Appointment, Company, CompanyPlace, PortalStore, PortalUser } from "../../store/types";
import { addDays, limaStartOfDay } from "../../ui/time";
import type { AvisosConfig, AvisosPrefs } from "../config";
import { avisosGenerales, prefsDe } from "../prefs";
import { buildFeedIcs } from "./ics-feed";
import { direccionCentro, eventoDe, type TareaEvento } from "./eventos";
import { calendarName, feedUserIdDe } from "./token";

type Env = Record<string, string | undefined>;

export const VENTANA_ATRAS_DIAS = 30;
export const VENTANA_ADELANTE_DIAS = 90;
export const FEED_CACHE = "private, max-age=300";
export const FEED_CONTENT_TYPE = "text/calendar; charset=utf-8";

/** ¿Esta tarea entra al calendario con estas preferencias? */
export function entraAlCalendario(t: Pick<AgendaTask, "tipo" | "conHora" | "derivada">, prefs: Pick<AvisosPrefs, "calendarioAlcance" | "feedSinHora">): boolean {
  if (t.derivada === "sondeo") return false;
  const enAlcance = t.tipo === "visita" || prefs.calendarioAlcance === "todo_con_hora";
  return enAlcance && (t.conHora || prefs.feedSinHora);
}

/** El .ics de la Agenda del usuario. */
export async function feedIcsDe(store: PortalStore, user: Pick<PortalUser, "id" | "nombre" | "rol">, opts: { now?: Date; env?: Env; prefs?: AvisosPrefs; generales?: AvisosConfig } = {}): Promise<{ ics: string; eventos: number }> {
  const now = opts.now ?? new Date();
  const env = opts.env ?? process.env;
  const [generales, agenda] = await Promise.all([opts.generales ? Promise.resolve(opts.generales) : avisosGenerales(store), loadAgenda(store, user, { now, sugerencias: false })]);
  const prefs = opts.prefs ?? (await prefsDe(store, user.id, generales));
  const desde = addDays(limaStartOfDay(now), -VENTANA_ATRAS_DIAS).getTime();
  const hasta = addDays(limaStartOfDay(now), VENTANA_ADELANTE_DIAS + 1).getTime();
  const tareas = agenda.pendientes.filter((t) => t.dueAt.getTime() >= desde && t.dueAt.getTime() < hasta && entraAlCalendario(t, prefs));

  const companyIds = [...new Set(tareas.map((t) => t.companyId).filter((x): x is number => x !== null))];
  const [companies, places, appts] = companyIds.length
    ? await Promise.all([
        store.getCompaniesByIds(companyIds),
        store.listPlacesFor(companyIds).catch(() => [] as CompanyPlace[]),
        tareas.some((t) => t.appointmentId) ? store.listAppointments({ companyIds, from: new Date(desde), to: new Date(hasta) }) : Promise.resolve([] as Appointment[]),
      ])
    : [[] as Company[], [] as CompanyPlace[], [] as Appointment[]];
  const byCompany = new Map(companies.map((c) => [c.id, c]));
  const apptById = new Map(appts.map((a) => [a.id, a]));
  const portal = loadPortalConfig();
  const cfg = agendaConfig();

  const seen = new Set<string>();
  const eventos = [];
  for (const t of tareas) {
    const c = t.companyId !== null ? byCompany.get(t.companyId) : undefined;
    const appt = t.appointmentId ? apptById.get(t.appointmentId) : undefined;
    const centro = t.companyId !== null ? direccionCentro(places.filter((p) => p.companyId === t.companyId)) : null;
    const te: TareaEvento = {
      key: t.key,
      actionId: t.actionId,
      tipo: t.tipo,
      appointmentId: t.appointmentId,
      companyId: t.companyId,
      razonSocial: c?.razonSocial ?? t.razonSocial,
      ruc: c?.ruc ?? null,
      dueAt: t.dueAt,
      conHora: t.conHora,
      nota: t.nota && t.nota !== appt?.lugar ? t.nota : null,
      contacto: t.link?.contacto ?? null,
      lugar: appt?.lugar?.trim() || centro,
      conTecnico: appt?.conTecnico ?? false,
    };
    const ev = eventoDe(te, {
      cfg,
      duracionVisita: portal.appointments.durationMinutes,
      minutosAntes: generales.minutosAntes,
      minutosAntesVisita: generales.minutosAntesVisita,
      env,
      tecnico: portal.techLead.nombre,
    });
    if (seen.has(ev.uid)) continue; // un UID repetido haría que el cliente descarte el archivo o mezcle eventos
    seen.add(ev.uid);
    eventos.push(ev);
  }
  const ics = buildFeedIcs({ name: calendarName(user.nombre), description: "Tu Agenda del portal comercial de 360 Tyres (solo lectura).", stamp: now, events: eventos });
  return { ics, eventos: eventos.length };
}

export interface FeedDeps {
  store: PortalStore;
  now?: Date;
  env?: Env;
  /** Por defecto el mismo store (tabla rate_limit_hits). */
  rateLimit?: Omit<RateLimitDeps, "store"> & { store?: RateLimitDeps["store"] };
  log?: (m: string) => void;
}

const SECURITY_HEADERS = { "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" };

function notFound(): Response {
  return new Response("No encontrado", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...SECURITY_HEADERS } });
}

/** La respuesta de /api/calendario/<token>(.ics). */
export async function handleCalendarFeed(req: Request, rawToken: string, deps: FeedDeps): Promise<Response> {
  const now = deps.now ?? new Date();
  let token = "";
  try {
    token = decodeURIComponent(rawToken ?? "").replace(/\.ics$/i, "").slice(0, 200);
  } catch {
    token = "";
  }
  const limit = await checkRateLimit({ ...deps.rateLimit, store: deps.rateLimit?.store ?? deps.store, now, env: deps.env }, "calendarFeed", { ip: clientIp(req.headers), token });
  if (!limit.ok) {
    return new Response("Demasiadas solicitudes; vuelva a intentarlo más tarde.", {
      status: 429,
      headers: { "content-type": "text/plain; charset=utf-8", "retry-after": String(limit.retryAfterSec), "cache-control": "no-store", ...SECURITY_HEADERS },
    });
  }
  const userId = await feedUserIdDe(deps.store, token);
  if (userId === null) return notFound();
  const user = await deps.store.getUser(userId);
  if (!user || !user.activo) return notFound();
  try {
    const { ics, eventos } = await feedIcsDe(deps.store, user, { now, env: deps.env });
    deps.log?.(`calendario: ${eventos} eventos para el usuario ${user.id}`);
    return new Response(ics, {
      status: 200,
      headers: { "content-type": FEED_CONTENT_TYPE, "cache-control": FEED_CACHE, "content-disposition": 'inline; filename="agenda-360tyres.ics"', ...SECURITY_HEADERS },
    });
  } catch (err) {
    (deps.log ?? console.error)(`calendario: no pude armar el calendario del usuario ${user.id}: ${(err as Error).message}`);
    return new Response("Error", { status: 500, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...SECURITY_HEADERS } });
  }
}
