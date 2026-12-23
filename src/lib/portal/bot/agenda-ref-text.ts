/**
 * Corrida T (2d-bis) — la forma de una referencia a la Agenda (puro, sin store; lo usa el router y bot/agenda-ref.ts):
 * _la visita de mañana_, _la llamada que no contestó_, _lo de ZBUSS_, _reprograma la de las 10 para el viernes_.
 */
import { fold } from "../../tyre/brands";

/** Verbos de un reporte (algo que ya pasó): "la visita de hoy fue buena, hablé con…" es un reporte, no una referencia. */
const REPORT_VERB_RE = /\b(?:visite|llame|hable|fui|fuimos|estuve|me\s+dijo|nos\s+dijo|me\s+reuni|quedamos|quede|converse|me\s+atendio|escribi|mande|envie)\b/;

export type RefTipo = "visita" | "llamar" | "whatsapp" | "correo" | "tarea";

export interface AgendaRef {
  tipo: RefTipo | null;
  /** Lo dicho del día y/o la hora ("de mañana", "de las 10", "del viernes"). */
  cuando: string | null;
  /** "que no contestó", "sin respuesta": un contacto ya registrado sin respuesta. */
  sinRespuesta: boolean;
  /** Lo que nombra la empresa ("ZBUSS"), sin el resto. */
  empresa: string | null;
  reprogramar: boolean;
  /** "para el viernes": la fecha nueva (texto, la interpreta el comando que reprograma). */
  nuevaFecha: string | null;
}

const TIPO_WORD: Record<string, RefTipo> = { visita: "visita", cita: "visita", llamada: "llamar", whatsapp: "whatsapp", wasap: "whatsapp", mensaje: "whatsapp", correo: "correo", mail: "correo", tarea: "tarea" };
const REPROG_RE = /^(?:reprograma(?:me|la|lo|le)?|reprogramar|mueve(?:me|la|lo)?|mover|pasa(?:me|la|lo)?|cambia(?:me|la|lo)?)\s+/;
const SIN_RESP_RE = /\s*(?:que\s+no\s+(?:me\s+)?(?:contesto|contestaron|respondio|respondieron|cogio)|sin\s+respuesta|que\s+no\s+salio)\b/;

/** La frase es una referencia a la Agenda (texto plegado y corto, sin verbos de reporte). null = no lo es. */
export function parseAgendaRef(raw: string): AgendaRef | null {
  const original = (raw ?? "").trim().replace(/^[¿¡\s]+|[\s.!?¿¡]+$/g, "");
  if (!original || /[\r\n@]/.test(original)) return null;
  let t = fold(original);
  const words = t.split(" ").filter(Boolean);
  if (words.length > 12 || REPORT_VERB_RE.test(t) || /\d{3}\/\d{2}|r\s?\d{2}/.test(t)) return null;
  t = t.replace(/^y\s+/, "");
  const lo = /^(?:que\s+hay\s+(?:de|con)\s+|lo\s+de\s+|que\s+tengo\s+con\s+)(\S.*)$/.exec(t);
  if (lo) return { tipo: null, cuando: null, sinRespuesta: false, empresa: lo[1].trim(), reprogramar: false, nuevaFecha: null };
  const rp = REPROG_RE.exec(t);
  const reprogramar = !!rp;
  if (rp) t = t.slice(rp[0].length);
  const m = /^(?:la|el)\s+(?:(visita|cita|llamada|whatsapp|wasap|mensaje|correo|mail|tarea)(?![\p{L}\d])\s*|(?=de\s+(?:las?|la)\s+\d|del?\s+(?:hoy|manana|ayer|lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b))(.*)$/u.exec(t);
  if (!m) return null;
  let tail = m[2] ?? "";
  let nuevaFecha: string | null = null;
  if (reprogramar) {
    // "reprograma la de las 10 para el viernes", "… al lunes": lo que sigue es la fecha nueva
    const nf = /\s+(?:para|al)\s+(\S.*)$/.exec(tail);
    if (nf) {
      nuevaFecha = nf[1].trim();
      tail = tail.slice(0, nf.index);
    }
  }
  const sinRespuesta = SIN_RESP_RE.test(tail);
  tail = tail.replace(SIN_RESP_RE, " ").trim();
  // "de mañana", "del viernes", "de las 10", "de hoy a las 3"
  const cuandoRe = /(?:^|\s)(?:de|del|para)\s+((?:hoy|manana|ayer|pasado\s+manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo|\d{1,2}\/\d{1,2})(?:\s+(?:a\s+)?las?\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?|las?\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)(?=\s|$)/;
  const c = cuandoRe.exec(tail);
  const cuando = c ? c[1].trim() : null;
  if (c) tail = `${tail.slice(0, c.index)} ${tail.slice(c.index + c[0].length)}`.trim();
  const emp = /^(?:a|al|de|del|con|para|en|donde)\s+(\S.*)$/.exec(tail);
  const empresa = emp ? emp[1].trim() : tail && !/^(?:que|de|y)\b/.test(tail) ? tail : null;
  const tipo = m[1] ? TIPO_WORD[m[1]] : null;
  if (!tipo && !cuando) return null;
  return { tipo, cuando, sinRespuesta, empresa: empresa || null, reprogramar, nuevaFecha };
}

