/**
 * Corrida T, sección 3: datos críticos que se oyen mal por voz (RUC, celular, placa, correo). Puro: sin store ni red.
 *
 *  - digitsOf: lo dictado -> solo las cifras, con pausas ("nueve ocho siete, seis cinco cuatro…"), "doble"/"triple"
 *    ("doble cero" -> 00), números agrupados ("veinte seiscientos…") y lo que escribe el smart_format de Deepgram
 *    ("987-654-321", "20.600.000.013").
 *  - readRuc / nearRucs: 11 dígitos, prefijo y dígito verificador (módulo 11 de SUNAT); si falla, los RUC que existen y
 *    están a un dígito (uno cambiado, dos vecinos cruzados, uno de más o de menos).
 *  - readCelular: 9 dígitos que empiezan en 9 (sin el 51 / +51).
 *  - readSpokenEmail / suggestDomain: deletreo ("arroba", "punto", "guion bajo", "a de árbol", "jota u a ene") y el
 *    dominio parecido de los contactos ya conocidos de la empresa (o de los correos comunes).
 *  - nearestPlates: la placa oída contra la flota de la empresa (una letra o cifra distinta; B/V, S/C/Z, M/N cuentan menos).
 *  - correctPart: corregir escribiendo solo la parte equivocada ("termina en 013", "@gmail.com", "ABC", "4 5 6").
 *
 * Los errores de transcripción pura no se fuerzan caso por caso: se comparan contra lo que existe (padrón, flota,
 * contactos) y siempre se repite el dato con *Correcto* / *Corregir* (bot/dato-critico.ts).
 */
import { rucCheckDigitOk } from "../companies/manual";
import { normalizePlate } from "../../quote/line-refs";
import { fold } from "../../tyre/brands";
import { jaroWinkler } from "./fuzzy";
import { LETTER_NAMES } from "./items";
import { spokenToDigits } from "./dictation";

/** Minúsculas sin tildes, conservando la puntuación (fold() la quita y aquí importan la arroba y los puntos). */
const low = (s: string) =>
  (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

// ── cifras dictadas ──

const DIGIT_WORD: Record<string, string> = { cero: "0", uno: "1", un: "1", una: "1", dos: "2", tres: "3", cuatro: "4", cinco: "5", seis: "6", siete: "7", ocho: "8", nueve: "9" };

/**
 * Las cifras de lo dictado, en orden y juntas: "nueve ocho siete, seis cinco cuatro, tres dos uno" -> "987654321";
 * "veinte seis cero doble cero triple cero uno tres" -> "20600000013"; "20.600.000.013" -> "20600000013". Las palabras que
 * no son cifras se saltan ("el RUC es…", "eh").
 */
export function digitsOf(text: string): string {
  // "doble"/"triple" antes de leer los números en palabras ("doble cero" -> "cero cero")
  const digitTok = String.raw`(cero|uno|una|un|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|\d)`;
  const t = fold(text ?? "")
    .replace(new RegExp(String.raw`\btriple\s+${digitTok}`, "g"), "$1 $1 $1")
    .replace(new RegExp(String.raw`\bdoble\s+${digitTok}`, "g"), "$1 $1")
    // dictado cifra a cifra, "un"/"una"/"uno" son 1 (fuera de un número no son artículos aquí)
    .replace(/\b(?:un|una)\b/g, "uno")
    // separadores de miles o de grupos del smart_format ("20.600.000.013", "987-654-321") no son decimales
    .replace(/(\d)[.,-](?=\d)/g, "$1 ");
  const spoken = spokenToDigits(t.replace(/\buno\b/g, "1"));
  return spoken.replace(/\D/g, "");
}

// ── RUC ──

const RUC_PREFIXES = ["10", "15", "16", "17", "20"];

export interface RucReading {
  /** Las cifras oídas (pueden no ser 11). */
  digits: string;
  ok: boolean;
  /** Qué falla: "largo", "prefijo", "verificador"; null si sirve. */
  problem: "largo" | "prefijo" | "verificador" | null;
}

/** Lee un RUC dictado o escrito y dice si sirve (11 dígitos, prefijo de SUNAT y dígito verificador). */
export function readRuc(text: string): RucReading {
  const digits = digitsOf(text);
  if (digits.length !== 11) return { digits, ok: false, problem: "largo" };
  if (!RUC_PREFIXES.includes(digits.slice(0, 2))) return { digits, ok: false, problem: "prefijo" };
  if (!rucCheckDigitOk(digits)) return { digits, ok: false, problem: "verificador" };
  return { digits, ok: true, problem: null };
}

/** Qué está mal en el RUC, en una línea para el vendedor (null si sirve). */
export function rucReadingProblem(r: RucReading): string | null {
  if (r.problem === "largo") return `Entendí ${r.digits.length ? `*${r.digits}* (${r.digits.length} dígitos)` : "un RUC sin cifras"}: el RUC tiene 11.`;
  if (r.problem === "prefijo") return `El RUC *${r.digits}* no empieza con 10, 15, 16, 17 ni 20.`;
  if (r.problem === "verificador") return `El RUC *${r.digits}* no es válido: el último dígito no cuadra.`;
  return null;
}

/** Los RUC válidos a un dígito de `digits`: uno cambiado, dos vecinos cruzados, uno de menos (10) o uno de más (12). */
export function rucNeighbors(digits: string): string[] {
  const out = new Set<string>();
  const d = digits.replace(/\D/g, "");
  if (d.length === 11) {
    for (let i = 0; i < 11; i++) for (let k = 0; k <= 9; k++) if (String(k) !== d[i]) out.add(d.slice(0, i) + k + d.slice(i + 1));
    for (let i = 0; i < 10; i++) if (d[i] !== d[i + 1]) out.add(d.slice(0, i) + d[i + 1] + d[i] + d.slice(i + 2));
  } else if (d.length === 10) {
    for (let i = 0; i <= 10; i++) for (let k = 0; k <= 9; k++) out.add(d.slice(0, i) + k + d.slice(i));
  } else if (d.length === 12) {
    for (let i = 0; i < 12; i++) out.add(d.slice(0, i) + d.slice(i + 1));
  }
  return [...out].filter((r) => RUC_PREFIXES.includes(r.slice(0, 2)) && rucCheckDigitOk(r));
}

/** De los RUC que existen (padrón, manuales, ventas), los que están a un dígito de lo oído (máx. `max`). */
export function nearRucs(digits: string, existing: Iterable<string>, max = 3): string[] {
  const set = existing instanceof Set ? (existing as Set<string>) : new Set(existing);
  return rucNeighbors(digits)
    .filter((r) => r !== digits && set.has(r))
    .slice(0, max);
}

// ── celular ──

export interface CelularReading {
  digits: string;
  ok: boolean;
  problem: string | null;
}

/** Celular peruano: 9 dígitos que empiezan en 9 (se quita el 51 / 0051 del país). */
export function readCelular(text: string): CelularReading {
  let digits = digitsOf(text);
  if (/^(?:0051|51)9\d{8}$/.test(digits)) digits = digits.replace(/^(?:0051|51)/, "");
  if (/^9\d{8}$/.test(digits)) return { digits, ok: true, problem: null };
  if (digits.length !== 9) return { digits, ok: false, problem: `Entendí *${digits || "sin cifras"}*${digits ? ` (${digits.length} dígitos)` : ""}: el celular tiene 9 dígitos y empieza con 9.` };
  return { digits, ok: false, problem: `Entendí *${digits}*: un celular empieza con 9.` };
}

/** "987654321" -> "987 654 321". */
export function formatCelular(digits: string): string {
  return /^\d{9}$/.test(digits) ? `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}` : digits;
}

/**
 * Cifras dictadas sueltas en el texto -> juntas, para que el teléfono se reconozca por su forma: "nueve ocho siete seis
 * cinco cuatro tres dos uno" -> "987654321"; "doble nueve…" también. Solo toca tramos de 6 cifras o más (un "dos" suelto
 * queda como palabra).
 */
export function joinSpokenPhone(text: string): string {
  const unit = String.raw`(?:cero|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|doble|triple|\d+)`;
  const re = new RegExp(String.raw`(?<![\p{L}\d])${unit}(?:[\s,.-]+${unit})+(?![\p{L}\d])`, "giu");
  return text.replace(re, (m) => {
    const d = digitsOf(m);
    return d.length >= 6 ? d : m;
  });
}

// ── correo ──

/** Letras por su nombre al deletrear (además de las de la placa): "jota u a ene" -> juan. */
const SPELL: Record<string, string> = Object.fromEntries(Object.entries(LETTER_NAMES).map(([k, v]) => [k, v.toLowerCase()]));
const COMMON_DOMAINS = ["gmail.com", "hotmail.com", "outlook.com", "yahoo.com", "yahoo.es", "hotmail.es", "live.com", "icloud.com"];
const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

/**
 * Correo dictado -> escrito: "juan punto pérez arroba transportes beta punto com punto pe" -> juan.perez@transportesbeta.com.pe;
 * "jota u a ene guion bajo ele arroba gmail punto com" -> juan_l@gmail.com; "be de burro" -> b. null si no queda un correo.
 */
export function readSpokenEmail(text: string): string | null {
  let t = ` ${low(text)} `;
  // lo que ya viene escrito (smart_format) se respeta
  const written = t.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/);
  if (written && !/\barroba\b/.test(t)) return written[0];
  t = t
    .replace(/[,;:]/g, " ")
    .replace(/\b(?:el\s+)?(?:correo|email|e-?mail|mail)\s+(?:es\s+)?/g, " ")
    .replace(/\btodo\s+junto\b|\bsin\s+espacios?\b|\ben\s+minusculas?\b/g, " ")
    .replace(/\bguion\s+bajo\b|\bsub\s*guion\b|\bunderscore\b|\bpiso\b/g, " _ ")
    .replace(/\bguion\b|\braya\b|\bmenos\b/g, " - ")
    .replace(/\barroba\b/g, " @ ")
    .replace(/\bpunto\b/g, " . ")
    .replace(/\bdoble\s+(?:ve|v|u|uve)\b/g, " w ")
    .replace(/\bi\s+griega\b/g, " y ")
    // "a de árbol", "be de burro", "ve de vaca", "b como burro": la letra
    .replace(/\b([a-zñ]{1,5})\s+(?:de|como)\s+([a-zñ]{3,})\b/g, (m, l: string, w: string) => {
      const letter = SPELL[l];
      return letter && w.startsWith(letter) ? ` ${letter} ` : m;
    });
  const toks = t.trim().split(/\s+/).filter(Boolean);
  // letras por su nombre solo en tramos deletreados (dos o más seguidas): "jota u a ene"; "transportes beta" no se toca
  const isSpell = (w: string) => !!SPELL[w] && w !== "de";
  // una letra sola entre separadores también va deletreada ("guion bajo ele arroba"); tras un punto no: "punto pe" es .pe
  const isSep = (w: string | undefined) => !!w && /^[_@-]$/.test(w);
  const parts: string[] = [];
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i];
    const spelled = isSpell(toks[i + 1] ?? "") || (i > 0 && isSpell(toks[i - 1])) || (isSep(toks[i - 1]) && (i + 1 >= toks.length || isSep(toks[i + 1])));
    if (isSpell(w) && spelled) parts.push(SPELL[w]);
    else if (DIGIT_WORD[w] !== undefined && w !== "un" && w !== "una") parts.push(DIGIT_WORD[w]);
    else parts.push(w);
  }
  const email = parts.join("").replace(/\.{2,}/g, ".").replace(/^\.|\.$/g, "");
  return EMAIL_RE.test(email) ? email : null;
}

/**
 * El correo dictado dentro de una frase ("… jefe de flota, correo juan punto pérez arroba zbuss punto pe"): lo de antes de
 * la arroba desde "correo"/"email" (si está cerca) o la última palabra con lo que se le une ("punto", "guion", letras
 * deletreadas), y el dominio hasta el último "punto xx". Devuelve el texto con el correo escrito, o null si no hay arroba.
 */
export function extractSpokenEmail(text: string): { text: string; email: string } | null {
  const toks = [...text.matchAll(/[\p{L}\d_.@-]+/gu)].map((m) => ({ s: m[0], w: low(m[0]).replace(/[.,;:]+$/, ""), start: m.index!, end: m.index! + m[0].length }));
  const at = toks.findIndex((t) => t.w === "arroba");
  if (at < 0) return null;
  const glue = /^(?:punto|guion|bajo|sub|_|-)$/;
  const spelled = (w: string) => !!SPELL[w] && w !== "de";
  // lo de antes: desde "correo"/"email" si está cerca; si no, la última palabra unida por "punto"/"guion" y letras deletreadas
  let from = at - 1;
  const key = toks.slice(Math.max(0, at - 8), at).findIndex((t) => /^(?:correo|email|e-mail|mail)$/.test(t.w));
  if (key >= 0) {
    from = Math.max(0, at - 8) + key + 1;
    if (toks[from]?.w === "es") from++;
  } else {
    while (from > 0 && (glue.test(toks[from - 1].w) || glue.test(toks[from].w) || (spelled(toks[from].w) && spelled(toks[from - 1].w)) || /^(?:de|como)$/.test(toks[from].w))) from--;
  }
  // el dominio: palabras hasta el último "punto xx"
  let to = -1;
  for (let i = at + 1; i < toks.length && i <= at + 10; i++) {
    if (toks[i].w === "punto" && i + 1 < toks.length && /^\p{L}{2,4}$/u.test(toks[i + 1].w)) to = i + 1;
    else if (/\.[a-z]{2,4}$/.test(toks[i].w)) to = i;
  }
  if (to < 0 || from > at - 1) return null;
  const email = readSpokenEmail(text.slice(toks[from].start, toks[to].end));
  if (!email) return null;
  const start = key >= 0 ? toks[Math.max(0, at - 8) + key].start : toks[from].start;
  return { text: `${text.slice(0, start)}${email}${text.slice(toks[to].end)}`, email };
}

/** Un contacto dictado -> con el correo y el celular escritos, para leerlo como si se hubiera tecleado. */
export function writtenContact(text: string): string {
  const e = extractSpokenEmail(text);
  return joinSpokenPhone(e ? e.text : text);
}

/**
 * Dominio sugerido: si el oído no está entre los conocidos (contactos de la empresa) y se parece mucho a uno, ese; si no, uno
 * de los comunes (gmail.com…) que se parezca. null si ya es conocido o nada se parece.
 */
export function suggestDomain(email: string, known: string[] = []): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1).toLowerCase();
  const knownSet = [...new Set(known.map((d) => d.toLowerCase().trim()).filter(Boolean))];
  if (knownSet.includes(domain) || COMMON_DOMAINS.includes(domain)) return null;
  const flat = (d: string) => d.replace(/[.-]/g, "");
  let best: { d: string; s: number } | null = null;
  for (const d of [...knownSet, ...COMMON_DOMAINS]) {
    const s = jaroWinkler(flat(domain), flat(d));
    if (s >= 0.88 && (!best || s > best.s)) best = { d, s };
  }
  return best ? `${local}@${best.d}` : null;
}

/** Los dominios de los correos de una lista de contactos. */
export function domainsOf(emails: (string | null | undefined)[]): string[] {
  return [...new Set(emails.map((e) => (e ?? "").toLowerCase().split("@")[1]?.trim()).filter((d): d is string => !!d))];
}

// ── placa ──

/** Letras que se confunden al oído (cuentan medio error). */
const CONFUSABLE = ["BV", "SCZ", "MN", "DT", "GJ", "IY", "LR"];
const confusable = (a: string, b: string) => CONFUSABLE.some((g) => g.includes(a) && g.includes(b));

/** Distancia entre dos placas de 6 caracteres (sin guion): 1 por carácter distinto, 0.5 si suenan parecido. */
export function plateDistance(a: string, b: string): number {
  const x = a.replace(/-/g, "").toUpperCase();
  const y = b.replace(/-/g, "").toUpperCase();
  if (x.length !== y.length) return Infinity;
  let d = 0;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) d += confusable(x[i], y[i]) ? 0.5 : 1;
  return d;
}

/** Las placas de la flota más cercanas a la oída (distancia ≤ 1; la misma placa no cuenta). Formato "ABC-123". */
export function nearestPlates(plate: string, fleet: string[], max = 3): string[] {
  const p = normalizePlate(plate);
  if (!p) return [];
  const seen = new Set<string>();
  return fleet
    .map((f) => normalizePlate(f))
    .filter((f): f is string => !!f && !seen.has(f) && (seen.add(f), true))
    .map((f) => ({ f, d: plateDistance(p, f) }))
    .filter((x) => x.d > 0 && x.d <= 1)
    .sort((a, b) => a.d - b.d)
    .slice(0, max)
    .map((x) => x.f);
}

// ── corregir solo la parte equivocada ──

export type DatoKind = "ruc" | "celular" | "correo" | "placa";

export type PartFix = { ok: true; value: string } | { ok: false; reason: string };

/** El tramo de `value` que `frag` reemplaza: el de menos diferencias (al menos una); si empatan, se pide escribirlo entero. */
function replaceWindow(value: string, frag: string): PartFix {
  if (!frag || frag.length >= value.length) return { ok: false, reason: "completo" };
  let best: { at: number; diff: number }[] = [];
  for (let at = 0; at + frag.length <= value.length; at++) {
    let diff = 0;
    for (let k = 0; k < frag.length; k++) if (value[at + k] !== frag[k]) diff++;
    if (diff === 0) continue;
    if (!best.length || diff < best[0].diff) best = [{ at, diff }];
    else if (diff === best[0].diff) best.push({ at, diff });
  }
  if (best.length !== 1) return { ok: false, reason: "ambiguo" };
  const { at } = best[0];
  return { ok: true, value: value.slice(0, at) + frag + value.slice(at + frag.length) };
}

/**
 * Corrección escrita de un dato ya oído: el dato entero, o solo la parte equivocada.
 *  - RUC / celular: "termina en 013" / "empieza con 2060" / "los últimos 3: 013", o un tramo de cifras que difiere en un
 *    solo lugar posible ("0013" en 20600000018 -> 20600000013).
 *  - correo: "@gmail.com" o "gmail.com" cambian el dominio; sin "@" ni dominio, el nombre de antes de la arroba.
 *  - placa: "ABC" cambia las letras; "456" las cifras.
 */
export function correctPart(kind: DatoKind, current: string, typed: string): PartFix {
  const t = (typed ?? "").trim();
  if (!t) return { ok: false, reason: "vacío" };
  if (kind === "ruc" || kind === "celular") {
    const full = kind === "ruc" ? 11 : 9;
    const f = fold(t);
    const d = digitsOf(t);
    if (!d) return { ok: false, reason: "sin cifras" };
    if (d.length === full || (kind === "celular" && /^(?:51)?9\d{8}$/.test(d))) return { ok: true, value: kind === "celular" ? readCelular(d).digits : d };
    const cur = current.replace(/\D/g, "");
    if (/\b(?:termina|acaba|ultim[oa]s?|final)\b/.test(f)) return d.length < cur.length ? { ok: true, value: cur.slice(0, cur.length - d.length) + d } : { ok: false, reason: "largo" };
    if (/\b(?:empieza|comienza|primer[oa]s?|inicio)\b/.test(f)) return d.length < cur.length ? { ok: true, value: d + cur.slice(d.length) } : { ok: false, reason: "largo" };
    if (cur.length !== full) return { ok: false, reason: "completo" };
    return replaceWindow(cur, d);
  }
  if (kind === "correo") {
    const spoken = readSpokenEmail(t);
    if (spoken) return { ok: true, value: spoken };
    const flat = low(t).replace(/\s+/g, "");
    const at = current.lastIndexOf("@");
    if (flat.startsWith("@") || /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(flat)) {
      const dom = flat.replace(/^@/, "");
      const v = `${at >= 0 ? current.slice(0, at) : current}@${dom}`;
      return EMAIL_RE.test(v) ? { ok: true, value: v } : { ok: false, reason: "correo" };
    }
    if (/^[a-z0-9._%+-]+$/.test(flat) && at >= 0) {
      const v = `${flat}${current.slice(at)}`;
      return EMAIL_RE.test(v) ? { ok: true, value: v } : { ok: false, reason: "correo" };
    }
    return { ok: false, reason: "correo" };
  }
  // placa
  const flat = t.toUpperCase().replace(/[\s.-]+/g, "");
  const whole = normalizePlate(flat);
  if (whole) return { ok: true, value: whole };
  const cur = (normalizePlate(current) ?? current).replace(/-/g, "");
  if (cur.length !== 6) return { ok: false, reason: "completo" };
  if (/^\d{3}$/.test(flat)) return { ok: true, value: `${cur.slice(0, 3)}-${flat}` };
  if (/^[A-Z][A-Z0-9]{2}$/.test(flat)) return { ok: true, value: `${flat}-${cur.slice(3)}` };
  return { ok: false, reason: "placa" };
}

/** Cómo se muestra el dato al repetirlo. */
export function showDato(kind: DatoKind, value: string): string {
  if (kind === "celular") return formatCelular(value);
  return value;
}
