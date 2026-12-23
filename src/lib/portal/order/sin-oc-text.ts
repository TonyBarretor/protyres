/**
 * Corrida T (parte A) — pedido aprobado por correo: lo puro (frases, respuestas y textos), sin store ni Agenda, para que el
 * router lo use sin arrastrar dependencias. El resto en order/sin-oc.ts.
 */
import { foldText } from "../store/shared";
import { addDays, limaDateKey, limaStartOfDay } from "../ui/time";

/** Botón (máx. 20 caracteres): el id es la respuesta escrita equivalente. */
export const SIN_OC_ID = "aún no hay oc";
export const SIN_OC_BUTTON = { id: SIN_OC_ID, title: "Aún no hay OC" };
export const SKIP_APPROVAL_ID = "saltar";

const OC_WORD = String.raw`(?:oc|o\/c|orden\s+de\s+compra)`;

/** "Aún no hay OC", "no hay OC", "sin OC", "aprobó por correo", "la OC llega después" (respuesta en el pedido). */
export function isSinOcAnswer(text: string): boolean {
  const t = foldText(text).replace(/[.!¡¿?]+/g, "").trim();
  if (!t) return false;
  return new RegExp(
    String.raw`^(?:(?:aun|todavia)\s+)?no\s+(?:hay|tengo|tenemos|tiene|llega|llego)\s+(?:la\s+)?${OC_WORD}\b|^sin\s+(?:la\s+)?${OC_WORD}\b|^(?:el\s+cliente\s+|ya\s+)?(?:lo\s+)?aprob(?:o|ado)\s+por\s+correo|^(?:la\s+)?${OC_WORD}\s+llega\s+despues`,
  ).test(t);
}

/** Verbos de reporte: "visité ZBUSS, aprobó por correo…" es un reporte, no este comando. */
const REPORT_VERB = /\b(?:visite|visitamos|llame|llamamos|hable|hablamos|fui|fuimos|estuve|converse|me\s+reuni|me\s+dijo|nos\s+dijo|quedamos|quede)\b/;

export interface OcNatural {
  empresa: string;
  numero: string | null;
  /** Pedido aprobado por correo, sin OC todavía. */
  sinOc: boolean;
}

const cleanEmpresa = (s: string) =>
  s
    .replace(/^(?:(?:un|el|nuevo)\s+)?pedido\s+(?:de|del|para|a)\s+/, "")
    .replace(/^(?:el\s+cliente|la\s+empresa|cliente|empresa)\s+/, "")
    .replace(/^[\s,;:.-]+|[\s,;:.-]+$/g, "")
    .trim();
/** Lo que quedó como empresa y no lo es ("el cliente aprobó por correo", "sin OC, aprobó por correo"). */
const NOT_COMPANY = /^(?:el\s+cliente|cliente|la\s+empresa|empresa|ya|lo|me|nos|se|sin\s+(?:la\s+)?oc|no\s+hay\s+oc|aun\s+no\s+hay\s+oc|el|ella|el\s+gerente|la\s+gerente)$/;
const companyOk = (e: string) => !!e && !NOT_COMPANY.test(e) && !isSinOcAnswer(e);

const cleanNumero = (s: string) => s.replace(/^[#n°º.:\s]+/, "").replace(/[.,;:!?]+$/, "");

/**
 * Frases sin la palabra `oc` al inicio (texto o voz): "pedido de ZBUSS sin OC, aprobó por correo", "ZBUSS aprobó por
 * correo, la OC llega después" (sin OC) y "ya llegó la OC de ZBUSS, es la 4500123" (regulariza). null si no es una de ellas.
 */
export function parseOcNatural(raw: string): OcNatural | null {
  const t = foldText(raw).replace(/\s+/g, " ").replace(/[.!¡¿?]+$/g, "").replace(/^[¿¡\s]+/, "").trim();
  if (!t || t.length > 160 || REPORT_VERB.test(t)) return null;
  // pedido de ZBUSS sin OC (aprobó por correo)
  let m = new RegExp(String.raw`^(?:(?:un|el|nuevo)\s+)?pedido\s+(?:de|del|para|a)\s+(.+?)[\s,;:-]+sin\s+(?:la\s+)?${OC_WORD}\b(.*)$`).exec(t);
  if (m) {
    const empresa = cleanEmpresa(m[1]);
    return companyOk(empresa) ? { empresa, numero: null, sinOc: true } : null;
  }
  // ZBUSS aprobó por correo (la OC llega después)
  m = /^(.+?)[\s,;:-]+(?:ya\s+)?(?:lo\s+|nos\s+|me\s+)?aprobo\s+(?:el\s+pedido\s+|la\s+cotizacion\s+)?por\s+correo\b(.*)$/.exec(t);
  if (m) {
    const empresa = cleanEmpresa(m[1]);
    if (!companyOk(empresa) || empresa.split(" ").length > 6) return null;
    return { empresa, numero: null, sinOc: true };
  }
  // ya llegó la OC de ZBUSS, es la 4500123 · llegó la OC 4500123 de ZBUSS · la OC de ZBUSS es la 4500123
  const llego = String.raw`(?:(?:ya\s+)?(?:me\s+|nos\s+)?(?:llego|mandaron|enviaron|envio|mando)\s+la|la)`;
  m = new RegExp(String.raw`^${llego}\s+${OC_WORD}\s+(?:de|del)\s+(.+?)[\s,;:-]+(?:es\s+la\s+|es\s+|n[°º]\s*|numero\s+|nro\.?\s*|#)?(#?[a-z0-9][\w/-]*)$`).exec(t);
  if (m && /\d{3,}/.test(m[2])) {
    const empresa = cleanEmpresa(m[1]);
    return companyOk(empresa) ? { empresa, numero: cleanNumero(m[2]).toUpperCase(), sinOc: false } : null;
  }
  m = new RegExp(String.raw`^${llego}\s+${OC_WORD}\s+(?:n[°º]\s*|numero\s+|nro\.?\s*|#)?(#?[a-z0-9][\w/-]*)\s+(?:de|del)\s+(.+)$`).exec(t);
  if (m && /\d{3,}/.test(m[1])) {
    const empresa = cleanEmpresa(m[2]);
    return companyOk(empresa) ? { empresa, numero: cleanNumero(m[1]).toUpperCase(), sinOc: false } : null;
  }
  return null;
}

/** `oc zbuss sin oc`, `oc zbuss aprobó por correo, la OC llega después` -> "zbuss" (null si no termina así). */
export function splitSinOcTail(args: string): string | null {
  const t = args.trim();
  const m = /^(.+?)[\s,;:-]+(?:sin\s+(?:la\s+)?oc|(?:a[uú]n\s+|todav[ií]a\s+)?no\s+hay\s+oc|(?:ya\s+)?aprob[oó]\s+por\s+correo|(?:la\s+)?oc\s+llega\s+despu[eé]s)(?:[\s,;:.-].*)?$/i.exec(t);
  return m && m[1].trim() ? m[1].trim() : null;
}

// ── quién aprobó y cuándo ──

const WEEKDAYS = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];
const MONTHS: Record<string, number> = { enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, setiembre: 9, septiembre: 9, octubre: 10, noviembre: 11, diciembre: 12 };

/** Un día pasado (o de hoy) de AAAA, MM, DD sin año: este año, o el anterior si todavía no llegó. */
function pastKey(now: Date, d: number, m: number, y?: number): string | null {
  const today = limaDateKey(now);
  let year = y ?? Number(today.slice(0, 4));
  if (year < 100) year += 2000;
  const key = (yy: number) => `${yy}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const check = new Date(`${key(year)}T12:00:00Z`);
  if (Number.isNaN(check.getTime()) || check.getUTCDate() !== d || check.getUTCMonth() !== m - 1) return null;
  if (y === undefined && key(year) > today) year -= 1;
  return key(year);
}

export interface Approval {
  por: string | null;
  /** AAAA-MM-DD */
  fecha: string | null;
}

/**
 * "Juan Pérez, hoy", "lo aprobó Ana Torres el 18/12", "ayer, el gerente Luis", "el lunes" -> quién y cuándo (la fecha
 * siempre en el pasado: "el lunes" es el último lunes). null si no se entiende nada.
 */
export function parseApproval(text: string, now: Date): Approval | null {
  let t = text.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!t) return null;
  const f = () => foldText(t);
  let fecha: string | null = null;
  const take = (re: RegExp, fn: (m: RegExpExecArray) => string | null) => {
    if (fecha) return;
    const m = re.exec(f());
    if (!m) return;
    const k = fn(m);
    if (!k) return;
    fecha = k;
    t = `${t.slice(0, m.index)} ${t.slice(m.index + m[0].length)}`.replace(/\s+/g, " ").trim();
  };
  const today = limaStartOfDay(now);
  take(/(?:^|\s)(?:el\s+)?(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?(?=\s|,|$)/, (m) => pastKey(now, Number(m[1]), Number(m[2]), m[3] ? Number(m[3]) : undefined));
  take(new RegExp(String.raw`(?:^|\s)(?:el\s+)?(\d{1,2})\s+de\s+(${Object.keys(MONTHS).join("|")})(?:\s+(?:de|del)\s+(\d{4}))?(?=\s|,|$)`), (m) => pastKey(now, Number(m[1]), MONTHS[m[2]], m[3] ? Number(m[3]) : undefined));
  take(/(?:^|\s)(?:antier|anteayer|antes\s+de\s+ayer)(?=\s|,|$)/, () => limaDateKey(addDays(today, -2)));
  take(/(?:^|\s)ayer(?=\s|,|$)/, () => limaDateKey(addDays(today, -1)));
  take(/(?:^|\s)(?:hoy|esta\s+manana|en\s+la\s+manana|hace\s+un\s+rato)(?=\s|,|$)/, () => limaDateKey(today));
  take(new RegExp(String.raw`(?:^|\s)(?:el\s+)?(?:pasado\s+)?(${WEEKDAYS.join("|")})(?:\s+pasado)?(?=\s|,|$)`), (m) => {
    const dow = new Date(`${limaDateKey(now)}T12:00:00Z`).getUTCDay();
    const back = (dow - WEEKDAYS.indexOf(m[1]) + 7) % 7 || 7;
    return limaDateKey(addDays(today, -back));
  });
  const por = t
    .replace(/^[\s,;:.-]+|[\s,;:.-]+$/g, "")
    .replace(/^(?:lo\s+|la\s+|el\s+pedido\s+lo\s+)?(?:aprob[oó]|aprobado\s+por|aprobada\s+por|fue|lo\s+aprob[oó])\s+/i, "")
    .replace(/^(?:por|de|del)\s+/i, "")
    .replace(/[\s,;:.-]+(?:el|por|de)$/i, "")
    .replace(/^[\s,;:.-]+|[\s,;:.-]+$/g, "")
    .trim();
  const persona = por && /\p{L}/u.test(por) && por.length <= 80 ? por.replace(/(^|\s)(\p{Ll})/gu, (_, s: string, c: string) => s + c.toUpperCase()) : null;
  if (!persona && !fecha) return null;
  return { por: persona, fecha };
}

/** "dd/mm" de AAAA-MM-DD. */
export const ddmm = (key: string) => `${key.slice(8, 10)}/${key.slice(5, 7)}`;

/** "Por regularizar — aprobado por correo el 18/12 por Juan Pérez" (lo que no se dijo no se escribe). */
export function porRegularizarText(o: { aprobadoPor?: string | null; aprobadoEl?: string | null }): string {
  return `Por regularizar — aprobado por correo${o.aprobadoEl ? ` el ${ddmm(o.aprobadoEl)}` : ""}${o.aprobadoPor ? ` por ${o.aprobadoPor}` : ""}`;
}

