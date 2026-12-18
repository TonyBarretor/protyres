/**
 * Corrida M (bot) — lo que el vendedor dice para la Agenda, por texto o por voz (transcripción ya normalizada con
 * normalizeSpoken: "a las diez" -> "a las 10"). Puro: `now` se inyecta; la empresa la busca quien llama (splitCompany).
 *
 *  - parseAgendar: "llamar a Ancro mañana a las 10", "escribirle por WhatsApp a Movil Bus el viernes", "correo a Prisma en
 *    3 días", "recuérdame llamar a Civa el lunes", "recuérdame llevar muestras a Prisma el lunes" (tarea libre), "agenda una
 *    llamada con Ancro", "visitar a Prisma el viernes 10am" (la visita sigue por el comando `cita`).
 *  - parseFechaAgenda: la fecha sola (respuesta a "¿Para cuándo?"): hoy, mañana, el viernes 10am, en 3 días, la próxima
 *    semana, 15/12.
 *  - Resultado de un contacto dicho en un reporte ("llamé a Ancro, no contestó", "le escribí a Civa y respondió…"):
 *    canalDeReporte, resultadoDeReporte, sinInteresDe y los motivos de un toque (motivoPerdidaDe, motivoNoFuiDe).
 *  - parseCambioVisita: "no fui a Prisma, reprográmala para el viernes a las 10", "reprogramar visita de Prisma al lunes",
 *    "la visita de Prisma no se hizo, el cliente canceló".
 */
import { foldText } from "../store/shared";
import { addDays, limaDateKey, limaStartOfDay } from "../ui/time";
import { parseSpanishDateTime, parseVagueDay } from "./dates";

export type AgendarTipo = "llamar" | "whatsapp" | "correo" | "visita" | "libre";

export interface FechaAgenda {
  /** Con allDay, la medianoche de Lima de ese día. */
  date: Date;
  allDay: boolean;
  /** Lo que se dijo ("mañana a las 10", "en 3 días"). */
  text: string;
}

export interface AgendarParsed {
  tipo: AgendarTipo;
  /** Empresa (y lo que sobra: la nota) sin el verbo, el canal ni la fecha; en una tarea libre, lo que hay que hacer. */
  resto: string;
  fecha: FechaAgenda | null;
  /** "recuérdame …": el vendedor pidió un recordatorio (se le dice cómo llega, por la ventana de 24 h de WhatsApp). */
  recordatorio: boolean;
}

const tidy = (s: string) =>
  s
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/^[\s,;:.\-–]+|[\s,;:.\-–]+$/g, "")
    .trim();

/** "recuérdame", "agenda", "programa", "anota", "tengo que", "hay que"… al inicio (con "por favor" y "que" opcionales). */
const PREFIX_RE =
  /^(?:por\s+favor,?\s+)?(?:(recu[eé]rd[ae]me|recordarme|acu[eé]rdame|av[ií]same|recu[eé]rdeme)|ag[eé]nd(?:a|ar|ame|álo|alo)|program(?:a|ar|ame)|an[oó]t(?:a|ar|ame)|ponme|pon|tengo\s+que|hay\s+que|debo|necesito)\s+(?:(?:que|de|para)\s+)?(?:(?:tengo|hay)\s+que\s+|debo\s+)?/i;

/** El canal dicho en cualquier parte: "por WhatsApp", "al correo", "por teléfono". */
const CANAL_RE = /[,\s]*(?:por|al|v[ií]a|en)\s+(?:(whats?app|wasap|wsp|guasap)|(correo|e-?mail|mail)|(tel[eé]fono|celular))(?![\p{L}\d])/iu;

interface VerbSpec {
  tipo: Exclude<AgendarTipo, "libre"> | "escribir";
  re: RegExp;
  /** Solo con un prefijo ("agenda una visita a …"): sin él es la forma de un reporte ("visita a ZBUSS, hablé con …"). */
  needsPrefix?: boolean;
}

const LEAD = String.raw`(?:\s+(?:a|al|con|para|donde|en)(?![\p{L}\d]))?`;
const VERBS: VerbSpec[] = [
  { tipo: "correo", re: new RegExp(String.raw`^(?:(?:mandar|enviar|escribir)(?:le|les)?\s+(?:un\s+|el\s+)?(?:correo|e-?mail|mail)|(?:un\s+)?(?:correo|e-?mail|mail))${LEAD}`, "iu") },
  {
    tipo: "whatsapp",
    re: new RegExp(String.raw`^(?:(?:mandar|enviar|escribir)(?:le|les)?\s+(?:un\s+)?(?:whats?app|wasap|wsp|guasap|mensaje)|whats?appe(?:ar|arle)|(?:un\s+)?(?:whats?app|wasap|wsp|guasap))${LEAD}`, "iu"),
  },
  { tipo: "escribir", re: new RegExp(String.raw`^(?:escribir(?:le|les)?|escr[ií]bele|escribe(?:le)?)${LEAD}`, "iu") },
  { tipo: "llamar", re: new RegExp(String.raw`^(?:llamar(?:le|les|la|lo)?|ll[aá]mal[eo])${LEAD}`, "iu") },
  { tipo: "llamar", re: new RegExp(String.raw`^(?:una\s+)?llamada(?:\s+telef[oó]nica)?${LEAD}`, "iu"), needsPrefix: true },
  { tipo: "visita", re: new RegExp(String.raw`^(?:visitar(?:le|les|la|lo|los)?|ir\s+a\s+visitar(?:le|la|lo)?)${LEAD}`, "iu") },
  { tipo: "visita", re: new RegExp(String.raw`^(?:una\s+)?(?:visita|cita)${LEAD}`, "iu"), needsPrefix: true },
];

/** "en 3 días", "dentro de 2 días", "en una semana", "en 2 semanas" (sin hora). */
const IN_DAYS_RE = /(?:^|[\s,])(?:para\s+)?(?:en|dentro\s+de)\s+(\d{1,2}|un|una|dos|tres|cuatro|cinco)\s+(d[ií]as?|semanas?)(?![\p{L}\d])/iu;
const WORD_NUM: Record<string, number> = { un: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5 };
/** "la próxima semana", "la semana que viene", "fin de mes" (parseVagueDay), para quitarlo del texto. */
const VAGUE_RE = /(?:^|[\s,])(?:para\s+)?(?:(?:la\s+)?(?:pr[oó]xima|siguiente|otra)\s+semana|(?:la\s+)?semana\s+que\s+viene|(?:a\s+)?(?:fin|fines|finales)\s+de(?:l)?\s+mes)(?![\p{L}\d])/iu;

/** Corrida U: "en 10 minutos", "dentro de 5 minutos", "en media hora", "en una hora", "en 2 horas" (hoy, con hora). */
const IN_MINUTES_RE = /(?:^|[\s,])(?:para\s+)?(?:en|dentro\s+de)\s+(?:(media)\s+hora|(\d{1,3}|un|una|dos|tres|cinco|diez|quince|veinte|treinta|cuarenta)\s+(minutos?|min|horas?))(?![\p{L}\d])/iu;
const WORD_MIN: Record<string, number> = { un: 1, una: 1, dos: 2, tres: 3, cinco: 5, diez: 10, quince: 15, veinte: 20, treinta: 30, cuarenta: 40 };

/** Busca la fecha en `text`: "en N días", día/hora ("mañana a las 10", "el viernes", "15/12 9am") o un día aproximado. */
export function findFecha(text: string, now: Date): { fecha: FechaAgenda; rest: string } | null {
  const inMin = IN_MINUTES_RE.exec(text);
  if (inMin) {
    const raw = (inMin[2] ?? "").toLowerCase();
    const n = inMin[1] ? 30 : /^\d+$/.test(raw) ? parseInt(raw, 10) : (WORD_MIN[raw] ?? 1);
    const minutes = inMin[1] ? 30 : /^h/i.test(inMin[3]) ? n * 60 : n;
    // al minuto (la Agenda guarda HH:mm): "en 10 minutos" a las 9:00:42 son las 9:10
    const date = new Date(Math.floor(now.getTime() / 60_000) * 60_000 + minutes * 60_000);
    const rest = tidy(`${text.slice(0, inMin.index)} ${text.slice(inMin.index + inMin[0].length)}`);
    return { fecha: { date, allDay: false, text: inMin[0].trim() }, rest };
  }
  const inDays = IN_DAYS_RE.exec(text);
  if (inDays) {
    const raw = inDays[1].toLowerCase();
    const n = /^\d+$/.test(raw) ? parseInt(raw, 10) : (WORD_NUM[raw] ?? 1);
    const days = /^sem/i.test(inDays[2]) ? n * 7 : n;
    const date = addDays(limaStartOfDay(now), days);
    const rest = tidy(`${text.slice(0, inDays.index)} ${text.slice(inDays.index + inDays[0].length)}`);
    // "en 3 días a las 10": la hora que quede también cuenta
    const hour = parseSpanishDateTime(rest, now);
    if (hour?.timeOnly) {
      const lima = new Date(hour.date.getTime() - 5 * 3600_000);
      const at = new Date(date.getTime() + (lima.getUTCHours() * 60 + lima.getUTCMinutes()) * 60_000);
      return { fecha: { date: at, allDay: false, text: `${inDays[0].trim()} ${hour.text}` }, rest: hour.rest };
    }
    return { fecha: { date, allDay: true, text: inDays[0].trim() }, rest };
  }
  const dm = parseSpanishDateTime(text, now);
  if (dm) return { fecha: { date: dm.allDay ? limaStartOfDay(dm.date) : dm.date, allDay: !!dm.allDay, text: dm.text }, rest: tidy(dm.rest) };
  const vague = parseVagueDay(text, now);
  if (vague) {
    const m = VAGUE_RE.exec(text);
    const rest = m ? tidy(`${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`) : text;
    return { fecha: { date: vague, allDay: true, text: m ? m[0].trim() : "la próxima semana" }, rest };
  }
  return null;
}

/** Relleno que puede quedar junto a la fecha ("para el", "y", "mejor"): una respuesta que solo es la fecha. */
const FECHA_FILLER = /^(?:(?:mejor|para|el|la|los|las|de|del|en|a|al|y|ok|s[ií]|pues|entonces|ag[eé]ndalo|ponlo|p[oó]nlo|que\s+sea|sea)[\s,.!]*)*$/i;

/** Respuesta a "¿Para cuándo?": solo una fecha (con relleno corto). null si el texto es otra cosa. */
export function parseFechaAgenda(text: string, now: Date): FechaAgenda | null {
  const t = text.trim().replace(/[.!¡¿?]+$/g, "");
  const f = findFecha(t, now);
  if (!f) return null;
  return FECHA_FILLER.test(f.rest) ? f.fecha : null;
}

/** La fecha ya pasó (un día anterior a hoy; con hora, la hora ya pasó). */
export function fechaPasada(f: Pick<FechaAgenda, "date" | "allDay">, now: Date): boolean {
  return f.allDay ? limaDateKey(f.date) < limaDateKey(now) : f.date.getTime() <= now.getTime();
}

/** "llamar a Ancro mañana a las 10" -> { tipo: llamar, resto: "Ancro", fecha }. null si no tiene esa forma. */
export function parseAgendar(text: string, now: Date): AgendarParsed | null {
  let t = text.trim().replace(/[.!¡¿?]+$/g, "").replace(/^[¿¡\s]+/, "");
  const pre = PREFIX_RE.exec(t);
  const recordatorio = !!pre?.[1];
  if (pre) t = t.slice(pre[0].length);
  let tipo: AgendarTipo | null = null;
  for (const v of VERBS) {
    if (v.needsPrefix && !pre) continue;
    const m = v.re.exec(t);
    if (!m) continue;
    tipo = v.tipo === "escribir" ? "whatsapp" : v.tipo;
    t = t.slice(m[0].length);
    // "escribirle a X por correo": el canal dicho manda sobre el verbo genérico
    const canal = CANAL_RE.exec(t);
    if (canal) {
      if (v.tipo === "escribir") tipo = canal[2] ? "correo" : canal[3] ? "llamar" : "whatsapp";
      if (canal[1] || canal[2] || canal[3]) t = `${t.slice(0, canal.index)} ${t.slice(canal.index + canal[0].length)}`;
    }
    break;
  }
  if (!tipo) {
    // "recuérdame llevar muestras a Prisma el lunes": una tarea libre (lo que se dijo es la tarea)
    if (!recordatorio || !t.trim()) return null;
    tipo = "libre";
  }
  t = t.replace(/^\s*(?:a|al|con|para|donde)\s+(?=\S)/i, "");
  const f = findFecha(t, now);
  const resto = tidy(f ? f.rest : t)
    .replace(/^(?:a|al|con|para|donde)\s+/i, "")
    .replace(/\s+(?:el|la|para|a|al|de)$/i, "")
    .trim();
  if (tipo !== "libre" && !resto && !f) return null;
  return { tipo, resto, fecha: f?.fecha ?? null, recordatorio };
}

/** Lo que sobra tras la empresa: la nota ("para ofrecerle la Flama 66" -> "ofrecerle la Flama 66"). */
export function notaDe(rest: string): string | null {
  const n = tidy(rest).replace(/^(?:para|por|y|que|sobre|de)\s+/i, "").trim();
  return n.length >= 3 ? n.slice(0, 200) : null;
}

// ── resultado de un contacto dicho en un reporte ──

export type CanalContacto = "llamar" | "whatsapp" | "correo" | "visita";

/** El canal del contacto que cuenta un reporte (null = una nota sin canal). El tipo del borrador manda para llamada y visita. */
export function canalDeReporte(text: string, tipoBorrador: "visita" | "llamada" | "nota" | string | null): CanalContacto | null {
  const t = foldText(text);
  if (tipoBorrador === "visita") return "visita";
  if (/\b(?:whats?app|wasap|wsp|guasap)\b/.test(t)) return "whatsapp";
  if (/\b(?:correo|e-?mail|mail)\b/.test(t)) return "correo";
  if (tipoBorrador === "llamada" || /\b(?:llame|llamamos|llamada|telefonee|por\s+telefono)\b/.test(t)) return "llamar";
  if (/\b(?:le\s+escribi|les\s+escribi|escribi|le\s+mande\s+(?:un\s+)?mensaje|le\s+envie\s+(?:un\s+)?mensaje)\b/.test(t)) return "whatsapp";
  return null;
}

/** Resultado de un toque (ids de config proximaAccion.resultados) según lo que se contó. */
export function resultadoDeReporte(text: string, canal: CanalContacto): string {
  const t = foldText(text);
  if (canal === "visita") return "realizada";
  const sinRespuesta = /\bno\s+(?:me\s+|nos\s+)?(?:contesto|contesta|contestaba|respondio|responde|respondia|cogio|atendio|levanto|lee)\b|\bsin\s+respuesta\b|\bbuzon\b|\bapagado\b|\bfuera\s+de\s+servicio\b|\bdejo\s+en\s+visto\b|\b(?:todavia|aun)\s+no\s+(?:responde|contesta|me\s+responde)\b|\bni\s+(?:contesto|respondio)\b/.test(t);
  if (canal === "llamar") {
    if (/\bnumero\s+(?:equivocado|errado|incorrecto|no\s+existe)\b|\bno\s+es\s+(?:el|su)\s+numero\b|\bequivocado\b/.test(t)) return "numero_equivocado";
    if (/\b(?:que\s+)?(?:lo\s+|la\s+|le\s+)?(?:vuelva\s+a\s+)?llam(?:e|ara|ar|emos)\s+(?:despues|mas\s+tarde|luego|otro\s+dia|en\s+la\s+tarde|manana|en\s+un\s+rato)\b|\bpidio\s+que\s+(?:lo\s+|la\s+|le\s+)?(?:vuelva\s+a\s+)?llam|\bestaba\s+ocupad[oa]\b|\b(?:esta|estaba)\s+en\s+(?:reunion|una\s+reunion)\b/.test(t)) return "llamar_despues";
    return sinRespuesta ? "no_contesto" : "contesto";
  }
  if (sinRespuesta) return "sin_respuesta";
  if (/\b(?:respondio|contesto|me\s+dijo|nos\s+dijo|dice\s+que|me\s+escribio|confirmo|pidio|me\s+respondio|respondieron)\b/.test(t)) return "respondio";
  return "enviado";
}

/** "no le interesa", "sin interés", "no están interesados". */
export function sinInteresDe(text: string): boolean {
  return /\bno\s+(?:le|les|nos)\s+interesa|\bsin\s+interes\b|\bno\s+(?:esta|estan)\s+interesad|\bno\s+quiere(?:n)?\s+(?:nada|cotizacion|comprar)\b/.test(foldText(text));
}

interface Opcion {
  id: string;
  etiqueta: string;
}

const MOTIVO_PERDIDA_RE: [string, RegExp][] = [
  ["ya_tiene_proveedor", /\bya\s+tiene(?:n)?\s+(?:un\s+|su\s+)?proveedor|\botro\s+proveedor\b|\btrabaja(?:n)?\s+con\s+otr[oa]\b|\bproveedor\b/],
  ["no_usa_medida", /\bno\s+usa(?:n)?\s+(?:esa\s+|esas\s+)?medida|\bmedida\b/],
  ["precio", /\bprecio|\bcar[oa]s?\b|\bmas\s+barat/],
  ["credito", /\bcredito\b/],
  ["marca", /\bmarca\b/],
  ["otro", /^(?:otro|otra|otra\s+cosa|otro\s+motivo)$/],
];

const MOTIVO_NOFUI_RE: [string, RegExp][] = [
  ["cliente_cancelo", /\bcancel(?:o|aron|ado|ada|o\s+la\s+cita)\b|\b(?:la\s+)?suspendi|\bse\s+cancelo\b|\bcliente\s+cancelo\b/],
  ["no_me_recibieron", /\bno\s+me\s+(?:recibieron|recibio|atendieron|atendio)\b|\bno\s+(?:estaba|estaban|habia\s+nadie)\b|\bno\s+recibieron\b/],
  ["no_llegue", /\bno\s+(?:llegue|pude\s+llegar|alcance|pude\s+ir|me\s+dio\s+el\s+tiempo)\b|\btrafico\b|\bse\s+me\s+hizo\s+tarde\b/],
  ["otro", /^(?:otro|otra|otra\s+cosa|otro\s+motivo)$/],
];

/** Motivo de una lista de un toque: número de la opción, id, etiqueta o las palabras de `extra`. null si no se nombra. */
function motivoDe(text: string, opciones: Opcion[], extra: [string, RegExp][]): string | null {
  const t = foldText(text).replace(/[^a-z0-9ñ\s]+/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return null;
  const n = /^(?:(?:la|el|opcion|nro|numero)\s+)?(\d{1,2})$/.exec(t);
  if (n) {
    const i = parseInt(n[1], 10) - 1;
    return opciones[i]?.id ?? null;
  }
  for (const o of opciones) if (t === foldText(o.id).replace(/_/g, " ") || t === foldText(o.etiqueta)) return o.id;
  for (const [id, re] of extra) if (re.test(t) && opciones.some((o) => o.id === id)) return id;
  return null;
}

export function motivoPerdidaDe(text: string, opciones: Opcion[]): string | null {
  return motivoDe(text, opciones, MOTIVO_PERDIDA_RE);
}

export function motivoNoFuiDe(text: string, opciones: Opcion[]): string | null {
  return motivoDe(text, opciones, MOTIVO_NOFUI_RE);
}

// ── visita que no se hizo / reprogramar ──

export interface CambioVisita {
  modo: "nofui" | "reprogramar";
  /** Empresa (y lo que sobra), sin la fecha ni el motivo. */
  resto: string;
  fecha: FechaAgenda | null;
  /** Lo que se dijo del motivo (se resuelve con motivoNoFuiDe). */
  motivoTexto: string | null;
}

const NOFUI_HEAD_RE = /^(?:no\s+(?:fui|pude\s+ir|llegu[eé]|alcanc[eé]\s+a\s+ir|hice\s+la\s+visita|visit[eé])|no\s+me\s+recibieron)(?:\s+(?:a\s+la\s+visita|a\s+la\s+cita))?(?:\s+(?:a|al|en|donde|con|de))?\s+/i;
const VISITA_NO_SE_HIZO_RE = /^(?:la\s+)?(?:visita|cita)\s+(?:a|al|de|del|con|en)\s+(.+?)\s+no\s+se\s+(?:hizo|realiz[oó]|dio|pudo\s+hacer)(?:[\s,.;:]+(.*))?$/i;
const REPROGRAMAR_HEAD_RE =
  /^(?:reprogram(?:ar|a|ame|ala|amela)|mover|mueve|mu[eé]vela|cambiar|cambia|c[aá]mbiala|pasar|pasa|p[aá]sala)\s+(?:la\s+)?(?:visita|cita)\s+(?:a|al|de|del|con|en)\s+/i;
/** "reprográmala para el viernes", "y pásala al lunes" dentro de una frase de "no fui". */
const REPROGRAMA_TAIL_RE = /[,;.]?\s*(?:y\s+)?(?:reprog\p{L}*|p[aá]sala|mu[eé]vela|c[aá]mbiala|ponla|p[oó]nla|ag[eé]ndala|la\s+reprogramo|la\s+paso)(?:\s+(?:para|al|a|el))?(?![\p{L}\d])/iu;

/** Separa la empresa del motivo: "Prisma, el cliente canceló" -> ["Prisma", "el cliente canceló"]. */
function splitMotivo(s: string): { resto: string; motivoTexto: string | null } {
  const m = /^(.+?)(?:[,;:.]\s*|\s+(?:porque|pues|ya\s+que|que)\s+)(.+)$/i.exec(s.trim());
  if (m) return { resto: tidy(m[1]), motivoTexto: tidy(m[2]) || null };
  // "no me recibieron en Prisma" sin coma: el motivo está en el verbo (lo pone quien llama)
  return { resto: tidy(s), motivoTexto: null };
}

/** "no fui a Prisma, reprográmala para el viernes a las 10" -> nofui; "reprogramar visita de Prisma al lunes" -> reprogramar. */
export function parseCambioVisita(text: string, now: Date): CambioVisita | null {
  const raw = text.trim().replace(/[.!¡¿?]+$/g, "").replace(/^[¿¡\s]+/, "");
  const re = REPROGRAMAR_HEAD_RE.exec(raw);
  if (re) {
    const t = raw.slice(re[0].length);
    const f = findFecha(t, now);
    const resto = tidy((f ? f.rest : t).replace(/\s+(?:para|al|a|el)$/i, ""));
    return resto ? { modo: "reprogramar", resto, fecha: f?.fecha ?? null, motivoTexto: null } : null;
  }
  const nh = VISITA_NO_SE_HIZO_RE.exec(raw);
  if (nh) {
    const tail = nh[2] ?? "";
    const f = findFecha(tail, now);
    const motivo = tidy((f ? f.rest : tail).replace(REPROGRAMA_TAIL_RE, " "));
    return { modo: "nofui", resto: tidy(nh[1]), fecha: f?.fecha ?? null, motivoTexto: motivo || null };
  }
  const h = NOFUI_HEAD_RE.exec(raw);
  if (!h) return null;
  const head = h[0];
  let t = raw.slice(head.length);
  const f = findFecha(t, now);
  if (f) t = f.rest;
  t = t.replace(REPROGRAMA_TAIL_RE, " ");
  const { resto, motivoTexto } = splitMotivo(t);
  if (!resto) return null;
  // el verbo dice el motivo: "no me recibieron en Prisma", "no llegué a Prisma"
  const fromHead = /recibieron/i.test(head) ? "no me recibieron" : /llegu|alcanc/i.test(head) ? "no llegué" : null;
  return { modo: "nofui", resto: resto.replace(/\s+(?:para|al|a|el|y)$/i, "").trim(), fecha: f?.fecha ?? null, motivoTexto: motivoTexto ?? fromHead };
}
