/**
 * Corrida S, parte 3 — lo común de un evento de la Agenda, para la suscripción (feed.ts) y para la invitación por correo
 * de llamadas y tareas con hora (invitaciones.ts): identificador estable, título, lugar, descripción y aviso.
 *
 * UID (el mismo en las dos vías, para que cambiar de una a otra no rompa nada y reprogramar mueva el evento):
 *   - visita con cita: `cita-<cita>-<RUC>@portal.360tyres`, el que ya usa la invitación de la cita (bot/commands/cita.ts).
 *     Reprogramar una visita crea otra cita (la vieja queda en el historial): la vieja sale del calendario y entra la nueva.
 *   - tarea con fila: `na-<id>@portal.360tyres` (posponer mueve la misma fila, así que el evento se mueve).
 *   - tarea derivada sin fila (cotización pendiente, pedido por registrar…): `agenda-<clave>@portal.360tyres`.
 * Sin costos, márgenes ni montos: solo empresa, persona, teléfono, la nota de la tarea y el enlace a la ficha.
 */
import { portalBaseUrl } from "../../auth/tokens";
import { tipoLabel, type ProximaAccionConfig } from "../../agenda/config";
import { phonesIn } from "../../agenda/links";
import type { CompanyPlace, Contact } from "../../store/types";
import type { FeedEvent } from "./ics-feed";

type Env = Record<string, string | undefined>;

export const UID_DOMAIN = "portal.360tyres";

export interface TareaEvento {
  key: string;
  actionId: number | null;
  tipo: string;
  appointmentId: number | null;
  companyId: number | null;
  razonSocial: string | null;
  ruc: string | null;
  dueAt: Date;
  conHora: boolean;
  nota: string | null;
  contacto: Contact | null;
  /** Lugar de la cita, o la dirección del centro de compra principal. */
  lugar: string | null;
  conTecnico?: boolean;
}

/** Lo mismo que la UID de la invitación de la cita (cita.ts citaEvent). */
export function citaUid(appointmentId: number, ruc: string): string {
  return `cita-${appointmentId}-${ruc}@${UID_DOMAIN}`;
}

export function tareaUid(t: Pick<TareaEvento, "key" | "actionId" | "tipo" | "appointmentId" | "ruc">): string {
  if (t.tipo === "visita" && t.appointmentId && t.ruc) return citaUid(t.appointmentId, t.ruc);
  if (t.actionId) return `na-${t.actionId}@${UID_DOMAIN}`;
  return `agenda-${t.key.replace(/[^A-Za-z0-9]+/g, "-")}@${UID_DOMAIN}`;
}

const LEGAL_SUFFIX = /[\s,]+(?:s\.?\s?a\.?\s?c\.?(?:\s?s\.?)?|s\.?\s?a\.?\s?a\.?|s\.?\s?a\.?|e\.?\s?i\.?\s?r\.?\s?l\.?|s\.?\s?r\.?\s?l\.?|ltda\.?)\s*$/i;
/** "PRISMA S.A.C." → "PRISMA" (como shortName del bot). */
export const nombreCorto = (s: string): string => s.trim().replace(LEGAL_SUFFIX, "").trim() || s.trim();

const corto = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** "Visita · PRISMA", "Llamar · ZBUSS"; una tarea libre u "otro" con nota usa la nota ("Mandar catálogo · ZBUSS"). */
export function tituloDe(cfg: ProximaAccionConfig, t: Pick<TareaEvento, "tipo" | "nota" | "razonSocial">): string {
  const libre = (t.tipo === "otro" || t.tipo === "libre") && t.nota?.trim();
  const label = libre ? corto(t.nota!.trim().replace(/\s+/g, " "), 40) : tipoLabel(cfg, t.tipo);
  return t.razonSocial ? `${label} · ${nombreCorto(t.razonSocial)}` : label;
}

/** La dirección del centro de compra principal en una línea (null si no tiene uno con dirección). */
export function direccionCentro(places: Pick<CompanyPlace, "centroPrincipal" | "direccion" | "distrito">[]): string | null {
  const c = places.find((p) => p.centroPrincipal);
  if (!c) return null;
  const d = [c.direccion, c.distrito].map((x) => x?.trim()).filter(Boolean).join(", ");
  return d || null;
}

export function fichaUrl(companyId: number, env: Env = process.env): string {
  return `${portalBaseUrl(env)}/portal/empresas/${companyId}`;
}

function telefonoDe(c: Contact | null): string | null {
  if (!c?.telefono) return null;
  const p = phonesIn(c.telefono)[0];
  return p ? p.display : c.telefono.trim().slice(0, 40) || null;
}

export function descripcionDe(t: TareaEvento, opts: { env?: Env; tecnico?: string | null } = {}): string {
  const persona = t.contacto ? [t.contacto.nombre, t.contacto.cargo].filter(Boolean).join(", ") : null;
  const tel = telefonoDe(t.contacto);
  return [
    t.razonSocial ? `${t.razonSocial}${t.ruc ? ` (RUC ${t.ruc})` : ""}` : null,
    persona ? `Persona: ${persona}` : null,
    tel ? `Teléfono: ${tel}` : null,
    t.nota?.trim() ? `Motivo: ${t.nota.trim()}` : null,
    t.conTecnico && opts.tecnico ? `Con el Ing. ${opts.tecnico} (Dpto. Técnico)` : null,
    t.companyId ? `Ficha: ${fichaUrl(t.companyId, opts.env)}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

export interface EventoOpts {
  cfg: ProximaAccionConfig;
  /** Duración de una visita (config appointments.durationMinutes). */
  duracionVisita: number;
  /** Duración de una llamada o tarea con hora. */
  duracionTarea?: number;
  minutosAntes: number;
  minutosAntesVisita: number;
  env?: Env;
  tecnico?: string | null;
}

export function eventoDe(t: TareaEvento, o: EventoOpts): FeedEvent {
  const visita = t.tipo === "visita";
  return {
    uid: tareaUid(t),
    start: t.dueAt,
    allDay: !t.conHora,
    durationMinutes: visita ? o.duracionVisita : (o.duracionTarea ?? 15),
    summary: tituloDe(o.cfg, t),
    location: t.lugar,
    description: descripcionDe(t, { env: o.env, tecnico: o.tecnico }),
    url: t.companyId ? fichaUrl(t.companyId, o.env) : null,
    alarmMinutes: t.conHora ? (visita ? o.minutosAntesVisita : o.minutosAntes) : null,
  };
}
