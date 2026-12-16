/**
 * Corrida S, parte 3 — el calendario completo (RFC 5545) de la suscripción /api/calendario/<token>.ics: varios eventos,
 * METHOD:PUBLISH, nombre del calendario (X-WR-CALNAME) y cada cuánto pedirlo de nuevo (REFRESH-INTERVAL, RFC 7986, y
 * X-PUBLISHED-TTL, que lee Outlook). Mismas reglas que el .ics de una cita (bot/ics.ts, de donde se reutilizan el escape,
 * el plegado a 75 octetos y las horas): CRLF, VTIMEZONE America/Lima (UTC−5 fijo, sin horario de verano) y cada hora
 * como DTSTART;TZID=America/Lima, para que un teléfono configurado en otra zona muestre la hora correcta.
 * Eventos de día completo (tareas sin hora): DTSTART;VALUE=DATE y DTEND el día siguiente (exclusivo), sin aviso.
 */
import { escapeText, foldLine, icsLima, icsUtc } from "../../bot/ics";
import { LIMA_TZ, limaDateKey } from "../../ui/time";

export interface FeedEvent {
  /** Estable por tarea (el mismo que la invitación por correo): reprogramar mueve el evento en vez de duplicarlo. */
  uid: string;
  start: Date;
  /** Eventos con hora. */
  durationMinutes: number;
  /** Día completo (tarea sin hora): solo cuenta el día de Lima de `start`. */
  allDay?: boolean;
  summary: string;
  location?: string | null;
  description?: string | null;
  url?: string | null;
  /** Minutos antes; 0 o null = sin aviso. Los de día completo nunca llevan aviso. */
  alarmMinutes?: number | null;
}

export interface FeedCalendar {
  /** X-WR-CALNAME: "Agenda 360 Tyres · Frank". */
  name: string;
  description?: string;
  /** DTSTAMP de todos los eventos (la hora en que se armó el archivo). */
  stamp: Date;
  events: FeedEvent[];
  /** Cada cuánto pedirlo de nuevo (ISO 8601, por defecto PT1H). */
  refresh?: string;
}

/** 20261216 (día de Lima) para DTSTART;VALUE=DATE. */
export function icsDate(d: Date): string {
  return limaDateKey(d).replace(/-/g, "");
}

function nextDay(d: Date): string {
  const [y, m, day] = limaDateKey(d).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, day + 1)).toISOString().slice(0, 10).replace(/-/g, "");
}

/** Una URL va tal cual (tipo URI, sin escape de TEXT): fuera controles y espacios, que podrían abrir otra línea. */
const uriSafe = (s: string): string => s.replace(/[\u0000-\u0020\u007F\u2028\u2029]+/g, "");

export function vtimezoneLines(): string[] {
  return ["BEGIN:VTIMEZONE", `TZID:${LIMA_TZ}`, "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:-0500", "TZOFFSETTO:-0500", "TZNAME:-05", "END:STANDARD", "END:VTIMEZONE"];
}

function eventLines(ev: FeedEvent, stamp: Date): string[] {
  const lines = ["BEGIN:VEVENT", `UID:${uriSafe(ev.uid)}`, `DTSTAMP:${icsUtc(stamp)}`];
  if (ev.allDay) lines.push(`DTSTART;VALUE=DATE:${icsDate(ev.start)}`, `DTEND;VALUE=DATE:${nextDay(ev.start)}`);
  else {
    const end = new Date(ev.start.getTime() + Math.max(1, ev.durationMinutes) * 60_000);
    lines.push(`DTSTART;TZID=${LIMA_TZ}:${icsLima(ev.start)}`, `DTEND;TZID=${LIMA_TZ}:${icsLima(end)}`);
  }
  lines.push(`SUMMARY:${escapeText(ev.summary)}`);
  if (ev.location) lines.push(`LOCATION:${escapeText(ev.location)}`);
  if (ev.description) lines.push(`DESCRIPTION:${escapeText(ev.description)}`);
  if (ev.url) lines.push(`URL:${uriSafe(ev.url)}`);
  lines.push("STATUS:CONFIRMED", `TRANSP:${ev.allDay ? "TRANSPARENT" : "OPAQUE"}`);
  if (!ev.allDay && ev.alarmMinutes && ev.alarmMinutes > 0) {
    lines.push("BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${escapeText(ev.summary)}`, `TRIGGER:-PT${Math.round(ev.alarmMinutes)}M`, "END:VALARM");
  }
  lines.push("END:VEVENT");
  return lines;
}

/** El archivo completo, con CRLF y líneas plegadas a 75 octetos. */
export function buildFeedIcs(cal: FeedCalendar): string {
  const refresh = /^P(T?\d+[HMDW])+$/.test(cal.refresh ?? "") ? cal.refresh! : "PT1H";
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//360 Tyres//Portal comercial//ES",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(cal.name)}`,
    `NAME:${escapeText(cal.name)}`,
    ...(cal.description ? [`X-WR-CALDESC:${escapeText(cal.description)}`] : []),
    `X-WR-TIMEZONE:${LIMA_TZ}`,
    `REFRESH-INTERVAL;VALUE=DURATION:${refresh}`,
    `X-PUBLISHED-TTL:${refresh}`,
    ...vtimezoneLines(),
    ...cal.events.flatMap((e) => eventLines(e, cal.stamp)),
    "END:VCALENDAR",
  ];
  return `${lines.map(foldLine).join("\r\n")}\r\n`;
}
