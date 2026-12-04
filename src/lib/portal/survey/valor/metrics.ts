/**
 * Corrida N — métricas de la encuesta de valor. Puro: recibe respuestas (ya sin las de prueba y con el alcance del usuario)
 * y la configuración. Las métricas de opinión se calculan sobre las respuestas COMPLETAS; la participación cuenta también
 * las parciales y las aperturas del enlace personal.
 *
 *   Qué valoran: puntaje = % que lo eligió entre lo MÁS importante − % que lo eligió entre lo MENOS importante (sobre las
 *     completas), de −100 a 100.
 *   Importancia frente a desempeño: importancia = ese puntaje; nota = media de la pregunta 4 (1 a 5) de quienes lo
 *     eligieron. Zonas: importancia >= corteImportancia y nota >= corteNota -> "Fortaleza para comunicar"; importante y
 *     nota baja -> "Urgente mejorar"; poco importante y nota alta -> "No invertir más"; poco importante y nota baja ->
 *     "Indiferente". Con menos de minSegmento notas el atributo no se ubica ("pocas notas").
 *   NPS = % promotores (9–10) − % detractores (0–6), de −100 a 100.
 */
import { npsGroup, type NpsGroup } from "../summary";
import type { PortalUser, ValueInviteCanal, ValueSurveyAnswers, ValueSurveyResponse } from "../../store/types";
import type { ValorConfig } from "./config";
import type { ValorDataset, ValorItem } from "./dataset";
import { parseCompetitors } from "./competitors";
import { sampleOk, segmentOptions, segmentValue, type SegmentDim } from "./segments";

export const pct = (part: number, total: number): number => (total > 0 ? (part / total) * 100 : 0);

export function completas<T extends { estado: string }>(rows: T[]): T[] {
  return rows.filter((r) => r.estado === "completa");
}

const responsesOf = (rows: (ValueSurveyResponse | ValorItem)[]): ValueSurveyResponse[] => rows.map((x) => ("r" in x ? x.r : x));

// ── participación ──

export const CANAL_LABEL: Record<ValueInviteCanal, string> = {
  correo_cco: "Correo con CCO",
  correo_personal: "Correo personalizado",
  whatsapp: "WhatsApp",
  correo_portal: "Correo desde el portal",
};
const CANALES: ValueInviteCanal[] = ["correo_cco", "correo_personal", "whatsapp", "correo_portal"];

export interface ChannelRow {
  canal: ValueInviteCanal;
  label: string;
  /** Empresas invitadas por ese canal (una empresa invitada por dos canales cuenta en los dos). */
  invitados: number;
  /** De esas, cuántas abrieron el enlace personal. */
  abrieron: number;
  /** De esas, cuántas tienen solo respuestas a medias. */
  parciales: number;
  /** De esas, cuántas tienen al menos una respuesta completa. */
  respondieron: number;
  /** respondieron / invitados (%), null sin invitados. */
  tasa: number | null;
}

export interface Participation {
  /** Empresas invitadas (cualquier canal). */
  invitados: number;
  /** Empresas a las que se mandó el recordatorio. */
  recordatorios: number;
  /** Empresas que abrieron su enlace personal (aperturas reales, no de prueba). */
  abrieron: number;
  /** Personas con la encuesta a medias / completa (incluye el enlace general). */
  parciales: number;
  completas: number;
  /** Empresas con al menos una respuesta completa. */
  empresasRespondieron: number;
  /** Empresas invitadas que respondieron / invitadas (%), null sin invitados. */
  tasa: number | null;
  porCanal: ChannelRow[];
  /** Respuestas del enlace general: completas, parciales y cuántas siguen sin empresa. */
  general: { completas: number; parciales: number; sinEmpresa: number };
  /** Respuestas completas con más de una persona de la misma empresa. */
  empresasVariasPersonas: number;
}

export function participation(ds: Pick<ValorDataset, "items" | "invites" | "links">): Participation {
  const opened = new Set(ds.links.filter((l) => l.openCount > 0 || l.firstOpenedAt).map((l) => l.companyId));
  const complete = new Map<number, number>();
  const partial = new Set<number>();
  let parciales = 0;
  let completasN = 0;
  const general = { completas: 0, parciales: 0, sinEmpresa: 0 };
  for (const { r } of ds.items) {
    if (r.estado === "completa") completasN++;
    else parciales++;
    if (r.origen === "general") {
      if (r.estado === "completa") general.completas++;
      else general.parciales++;
      if (r.companyId === null) general.sinEmpresa++;
    }
    if (r.companyId === null) continue;
    if (r.estado === "completa") complete.set(r.companyId, (complete.get(r.companyId) ?? 0) + 1);
    else partial.add(r.companyId);
  }
  // un recordatorio sin invitación registrada también cuenta como invitada
  const invited = new Set(ds.invites.map((i) => i.companyId));
  const reminded = new Set(ds.invites.filter((i) => i.tipo === "recordatorio").map((i) => i.companyId));
  const porCanal: ChannelRow[] = [];
  for (const canal of CANALES) {
    const set = new Set(ds.invites.filter((i) => i.canal === canal).map((i) => i.companyId));
    if (!set.size) continue;
    let abrieron = 0;
    let respondieron = 0;
    let parcialesC = 0;
    for (const id of set) {
      if (opened.has(id)) abrieron++;
      if (complete.has(id)) respondieron++;
      else if (partial.has(id)) parcialesC++;
    }
    porCanal.push({ canal, label: CANAL_LABEL[canal], invitados: set.size, abrieron, parciales: parcialesC, respondieron, tasa: pct(respondieron, set.size) });
  }
  const invitedResponded = [...invited].filter((id) => complete.has(id)).length;
  return {
    invitados: invited.size,
    recordatorios: reminded.size,
    abrieron: opened.size,
    parciales,
    completas: completasN,
    empresasRespondieron: complete.size,
    tasa: invited.size ? pct(invitedResponded, invited.size) : null,
    porCanal,
    general,
    empresasVariasPersonas: [...complete.values()].filter((n) => n > 1).length,
  };
}

// ── qué valoran ──

export interface AttributeScore {
  id: string;
  label: string;
  corto: string;
  /** Veces elegido entre lo más / menos importante. */
  mas: number;
  menos: number;
  pctMas: number;
  pctMenos: number;
  /** pctMas − pctMenos (−100 a 100). */
  puntaje: number;
}

export interface ValueScores {
  /** Respuestas completas que eligieron lo más importante (la base de los porcentajes). */
  n: number;
  /** De mayor a menor puntaje (empate: más veces elegido, luego el orden de la configuración). */
  atributos: AttributeScore[];
}

export function valueScores(rows: (ValueSurveyResponse | ValorItem)[], cfg: ValorConfig): ValueScores {
  const base = completas(responsesOf(rows)).filter((r) => (r.answers.mas?.length ?? 0) > 0);
  const n = base.length;
  const mas = new Map<string, number>();
  const menos = new Map<string, number>();
  for (const r of base) {
    for (const id of new Set(r.answers.mas ?? [])) mas.set(id, (mas.get(id) ?? 0) + 1);
    for (const id of new Set(r.answers.menos ?? [])) menos.set(id, (menos.get(id) ?? 0) + 1);
  }
  const atributos = cfg.atributos.map((a, i) => {
    const m = mas.get(a.id) ?? 0;
    const l = menos.get(a.id) ?? 0;
    return { i, s: { id: a.id, label: a.label, corto: a.corto, mas: m, menos: l, pctMas: pct(m, n), pctMenos: pct(l, n), puntaje: pct(m - l, n) } };
  });
  atributos.sort((a, b) => b.s.puntaje - a.s.puntaje || b.s.mas - a.s.mas || a.i - b.i);
  return { n, atributos: atributos.map((x) => x.s) };
}

// ── importancia frente a desempeño ──

export type Zona = "fortaleza" | "urgente" | "no_invertir" | "indiferente";
export const ZONAS: { id: Zona; label: string; descripcion: string }[] = [
  { id: "fortaleza", label: "Fortaleza para comunicar", descripcion: "Importante y bien evaluado" },
  { id: "urgente", label: "Urgente mejorar", descripcion: "Importante y mal evaluado" },
  { id: "no_invertir", label: "No invertir más", descripcion: "Poco importante y bien evaluado" },
  { id: "indiferente", label: "Indiferente", descripcion: "Poco importante y mal evaluado" },
];
export const zonaLabel = (z: Zona): string => ZONAS.find((x) => x.id === z)!.label;

export function zonaDe(importancia: number, nota: number, cfg: ValorConfig): Zona {
  const importante = importancia >= cfg.resultados.corteImportancia;
  const bien = nota >= cfg.resultados.corteNota;
  return importante ? (bien ? "fortaleza" : "urgente") : bien ? "no_invertir" : "indiferente";
}

export interface AttributePerformance extends AttributeScore {
  /** Nota media 1–5 de quienes lo eligieron (null sin notas). */
  nota: number | null;
  notaN: number;
  /** null: menos de minSegmento notas (no se ubica en el cuadro). */
  zona: Zona | null;
}

export function importancePerformance(rows: (ValueSurveyResponse | ValorItem)[], cfg: ValorConfig): { n: number; atributos: AttributePerformance[] } {
  const scores = valueScores(rows, cfg);
  const sums = new Map<string, { s: number; n: number }>();
  for (const r of completas(responsesOf(rows))) {
    const elegidos = new Set(r.answers.mas ?? []);
    for (const [id, v] of Object.entries(r.answers.notas ?? {})) {
      if (!elegidos.has(id) || typeof v !== "number" || !Number.isFinite(v) || v < 1 || v > 5) continue;
      const acc = sums.get(id) ?? { s: 0, n: 0 };
      acc.s += v;
      acc.n++;
      sums.set(id, acc);
    }
  }
  const atributos = scores.atributos.map((a) => {
    const acc = sums.get(a.id);
    const nota = acc && acc.n ? acc.s / acc.n : null;
    const notaN = acc?.n ?? 0;
    const zona = nota !== null && sampleOk(notaN, cfg) ? zonaDe(a.puntaje, nota, cfg) : null;
    return { ...a, nota, notaN, zona };
  });
  return { n: scores.n, atributos };
}

// ── NPS ──

export interface NpsMotivo {
  responseId: number;
  nps: number;
  grupo: NpsGroup;
  texto: string;
}

export interface NpsResult {
  n: number;
  promotores: number;
  pasivos: number;
  detractores: number;
  /** null sin respuestas. */
  valor: number | null;
  /** Cuántas dieron cada nota 0..10. */
  distribucion: number[];
  /** "¿Por qué esa nota?" con texto, de la nota más baja a la más alta. */
  motivos: NpsMotivo[];
}

export function npsResult(rows: (ValueSurveyResponse | ValorItem)[]): NpsResult {
  const out: NpsResult = { n: 0, promotores: 0, pasivos: 0, detractores: 0, valor: null, distribucion: Array.from({ length: 11 }, () => 0), motivos: [] };
  for (const r of completas(responsesOf(rows))) {
    const v = r.answers.nps;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 10) continue;
    out.n++;
    out.distribucion[v]++;
    const g = npsGroup(v);
    if (g === "promotor") out.promotores++;
    else if (g === "pasivo") out.pasivos++;
    else out.detractores++;
    const t = r.answers.npsPorque?.trim();
    if (t) out.motivos.push({ responseId: r.id, nps: v, grupo: g, texto: t });
  }
  if (out.n) out.valor = pct(out.promotores - out.detractores, out.n);
  out.motivos.sort((a, b) => a.nps - b.nps || a.responseId - b.responseId);
  return out;
}

// ── preguntas de opción (5, 7, 8, cargo, cómo mide) ──

export interface ChoiceCount {
  id: string;
  label: string;
  n: number;
  /** Sobre quienes contestaron esa pregunta. */
  pct: number;
}

export interface ChoiceResult {
  /** Respuestas completas que contestaron la pregunta. */
  n: number;
  opciones: ChoiceCount[];
  /** Textos de "Otro". */
  otros: { responseId: number; texto: string }[];
}

type SingleKey = "cargo" | "primeraVez" | "participacion" | "mide";
const OTRO_KEY: Partial<Record<SingleKey | "masCompra", keyof ValueSurveyAnswers>> = { cargo: "cargoOtro", primeraVez: "primeraVezOtro", masCompra: "masCompraOtro" };

/**
 * Pregunta de una o varias opciones. `ordenar`: true = de más a menos elegida (empate: orden de la configuración); false =
 * en el orden de la configuración (la parte de la compra es una escala).
 */
export function choiceResult(rows: (ValueSurveyResponse | ValorItem)[], key: SingleKey | "masCompra", cfg: ValorConfig, opts: { ordenar?: boolean } = {}): ChoiceResult {
  const opciones = cfg.preguntas[key].opciones;
  const counts = new Map<string, number>();
  const otros: ChoiceResult["otros"] = [];
  let n = 0;
  for (const r of completas(responsesOf(rows))) {
    const raw = r.answers[key];
    const ids = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((x): x is string => typeof x === "string");
    if (!ids.length) continue;
    n++;
    for (const id of new Set(ids)) counts.set(id, (counts.get(id) ?? 0) + 1);
    const otroKey = OTRO_KEY[key];
    const t = otroKey ? r.answers[otroKey] : undefined;
    if (ids.includes("otro") && typeof t === "string" && t.trim()) otros.push({ responseId: r.id, texto: t.trim() });
  }
  const list = opciones.map((o, i) => ({ i, c: { id: o.id, label: o.label, n: counts.get(o.id) ?? 0, pct: pct(counts.get(o.id) ?? 0, n) } }));
  if (opts.ordenar ?? true) list.sort((a, b) => b.c.n - a.c.n || a.i - b.i);
  return { n, opciones: list.map((x) => x.c), otros };
}

/** Quienes nos dan menos de la mitad de su compra (pregunta 7). */
export const MENOS_DE_LA_MITAD = new Set(["menos_cuarto", "cuarto_mitad"]);

// ── competencia ──

export interface CompetitionRow {
  id: string;
  label: string;
  mejor: number;
  igual: number;
  peor: number;
  /** Respuestas que compararon esa fila. */
  n: number;
}

export interface Mention {
  nombre: string;
  veces: number;
}

export interface Competition {
  filas: CompetitionRow[];
  /** Respuestas completas que escribieron a quién más le compran. */
  conTexto: number;
  marcas: Mention[];
  proveedores: Mention[];
}

function mentions(map: Map<string, { nombre: string; veces: number }>): Mention[] {
  return [...map.values()].sort((a, b) => b.veces - a.veces || a.nombre.localeCompare(b.nombre, "es"));
}

export function competition(rows: (ValueSurveyResponse | ValorItem)[], cfg: ValorConfig): Competition {
  const filas = cfg.preguntas.competencia.filas.map((f) => ({ id: f.id, label: f.label, mejor: 0, igual: 0, peor: 0, n: 0 }));
  const marcas = new Map<string, { nombre: string; veces: number }>();
  const proveedores = new Map<string, { nombre: string; veces: number }>();
  let conTexto = 0;
  for (const r of completas(responsesOf(rows))) {
    const cmp = r.answers.comparacion ?? {};
    for (const f of filas) {
      const v = cmp[f.id];
      if (v === "mejor" || v === "igual" || v === "peor") {
        f[v]++;
        f.n++;
      }
    }
    const text = r.answers.competidores?.trim();
    if (!text) continue;
    conTexto++;
    const parsed = parseCompetitors(text);
    for (const m of parsed.marcas) {
      const e = marcas.get(m) ?? { nombre: m, veces: 0 };
      e.veces++;
      marcas.set(m, e);
    }
    for (const p of parsed.proveedores) {
      const e = proveedores.get(p.key) ?? { nombre: p.nombre, veces: 0 };
      e.veces++;
      proveedores.set(p.key, e);
    }
  }
  return { filas, conTexto, marcas: mentions(marcas), proveedores: mentions(proveedores) };
}

// ── por segmento ──

export interface SegmentRow {
  value: string;
  label: string;
  /** Respuestas completas del segmento. */
  n: number;
  suficiente: boolean;
  nps: number | null;
  /** El atributo de mayor puntaje del segmento. */
  top: AttributeScore | null;
  /** El atributo mejor evaluado entre los importantes (con notas suficientes). */
  fortaleza: AttributePerformance | null;
}

export function segmentBreakdown(items: ValorItem[], dim: SegmentDim, cfg: ValorConfig, users: Pick<PortalUser, "id" | "nombre">[]): SegmentRow[] {
  return segmentOptions(items, dim, { cfg, users }).map((o) => {
    const sub = items.filter((it) => segmentValue(it, dim) === o.value);
    const n = completas(sub.map((x) => x.r)).length;
    const suficiente = sampleOk(n, cfg);
    if (!suficiente) return { value: o.value, label: o.label, n, suficiente, nps: null, top: null, fortaleza: null };
    const ip = importancePerformance(sub, cfg);
    const fortaleza = ip.atributos.filter((a) => a.zona === "fortaleza").sort((a, b) => (b.nota ?? 0) - (a.nota ?? 0) || b.puntaje - a.puntaje)[0] ?? null;
    return { value: o.value, label: o.label, n, suficiente, nps: npsResult(sub).valor, top: ip.atributos[0] ?? null, fortaleza };
  });
}

// ── todo junto ──

export interface ValorResults {
  /** Respuestas completas en el conjunto (con el segmento aplicado). */
  n: number;
  suficiente: boolean;
  scores: ValueScores;
  desempeno: { n: number; atributos: AttributePerformance[] };
  nps: NpsResult;
  primeraVez: ChoiceResult;
  participacion: ChoiceResult;
  masCompra: ChoiceResult;
  cargo: ChoiceResult;
  mide: ChoiceResult;
  competencia: Competition;
}

export function computeValorResults(items: ValorItem[], cfg: ValorConfig): ValorResults {
  const n = completas(items.map((x) => x.r)).length;
  return {
    n,
    suficiente: sampleOk(n, cfg),
    scores: valueScores(items, cfg),
    desempeno: importancePerformance(items, cfg),
    nps: npsResult(items),
    primeraVez: choiceResult(items, "primeraVez", cfg),
    participacion: choiceResult(items, "participacion", cfg, { ordenar: false }),
    masCompra: choiceResult(items, "masCompra", cfg),
    cargo: choiceResult(items, "cargo", cfg, { ordenar: false }),
    mide: choiceResult(items, "mide", cfg, { ordenar: false }),
    competencia: competition(items, cfg),
  };
}
