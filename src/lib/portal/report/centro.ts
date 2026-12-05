/**
 * Corrida P — el centro de compra dentro de un reporte (texto o voz): "Fui a la oficina de Prisma; las unidades están en
 * Lurín, en la antigua Panamericana Sur kilómetro 38, y las llantas las ve el jefe de mantenimiento, Carlos, su celular
 * es 9…". De ahí salen: el lugar donde están las unidades (propuesto como centro de compra), si fue a la oficina, el
 * celular de la persona y su papel en la compra. Reglas puras (sin modelo); el modelo propone lo mismo y `reconcile`
 * (extract.ts) lo valida contra el texto con estas funciones: nada que no se haya dicho.
 */
import { PAPELES_COMPRA, TIPOS_LUGAR, type PapelCompra, type PlaceTipo } from "../store/types";
import { distritosDe, foldPlace, listDepartamentosUbigeo } from "../sunat/ubigeo";
import { spokenToDigits } from "../voice/dictation";

export interface LugarReporte {
  tipo: PlaceTipo;
  direccion: string | null;
  distrito: string | null;
  referencia: string | null;
  /** Se propone como centro de compra (allí están las unidades). El vendedor lo confirma o lo corrige. */
  esCentro: boolean;
}

/** Sin tildes y en minúsculas, con los mismos índices que el texto (para buscar en uno y cortar el otro). */
function plain(text: string): string {
  return text.normalize("NFC").replace(/[áàä]/g, "a").replace(/[éèë]/g, "e").replace(/[íìï]/g, "i").replace(/[óòö]/g, "o").replace(/[úùü]/g, "u").replace(/[ÁÀÄ]/g, "A").replace(/[ÉÈË]/g, "E").replace(/[ÍÌÏ]/g, "I").replace(/[ÓÒÖ]/g, "O").replace(/[ÚÙÜ]/g, "U").toLowerCase();
}

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9ñ]+/g, " ")
    .trim();

let distritos: Map<string, string> | null = null;

/** "lurin" -> "Lurín" (cualquier distrito del Perú; nombre legible del ubigeo). null si no es un distrito. */
export function distritoConocido(s: string | null | undefined): string | null {
  if (!distritos) {
    distritos = new Map();
    for (const d of listDepartamentosUbigeo()) for (const u of distritosDe(d.nombre)) if (!distritos.has(foldPlace(u.distrito))) distritos.set(foldPlace(u.distrito), u.distrito);
  }
  const k = foldPlace((s ?? "").replace(/^(?:el\s+)?distrito\s+de\s+/i, ""));
  return k ? (distritos.get(k) ?? null) : null;
}

/** Palabras del tipo de lugar (la primera parte de "patio, Av. …" o el sujeto de "el taller está en …"). */
export function tipoLugarDe(word: string | null | undefined): PlaceTipo | null {
  const w = fold(word ?? "");
  if (!w) return null;
  if (/^(?:la\s+|su\s+|el\s+)?(?:oficina|oficinas|sede\s+administrativa|administracion)$/.test(w)) return "oficina";
  if (/^(?:el\s+|su\s+)?(?:patio|patios|cochera|cocheras|terminal|playa|parqueo|estacionamiento)$/.test(w)) return "patio";
  if (/^(?:el\s+|su\s+)?(?:taller|talleres|mantenimiento)$/.test(w)) return "taller";
  if (/^(?:la\s+|su\s+)?(?:base|bases|sede|base\s+en\s+provincia|sucursal)$/.test(w)) return "base";
  if (/^(?:el\s+|su\s+)?(?:otro|almacen|planta|deposito)$/.test(w)) return "otro";
  return (TIPOS_LUGAR as readonly string[]).includes(w) ? (w as PlaceTipo) : null;
}

const REFERENCIA_RE = /^(?:frente|al\s+costado|al\s+lado|cerca|a\s+la\s+altura|porton|entrada|referencia|ref\b|pasando|antes\s+de|despues\s+de|espalda|a\s+espaldas|junto)/;

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** "en la antigua Panamericana Sur kilómetro 38" -> "Antigua Panamericana Sur km 38". */
export function limpiarDireccion(s: string): string {
  const t = s
    .replace(/^\s*(?:en|por)\s+(?:la\s+|el\s+)?/i, "")
    .replace(/\bkil[oó]metro\s+/gi, "km ")
    .replace(/\s+/g, " ")
    .replace(/[\s,.;:]+$/, "")
    .trim();
  return cap(t);
}

/**
 * Una línea con el lugar: "patio, Antigua Panamericana Sur km 38, Lurín, portón azul" (tipo, dirección, distrito y
 * referencia en cualquier orden salvo el tipo, que va primero). Lo que no se reconoce queda en null.
 */
export function parseLugarLinea(text: string): { tipo: PlaceTipo | null; direccion: string | null; distrito: string | null; referencia: string | null } {
  const parts = text
    .split(/\s*[,;\n]\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  let tipo: PlaceTipo | null = null;
  if (parts.length && tipoLugarDe(parts[0])) tipo = tipoLugarDe(parts.shift());
  else if (parts.length) {
    // "patio en Lurín…" / "taller Av. …": el tipo pegado a la primera parte
    const m = /^(\S+)\s+(?:(?:en|por)\s+)?(.+)$/.exec(parts[0]);
    const t = m ? tipoLugarDe(m[1]) : null;
    if (t && m) {
      tipo = t;
      parts[0] = m[2];
    }
  }
  let distrito: string | null = null;
  const dir: string[] = [];
  const ref: string[] = [];
  for (const p of parts) {
    const said = p.replace(/^(?:en|por)\s+/i, "").replace(/^(?:el\s+)?distrito\s+de\s+/i, "").trim();
    // el distrito como se escribió ("Lurín"), si es un distrito del Perú (el ubigeo lo trae sin tildes)
    const d = distritoConocido(said) ? cap(said) : null;
    if (d && !distrito) distrito = d;
    else if (REFERENCIA_RE.test(fold(p)) || (dir.length > 0 && !!distrito && !/\d/.test(p))) ref.push(p);
    else dir.push(p);
  }
  return { tipo, direccion: dir.length ? limpiarDireccion(dir.join(", ")) : null, distrito, referencia: ref.length ? cap(ref.join(", ")) : null };
}

/** Sujeto + verbo de lugar: "las unidades están en", "el patio queda en", "tienen su taller en". */
const LUGAR_RE =
  /\b(?:(las\s+unidades|sus\s+unidades|los\s+(?:buses|camiones|carros|vehiculos|omnibus|tractos|volquetes)|sus\s+(?:buses|camiones|carros|vehiculos)|la\s+flota|su\s+flota)\s+(?:las?\s+|los?\s+)?(?:estan|esta|quedan|queda|guardan|guarda|tienen|tiene|paran|para|se\s+guardan)|(?:el|su|la)\s+(patio|taller|base|cochera|almacen|terminal)\s+(?:esta|queda|lo\s+tienen|la\s+tienen)|tienen\s+(?:su|el|un|una|la)\s+(patio|taller|base|cochera|almacen|terminal))\s+(?:en|por)\s+/g;

/** Hasta dónde llega el lugar: fin de oración o el siguiente dato ("…, y las llantas las ve…"). */
const LUGAR_END = /[.;\n]|,?\s+y\s+(?=(?:las?|los?|el|quien|su|sus|me|nos|le|les|habl[eé]|quedamos|compran|usan)\b)|,\s*(?=(?:las?|los?|el|quien|su|sus|me|nos|le|les|habl[eé]|quedamos|compran|usan)\b)/;

/** El lugar donde están las unidades, si el texto lo dice (null si no). Se propone como centro de compra. */
export function detectLugar(text: string): LugarReporte | null {
  const src = text.normalize("NFC");
  const low = plain(src);
  LUGAR_RE.lastIndex = 0;
  const m = LUGAR_RE.exec(low);
  if (!m) return null;
  const word = m[2] ?? m[3] ?? null;
  const tipo: PlaceTipo = word ? (tipoLugarDe(word) ?? "otro") : "patio";
  const rest = src.slice(m.index + m[0].length);
  const end = LUGAR_END.exec(plain(rest));
  const seg = (end ? rest.slice(0, end.index) : rest).trim();
  if (!seg) return null;
  const p = parseLugarLinea(seg);
  if (!p.direccion && !p.distrito) return null;
  return { tipo, direccion: p.direccion, distrito: p.distrito, referencia: p.referencia, esCentro: true };
}

/** "Fui a la oficina de Prisma", "estuve en su oficina", "pasé por la oficina". */
export function detectVisitaOficina(text: string): boolean {
  return /\b(?:fui|fuimos|estuve|estuvimos|pase|pasamos|visite|visitamos|llegue|llegamos)\s+(?:a|al|por|en)\s+(?:la|su|sus)\s+oficinas?\b/.test(plain(text));
}

/** Celular peruano dicho o escrito (9 dígitos que empiezan con 9; "nueve ocho siete…" también). Solo dígitos, o null. */
export function detectTelefono(text: string): string | null {
  const t = spokenToDigits(text.normalize("NFC"));
  const m = /(?<![\d])(?:\+?51[\s.-]?)?(9(?:[\s.-]?\d){8})(?![\d])/.exec(t);
  return m ? m[1].replace(/\D/g, "") : null;
}

const PAPEL_RULES: { papel: PapelCompra; re: RegExp }[] = [
  { papel: "decide", re: /\b(?:due[ñn][oa]|propietari[oa]|gerente\s+general|gerente\s+de\s+la\s+empresa|el\s+que\s+decide|la\s+que\s+decide|quien\s+decide|decide\s+la\s+compra|decide|aprueba|el\s+que\s+aprueba)\b/ },
  { papel: "usa", re: /\b(?:mantenimiento|llanter[oa]|jefe\s+de\s+taller|mecanic[oa]|las\s+llantas\s+las\s+ve|ve\s+las\s+llantas|encargad[oa]\s+de\s+(?:las\s+)?llantas)\b/ },
  { papel: "compra", re: /\b(?:logistica|compras|comprador[a]?|abastecimiento)\b/ },
  { papel: "paga", re: /\b(?:contador[a]?|contabilidad|tesoreri[ao]|tesorer[oa]|pagos|finanzas)\b/ },
  { papel: "influye", re: /\b(?:influye|recomienda)\b/ },
];

/** Papeles en la compra a partir del cargo y de lo que se dice de la persona ("las llantas las ve el jefe de mantenimiento"). */
export function detectPapeles(cargo: string | null | undefined, text = ""): PapelCompra[] {
  const c = plain(cargo ?? "");
  const t = plain(text);
  const out: PapelCompra[] = [];
  for (const r of PAPEL_RULES) {
    // "decide" e "influye" se dicen de la persona; en el texto entero solo valen frases claras ("quien decide…")
    const inText = r.papel === "decide" ? /\b(?:el\s+que\s+decide|la\s+que\s+decide|quien\s+decide|decide\s+la\s+compra|aprueba\s+la\s+compra)\b/.test(t) : r.papel === "usa" ? /\b(?:las\s+llantas\s+las\s+ve|ve\s+las\s+llantas)\b/.test(t) : false;
    if ((c && r.re.test(c)) || inText) out.push(r.papel);
  }
  return out;
}

export function validPapeles(list: readonly string[] | null | undefined): PapelCompra[] {
  return [...new Set((list ?? []).filter((p): p is PapelCompra => (PAPELES_COMPRA as readonly string[]).includes(p)))];
}

const NAME_STOP = new Set(["Tienen", "Tiene", "Usan", "Usa", "Quieren", "Quiere", "Quedamos", "Su", "Sus", "El", "La", "Los", "Las", "Que", "Me", "Nos", "Le", "Les", "Dice", "Dijo", "Compran", "Van", "Hay", "Él", "Ella"]);

/** "el jefe de mantenimiento, Carlos, su celular…" -> "Carlos" (nombre propio justo después del cargo). */
export function detectNombreTrasCargo(text: string): string | null {
  const re =
    /\b(?:jefe|jefa|encargad[oa]|gerente|supervisor[a]?|administrador[a]?|due[ñn][oa]|llanter[oa]|mec[aá]nico|log[ií]stic[oa]|asistente|coordinador[a]?|contador[a]?)(?:\s+(?:de|del|de\s+la|general)\s+[a-záéíóúñ]+)?(?:\s*,\s*|\s+(?:que\s+se\s+llama|se\s+llama|llamad[oa]|el\s+se[ñn]or|la\s+se[ñn]ora)\s+)([A-ZÁÉÍÓÚÑ][a-záéíóúñ]+(?:\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+)?)/g;
  for (const m of text.normalize("NFC").matchAll(re)) {
    const words = m[1].split(/\s+/).filter((w) => !NAME_STOP.has(w));
    if (words.length && !NAME_STOP.has(m[1].split(/\s+/)[0])) return words.join(" ");
  }
  return null;
}

/** ¿Las palabras de `said` (de 3 letras o más) están en el texto? Lo que el modelo propone se valida así. */
export function dichoEnTexto(said: string | null | undefined, text: string, min = 0.6): boolean {
  const words = fold(said ?? "")
    .split(" ")
    .filter((w) => w.length >= 3);
  if (!words.length) return false;
  const t = ` ${fold(spokenToDigits(text))} `;
  const hit = words.filter((w) => t.includes(` ${w} `) || (w.length >= 5 && t.includes(w.slice(0, -1))));
  return hit.length / words.length >= min;
}

/** Cada palabra como se escribió en el texto dicho ("Lurin" -> "Lurín" si el texto dice «Lurín»): el modelo a veces quita tildes. */
export function comoEnElTexto(s: string, text: string): string {
  const said = new Map<string, string>();
  for (const w of text.match(/[\p{L}]+/gu) ?? []) if (/[^\x00-\x7f]/.test(w)) said.set(fold(w), w);
  return s.replace(/[\p{L}]+/gu, (w) => {
    const t = said.get(fold(w));
    if (!t || t.toLowerCase() === w.toLowerCase()) return w;
    return w[0] === w[0].toUpperCase() ? t[0].toUpperCase() + t.slice(1) : t.toLowerCase();
  });
}

/**
 * El modelo a veces parte la dirección y deja el comienzo como "referencia" ("Antigua Panamericana Sur" + "Panamericana
 * Sur km 38"). Si la referencia no parece una referencia (frente a, portón…) y termina con lo que empieza la dirección,
 * se unen sin repetir ("Antigua Panamericana Sur km 38"). null si no aplica.
 */
export function unirDireccionPartida(direccion: string, referencia: string): string | null {
  if (REFERENCIA_RE.test(fold(referencia))) return null;
  const ref = referencia.trim().split(/\s+/);
  const dir = direccion.trim().split(/\s+/);
  for (let n = Math.min(ref.length, dir.length); n >= 2; n--) {
    const tail = ref.slice(-n).map(fold).join(" ");
    const head = dir.slice(0, n).map(fold).join(" ");
    if (tail === head) return [...ref, ...dir.slice(n)].join(" ");
  }
  return null;
}

/** Lo que el modelo propuso del lugar, validado contra el texto (direcciones inventadas fuera). null si no queda nada. */
export function validarLugar(l: Partial<LugarReporte> | null | undefined, text: string): LugarReporte | null {
  if (!l) return null;
  if (l.direccion && l.referencia) {
    const unida = unirDireccionPartida(l.direccion, l.referencia);
    if (unida && dichoEnTexto(unida.replace(/\bkm\b/gi, "kilometro"), text.replace(/\bkm\b/gi, "kilometro"), 0.8)) l = { ...l, direccion: unida, referencia: null };
  }
  const direccion = l.direccion && dichoEnTexto(l.direccion.replace(/\bkm\b/gi, "kilometro"), text.replace(/\bkm\b/gi, "kilometro")) ? comoEnElTexto(limpiarDireccion(l.direccion), text) : null;
  const distrito = l.distrito && dichoEnTexto(l.distrito, text, 1) ? comoEnElTexto(distritoConocido(l.distrito) ?? cap(l.distrito.trim()), text) : null;
  const referencia = l.referencia && dichoEnTexto(l.referencia, text) ? comoEnElTexto(cap(l.referencia.trim()), text) : null;
  if (!direccion && !distrito) return null;
  const tipo = (TIPOS_LUGAR as readonly string[]).includes(String(l.tipo)) ? (l.tipo as PlaceTipo) : "otro";
  return { tipo, direccion, distrito, referencia, esCentro: l.esCentro !== false };
}
