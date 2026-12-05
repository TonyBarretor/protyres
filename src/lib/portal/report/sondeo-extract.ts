/**
 * Corrida P — el sondeo dicho o escrito ("Sondeo de Prisma: usan 12R22.5 marca Aeolus, compran unas cuarenta al mes, le
 * compran a tal proveedor, van a provincia, reencauchan una vez") repartido en las preguntas ACTIVAS del juego de la
 * empresa (las que el supervisor dejó: el extractor recibe la lista vigente).
 *
 *  - Con modelo (el mismo cliente, topes y medidor que el reporte: guard/usage, propósito "sondeo"): una herramienta con
 *    una respuesta por pregunta y su `cita` (el fragmento literal del texto). Sin modelo, apagado o con error: reglas para
 *    las preguntas sembradas (claves conocidas).
 *  - Nunca inventa: cada respuesta se valida contra el texto (números y medidas solo si aparecen tal cual; marcas,
 *    opciones y textos si sus palabras están dichas) y contra el tipo de su pregunta (sondeo/valor.ts).
 *  - Lo que no encaja en ninguna pregunta vuelve en `notas` (el bot lo guarda como nota de la empresa).
 * También lo usa el reporte de visita: `sondeoToolProperty` va dentro de la herramienta del reporte (una sola llamada).
 */
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { getAnthropic, llmModel } from "../../llm/client";
import { dataBlock, dataName, dataRule } from "../../llm/data-block";
import { clipForModel, maxTokensFor, meteredModelCall } from "../../guard/usage";
import { KNOWN_BRANDS, knownBrand } from "../../tyre/brands";
import { canonicalMedida } from "../sales/history";
import type { SondeoPregunta, SondeoValor } from "../store/types";
import { CLAVES, valorTexto } from "../sondeo/estado";
import { validarValor } from "../sondeo/valor";
import { normalizeSpoken, spokenToDigits } from "../voice/dictation";
import { dichoEnTexto } from "./centro";
import type { LlmClient } from "./extract";

export type PreguntaRef = Pick<SondeoPregunta, "id" | "clave" | "texto" | "tipo" | "opciones" | "unidad" | "detalle">;

/** Una respuesta tal como la propone el modelo o las reglas (antes de validarla). */
export const SondeoItemSchema = z.object({
  clave: z.string().min(1),
  texto: z.string().nullable().optional(),
  numero: z.number().nullable().optional(),
  periodo: z.enum(["mes", "anio"]).nullable().optional(),
  si: z.boolean().nullable().optional(),
  opciones: z.array(z.string()).nullable().optional(),
  medidas: z.array(z.object({ medida: z.string(), unidades: z.number().nullable().optional() })).nullable().optional(),
  marcas: z.array(z.string()).nullable().optional(),
  detalle: z.string().nullable().optional(),
  cita: z.string().nullable().optional(),
});
export type SondeoItem = z.infer<typeof SondeoItemSchema>;

/** Una respuesta propuesta, validada, lista para mostrar y guardar. */
export interface SondeoPropuesta {
  preguntaId: number;
  clave: string;
  /** El texto de la pregunta (para el resumen). */
  pregunta: string;
  valor: SondeoValor;
}

export interface SondeoExtract {
  respuestas: SondeoPropuesta[];
  /** Lo dicho que no encaja en ninguna pregunta (se guarda como nota). */
  notas: string[];
  via: "llm" | "rules";
  llmError?: string;
}

// ── texto ──

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9ñ./]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** El texto con los números dictados en cifras ("cuarenta" -> 40, "doce R veintidós punto cinco" -> 12R22.5). */
export function sondeoText(text: string): string {
  return normalizeSpoken(spokenToDigits(text.normalize("NFC")));
}

/** "Sondeo de Prisma:" / "sondeo prisma," al inicio: no es un dato. */
const HEAD_RE = /^\s*sondeo\b[^:,;]*[:,;]\s*/i;

const SIZE_RE = /(?<![\w/.])(\d{3}\/\d{2}\s?R\s?\d{2}(?:[.,]5)?|\d{1,2}(?:[.,]\d{1,2})?\s?R\s?\d{2}(?:[.,]5)?|\d{4}\s?R\s?\d{2})(?!\w)/gi;

/** Medidas del texto, canónicas ("12R22.5", "295/80R22.5"). */
export function medidasEn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(SIZE_RE)) {
    const c = canonicalMedida(m[1].replace(/\s+/g, "").replace(",", "."));
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

/** Números del texto (sin las medidas ni los celulares), para validar que un número propuesto se dijo. */
function numerosEn(text: string): number[] {
  const t = text.replace(SIZE_RE, " ").replace(/(?<!\d)9(?:[\s.-]?\d){8}(?!\d)/g, " ");
  return [...t.matchAll(/(?<![\d.,])(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?)(?![\d])/g)].map((m) => Number(m[1].replace(/[.,](?=\d{3}\b)/g, "").replace(",", ".")));
}

const brandFold = (b: string) => fold(b).replace(/[^a-z0-9ñ ]+/g, " ").trim();

/** ¿La marca se dijo? (igual, sin tildes ni mayúsculas; o un alias conocido que el texto trae). */
function marcaDicha(marca: string, text: string): boolean {
  const t = ` ${brandFold(text)} `;
  const b = brandFold(marca);
  if (b.length >= 2 && t.includes(` ${b} `)) return true;
  const canon = knownBrand(marca);
  if (!canon) return false;
  // un alias de la misma marca en el texto ("double coin" / "doublecoin")
  return t.split(" ").some((w, i, arr) => w && (knownBrand(w) === canon || (arr[i + 1] && knownBrand(`${w} ${arr[i + 1]}`) === canon)));
}

const OPCION_STEM = (o: string) =>
  fold(o)
    .split(" ")
    .filter((w) => w.length >= 4)
    .map((w) => w.slice(0, Math.max(4, w.length - 2)));

/** ¿La opción se dijo? ("A provincias" con "van a provincia"; "Orden de compra" con "por orden de compra"). */
function opcionDicha(opcion: string, text: string): boolean {
  const stems = OPCION_STEM(opcion);
  const t = fold(text);
  return stems.length > 0 && stems.every((s) => t.includes(s));
}

// ── del modelo / reglas a la respuesta validada ──

function asValor(p: PreguntaRef, it: SondeoItem, text: string): SondeoValor | null {
  const detalle = it.detalle && dichoEnTexto(it.detalle, text) ? it.detalle : null;
  switch (p.tipo) {
    case "texto": {
      const t = (it.texto ?? "").trim();
      return t && dichoEnTexto(t, text) ? { tipo: "texto", texto: t } : null;
    }
    case "numero": {
      const n = it.numero;
      if (n === null || n === undefined || !Number.isFinite(n)) return null;
      // el número tiene que estar en el texto: "compran bastantes" nunca da un volumen
      if (!numerosEn(text).some((x) => Math.abs(x - n) < 1e-9)) return null;
      const t = fold(text);
      const periodo = it.periodo === "mes" && /\bmes|mensual/.test(t) ? "mes" : it.periodo === "anio" && /\bano\b|\banual|\banos\b|\bal ano/.test(t) ? "anio" : null;
      return { tipo: "numero", numero: n, periodo, detalle };
    }
    case "si_no": {
      if (typeof it.si !== "boolean") return null;
      if (!it.cita || !dichoEnTexto(it.cita, text, 0.75)) return null;
      return { tipo: "si_no", si: it.si, detalle };
    }
    case "opcion": {
      const said = [...(it.opciones ?? []), it.texto ?? ""].filter(Boolean);
      const o = p.opciones.find((x) => said.some((s) => fold(s) === fold(x))) ?? p.opciones.find((x) => said.some((s) => opcionDicha(x, s)));
      // la opción dicha con sus palabras ("van a provincia") o una cita literal que la sustenta ("a provincia y en Lima" -> Ambas)
      return o && (opcionDicha(o, text) || (!!it.cita && dichoEnTexto(it.cita, text, 0.75))) ? { tipo: "opcion", opcion: o, detalle } : null;
    }
    case "opciones": {
      const said = [...(it.opciones ?? []), it.texto ?? ""].filter(Boolean);
      const ops = p.opciones.filter((x) => said.some((s) => fold(s) === fold(x) || opcionDicha(x, s)) && (opcionDicha(x, text) || (!!it.cita && dichoEnTexto(it.cita, text, 0.75))));
      return ops.length ? { tipo: "opciones", opciones: ops, detalle } : null;
    }
    case "medida": {
      const dichas = new Set(medidasEn(text));
      const medidas = (it.medidas ?? [])
        .map((m) => ({ medida: canonicalMedida(m.medida) ?? "", unidades: m.unidades ?? null }))
        .filter((m) => m.medida && dichas.has(m.medida))
        .map((m) => ({ ...m, unidades: m.unidades !== null && numerosEn(text).includes(m.unidades) ? m.unidades : null }));
      return medidas.length ? { tipo: "medida", medidas } : null;
    }
    case "marca": {
      const marcas = (it.marcas ?? []).filter((m) => m.trim() && marcaDicha(m, text));
      return marcas.length ? { tipo: "marca", marcas } : null;
    }
  }
}

/**
 * Las respuestas propuestas (modelo o reglas), validadas contra el texto y contra su pregunta. Una por pregunta (la
 * primera válida gana); las claves que no son de una pregunta activa se descartan.
 */
export function validarItems(items: SondeoItem[], preguntas: PreguntaRef[], text: string): SondeoPropuesta[] {
  const out: SondeoPropuesta[] = [];
  for (const it of items) {
    const p = preguntas.find((q) => q.clave === it.clave);
    if (!p || out.some((o) => o.preguntaId === p.id)) continue;
    const raw = asValor(p, it, text);
    if (!raw) continue;
    const v = validarValor(p, raw);
    if (v.ok) out.push({ preguntaId: p.id, clave: p.clave, pregunta: p.texto, valor: v.valor });
  }
  return out;
}

// ── reglas (preguntas sembradas) ──

/** Un trozo del texto (cláusula) y si alguna regla lo usó. */
interface Clause {
  text: string;
  used: boolean;
}

function clausesOf(text: string): Clause[] {
  return text
    .replace(HEAD_RE, "")
    .split(/\s*(?:[;\n]|,|\.(?!\d)|\s+y\s+(?=(?:usan|compran|le\s+compran|van|reencauch|no\s+reencauch|miden|no\s+miden|pagan|trabajan|son|tienen|atienden|mueven|venden)\b))\s*/i)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => ({ text: t, used: false }));
}

const NUM_UNIT = /(\d+(?:[.,]\d+)?)\s*(?:llantas|neumaticos|unidades|und)?\s*(?:al|por|cada|x)?\s*(mes|ano|mensuales|anuales|mensual|anual)\b/;

type Rule = (c: Clause, t: string) => SondeoItem | null;

const RULES: Record<string, Rule> = {
  [CLAVES.medidas]: (c) => {
    const m = medidasEn(c.text);
    return m.length ? { clave: CLAVES.medidas, medidas: m.map((medida) => ({ medida, unidades: null })) } : null;
  },
  [CLAVES.marcas]: (c, t) => marcasRule(CLAVES.marcas, c, t),
  [CLAVES.marcasMueve]: (c, t) => marcasRule(CLAVES.marcasMueve, c, t),
  [CLAVES.proveedor]: (c) => {
    const m = /\b(?:le\s+compran\s+a|les?\s+compran\s+a|compran\s+(?:a|donde|en)|su\s+proveedor\s+es|el\s+proveedor\s+es|proveedor(?:\s+actual)?\s*:?)\s+(.+)$/i.exec(c.text);
    const who = m?.[1].replace(/^(?:la\s+empresa|el\s+proveedor)\s+/i, "").trim();
    return who && who.length >= 2 ? { clave: CLAVES.proveedor, texto: who } : null;
  },
  [CLAVES.volumen]: (c, t) => volumenRule(CLAVES.volumen, t),
  [CLAVES.volumenMes]: (c, t) => volumenRule(CLAVES.volumenMes, t),
  [CLAVES.operacion]: (c, t) => {
    const prov = /\bprovincia|\binterprovincial|\bal\s+interior|\bnacional\b/.test(t);
    const local = /\b(?:solo\s+)?(?:local(?:mente)?|en\s+lima|dentro\s+de\s+lima|urban[oa])\b/.test(t);
    if (!prov && !local) return null;
    return { clave: CLAVES.operacion, texto: prov && local ? "Ambas" : prov ? "A provincias" : "Local", cita: c.text };
  },
  [CLAVES.servicio]: (c, t) => {
    const m = /\b(pasajeros|carga|construccion|mina|mineria|minera|puerto|portuari[oa])\b/.exec(t);
    if (!m) return null;
    const o = { pasajeros: "Pasajeros", carga: "Carga", construccion: "Construcción", mina: "Mina", mineria: "Mina", minera: "Mina", puerto: "Puerto", portuario: "Puerto", portuaria: "Puerto" }[m[1]];
    return o ? { clave: CLAVES.servicio, texto: o, cita: c.text } : null;
  },
  [CLAVES.reencauche]: (c, t) => {
    if (!/\b(?:re)?en?cauch|\brencauch/.test(t)) return null;
    const no = /\bno\s+(?:\w+\s+)?(?:re)?en?cauch|\bnunca\s+(?:re)?en?cauch|\bsin\s+(?:re)?en?cauch/.test(t);
    const det = /\b(una|dos|tres|cuatro|\d)\s+(?:vez|veces)\b.*$/.exec(c.text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase());
    return { clave: CLAVES.reencauche, si: !no, detalle: !no && det ? c.text.slice(c.text.length - det[0].length).trim() : null, cita: c.text };
  },
  [CLAVES.costoKm]: (c, t) => {
    if (!/\bcosto\s+por\s+(?:kilometro|km)|\bcpk\b/.test(t)) return null;
    const no = /\bno\s+(?:\w+\s+){0,2}(?:costo|cpk)|\bno\s+(?:lo\s+)?(?:miden|saben|conocen|llevan)/.test(t);
    return { clave: CLAVES.costoKm, si: !no, cita: c.text };
  },
  [CLAVES.comoCompran]: (c, t) => {
    const ops: string[] = [];
    if (/\borden(?:es)?\s+de\s+compra|\boc\b/.test(t)) ops.push("Orden de compra");
    if (/\bcorreo|\bmail\b/.test(t)) ops.push("Correo");
    if (/\bwhats?app|\bwasap/.test(t)) ops.push("WhatsApp");
    if (/\blicitacion/.test(t)) ops.push("Licitación");
    return ops.length && /\bcompra|\bpiden|\bpedido|\blicitacion/.test(t) ? { clave: CLAVES.comoCompran, opciones: ops, cita: c.text } : null;
  },
  [CLAVES.pago]: (c, t) => {
    const m = /\b(?:credito\s+(?:a\s+)?\d+\s+dias|pago\s+a\s+\d+\s+dias|\d+\s+dias\s+de\s+credito|al\s+contado|contado|factura\s+a\s+\d+\s+dias)\b/.exec(t);
    return m ? { clave: CLAVES.pago, texto: c.text.replace(/^(?:pagan|pago|condicion(?:\s+de\s+pago)?)\s*:?\s*/i, "") } : null;
  },
  [CLAVES.proximaCompra]: (c, t) => {
    const m = /\b(?:proxima\s+compra|vuelven\s+a\s+comprar|compran\s+de\s+nuevo)\b\s*(?:es|seria|sera|en|para|a)?\s*(.*)$/.exec(t);
    return m && m[1].trim() ? { clave: CLAVES.proximaCompra, texto: c.text.slice(c.text.length - m[1].length).trim() } : null;
  },
  [CLAVES.zona]: (c) => {
    const m = /\b(?:atiende(?:n)?|zona|cubre(?:n)?|venden\s+en|mueven\s+en)\s+(?:la\s+zona\s+(?:de\s+)?|a\s+|en\s+)?(.+)$/i.exec(c.text);
    return m && m[1].trim().length >= 3 ? { clave: CLAVES.zona, texto: m[1].trim() } : null;
  },
};

function marcasRule(clave: string, c: Clause, t: string): SondeoItem | null {
  if (/\b(?:probar|prueba|interes|quieren|cotizar)\b/.test(t)) return null; // lo que quiere probar no es lo que usa
  if (/\bcompran\s+(?:a|donde|en)\b|\bproveedor/.test(t)) return null; // "le compran a Michelin Perú" es el proveedor
  const ft = ` ${brandFold(c.text)} `;
  const found: string[] = [];
  for (const b of [...KNOWN_BRANDS].sort((a, z) => z.length - a.length)) {
    const fb = brandFold(b);
    if (fb.length >= 3 && ft.includes(` ${fb} `) && !found.some((f) => brandFold(f).includes(fb))) found.push(b);
  }
  // "marca Xyz" (una marca que no está en la lista)
  const m = /\bmarcas?\s+([A-ZÁÉÍÓÚÑ][\wáéíóúñ-]+)/u.exec(c.text);
  if (m && !found.some((f) => brandFold(f) === brandFold(m[1]))) found.push(m[1]);
  return found.length ? { clave, marcas: found } : null;
}

function volumenRule(clave: string, t: string): SondeoItem | null {
  const m = NUM_UNIT.exec(t);
  if (!m) return null;
  const periodo = /^mes|^mensual/.test(m[2]) ? "mes" : "anio";
  return { clave, numero: Number(m[1].replace(",", ".")), periodo };
}

/** Medidas "que usan" en un reporte: con verbo de uso y sin interés ("quieren cotizar 295/80R22.5" no es lo que usan). */
const USO_RE = /\b(?:usan|usa|utilizan|utiliza|trabajan\s+con|montan|ruedan|tienen|compran)\b/;
const INTERES_RE = /\b(?:probar|prueba|cotiz\w*|quiere|quieren|interes\w*|piden|pide|necesita|necesitan|requieren|requiere)\b/;

/**
 * Reglas: una respuesta por pregunta sembrada que la cláusula trae, y las cláusulas que no encajaron (notas). `strict`
 * (el reporte de visita, que no es un sondeo dictado): medidas solo con verbo de uso, operación solo "a provincias", sin
 * tipo de servicio (una palabra suelta como "carga" en un reporte no es una respuesta).
 */
export function sondeoByRules(text: string, preguntas: PreguntaRef[], opts: { strict?: boolean } = {}): { items: SondeoItem[]; notas: string[] } {
  const clauses = clausesOf(text);
  const items: SondeoItem[] = [];
  for (const c of clauses) {
    const t = fold(c.text);
    for (const p of preguntas) {
      const rule = RULES[p.clave];
      if (!rule || items.some((i) => i.clave === p.clave)) continue;
      if (opts.strict) {
        if (p.clave === CLAVES.medidas && (!USO_RE.test(t) || INTERES_RE.test(t))) continue;
        if (p.clave === CLAVES.servicio) continue;
        if (p.clave === CLAVES.operacion && !/\bprovincia|\binterprovincial|\bal\s+interior/.test(t)) continue;
      }
      const it = rule(c, t);
      if (it) {
        items.push(it);
        c.used = true;
      }
    }
  }
  return { items, notas: notasDe(clauses) };
}

/** Cláusulas sin usar con algo de contenido (dos palabras de 3 letras o más). */
function notasDe(clauses: Clause[]): string[] {
  return clauses.filter((c) => !c.used && fold(c.text).split(" ").filter((w) => w.length >= 3).length >= 2).map((c) => c.text.replace(/^(?:y|e|pero|tambien)\s+/i, "").trim());
}

// ── modelo ──

const TOOL_NAME = "registrar_sondeo";

/** La lista de preguntas para el modelo (una línea por pregunta). */
export function preguntasBlock(preguntas: PreguntaRef[]): string {
  return preguntas
    .map((p) => {
      const extra = [p.tipo, p.opciones.length ? `opciones: ${p.opciones.map((o) => dataName(o, 40)).join(" | ")}` : null, p.unidad ? `unidad: ${dataName(p.unidad, 40)}` : null, p.detalle ? `detalle: ${dataName(p.detalle, 80)}` : null].filter(Boolean).join("; ");
      return `- ${p.clave} (${extra}): ${dataName(p.texto, 160)}`;
    })
    .join("\n");
}

/** Una respuesta del sondeo en la herramienta (también dentro de la del reporte). */
export function sondeoItemJsonSchema(claves: string[]) {
  const ns = (description: string) => ({ type: ["string", "null"], description });
  return {
    type: "object",
    properties: {
      clave: { type: "string", enum: claves, description: "Clave de la pregunta de <preguntas> que responde." },
      texto: ns("Respuesta en texto (preguntas de texto; u opción elegida)."),
      numero: { type: ["number", "null"], description: "Número dicho (preguntas de número). Solo si el número aparece en el mensaje." },
      periodo: { type: ["string", "null"], enum: ["mes", "anio", null], description: "Si el número es al mes o al año (solo si se dice)." },
      si: { type: ["boolean", "null"], description: "Respuesta sí/no (preguntas si_no)." },
      opciones: { type: ["array", "null"], items: { type: "string" }, description: "Opciones elegidas, escritas como en <preguntas> (preguntas opcion / opciones)." },
      medidas: { type: ["array", "null"], items: { type: "object", properties: { medida: { type: "string" }, unidades: { type: ["number", "null"] } }, required: ["medida"] }, description: "Medidas de llanta dichas (preguntas medida), con unidades si se dicen." },
      marcas: { type: ["array", "null"], items: { type: "string" }, description: "Marcas dichas (preguntas marca)." },
      detalle: ns("Respuesta a la pregunta de seguimiento (detalle) si se dice."),
      cita: ns("Fragmento LITERAL del mensaje que sustenta esta respuesta."),
    },
    required: ["clave", "cita"],
  } as const;
}

function sondeoSystem(preguntas: PreguntaRef[]): string {
  return `Eres el asistente comercial de 360 Tyres (llantas de camión y bus en Perú). Un vendedor cuenta por WhatsApp (texto o nota de voz transcrita) lo que averiguó de un cliente: el sondeo. Reparte lo dicho en las preguntas de <preguntas> con la herramienta ${TOOL_NAME}.
Reglas: solo lo que el vendedor DIJO; nunca deduzcas ni completes (si no dice un número, no hay número; "bastantes" no es un número). Una respuesta por pregunta como máximo, con su cita literal. Lo que no encaja en ninguna pregunta va en notas (frases cortas, tal como se dijeron). Las medidas, como se dijeron (12R22.5, 295/80R22.5). "Van a provincia" es la opción "A provincias".
${dataRule(["mensaje", "preguntas"])}

${dataBlock("preguntas", preguntasBlock(preguntas))}`;
}

const SondeoToolSchema = z.object({ respuestas: z.array(SondeoItemSchema.catch({ clave: "_" })).catch([]), notas: z.array(z.string()).catch([]) });

function resolveClient(client: LlmClient | null | undefined): LlmClient | null {
  if (client !== undefined) return client;
  return getAnthropic() as unknown as LlmClient | null;
}

export interface SondeoExtractDeps {
  /** undefined = el del repo (getAnthropic(), null sin clave); null = solo reglas. */
  client?: LlmClient | null;
  model?: string;
}

/**
 * Reparte el texto en las preguntas activas (`preguntas`: las del juego de la empresa). Con modelo, lo que propone se
 * valida contra el texto; las reglas completan las preguntas que el modelo no respondió (nunca pisan lo suyo).
 */
export async function extractSondeo(rawText: string, preguntas: PreguntaRef[], deps: SondeoExtractDeps = {}): Promise<SondeoExtract> {
  const text = sondeoText(rawText);
  const rules = sondeoByRules(text, preguntas);
  const client = resolveClient(deps.client);
  let llmError: string | undefined;
  if (client && preguntas.length) {
    try {
      const model = deps.model ?? llmModel();
      const tool = {
        name: TOOL_NAME,
        description: "Registra las respuestas del sondeo.",
        input_schema: {
          type: "object",
          properties: {
            respuestas: { type: "array", items: sondeoItemJsonSchema(preguntas.map((p) => p.clave)) },
            notas: { type: "array", items: { type: "string" }, description: "Lo dicho que no responde ninguna pregunta." },
          },
          required: ["respuestas", "notas"],
        } as unknown as Anthropic.Tool["input_schema"],
      };
      const res = await meteredModelCall("sondeo", model, () =>
        client.messages.create({ model, max_tokens: maxTokensFor("sondeo", 1200), system: sondeoSystem(preguntas), tools: [tool], tool_choice: { type: "tool", name: TOOL_NAME }, messages: [{ role: "user", content: dataBlock("mensaje", clipForModel(text)) }] }),
      );
      const block = res.content.find((b) => b.type === "tool_use");
      const parsed = block && block.type === "tool_use" ? SondeoToolSchema.safeParse(block.input) : null;
      if (parsed?.success) {
        const fromModel = validarItems(parsed.data.respuestas, preguntas, text);
        const fromRules = validarItems(rules.items, preguntas, text).filter((r) => !fromModel.some((m) => m.preguntaId === r.preguntaId));
        const notas = parsed.data.notas.map((n) => n.trim()).filter((n) => n && dichoEnTexto(n, text));
        return { respuestas: ordenar([...fromModel, ...fromRules], preguntas), notas, via: "llm" };
      }
      llmError = "el modelo no devolvió un sondeo válido";
    } catch (err) {
      llmError = String((err as Error)?.message ?? err).slice(0, 300);
    }
  }
  return { respuestas: ordenar(validarItems(rules.items, preguntas, text), preguntas), notas: rules.notas, via: "rules", ...(llmError ? { llmError } : {}) };
}

/** En el orden de las preguntas. */
function ordenar(rs: SondeoPropuesta[], preguntas: PreguntaRef[]): SondeoPropuesta[] {
  const at = new Map(preguntas.map((p, i) => [p.id, i]));
  return [...rs].sort((a, b) => (at.get(a.preguntaId) ?? 0) - (at.get(b.preguntaId) ?? 0));
}

/** Mezcla una corrección: lo que trae `nuevas` reemplaza la respuesta de esa pregunta; el resto queda. */
export function mezclarPropuestas(actuales: SondeoPropuesta[], nuevas: SondeoPropuesta[], preguntas: PreguntaRef[]): SondeoPropuesta[] {
  const out = actuales.filter((a) => !nuevas.some((n) => n.preguntaId === a.preguntaId));
  return ordenar([...out, ...nuevas], preguntas);
}

/** "• Medidas que usan: 12R22.5" (una línea por respuesta). */
export function propuestasLines(rs: SondeoPropuesta[], preguntas: PreguntaRef[]): string[] {
  return rs.map((r) => `• ${r.pregunta}: ${valorTexto(r.valor, preguntas.find((p) => p.id === r.preguntaId))}`);
}
