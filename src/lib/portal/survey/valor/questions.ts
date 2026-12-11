/**
 * Corrida N — pasos de la encuesta de valor y validación EN SERVIDOR de cada uno (no se confía en el navegador).
 *
 *   0       identificar la empresa (solo enlace general): "RUC o razón social"
 *   1–10    las diez preguntas (config/encuesta-valor.json); solo la 2 (mas) y la 9 (nps) son obligatorias
 *   11      cierre: cómo mide el rendimiento e inspección gratuita (opcionales); al enviarlo la respuesta queda completa
 *
 * Cada paso: FormData -> patch de ValueSurveyAnswers (las claves del paso que no vinieron van en null: se borran, así
 * volver atrás y cambiar una respuesta no deja restos) o errores. Ids desconocidos se rechazan; los textos se recortan a
 * limites.maxTextoCorto y quedan en una línea. Puro: lo usan service.ts, la server action y las pruebas.
 */
import { randomInt } from "node:crypto";
import type { ValueSurveyAnswers } from "../../store/types";
import { ATENCION_ERROR_TEXT, parseAtencion } from "../atencion";
import { loadValorConfig, type ValorConfig } from "./config";

export const PASO_EMPRESA = 0;
export const PASO_PRIMERO = 1;
/** Última pregunta numerada (la 10). */
export const PASO_ULTIMA_PREGUNTA = 10;
export const PASO_CIERRE = 11;
/** Preguntas obligatorias: sin ellas no se puede completar. */
export const PASOS_OBLIGATORIOS = [2, 9] as const;

export type ValorAnswerKey = keyof ValueSurveyAnswers;

/** Claves de ValueSurveyAnswers que guarda cada paso (orden lo fija el servicio al empezar). */
export const STEP_FIELDS: Record<number, ValorAnswerKey[]> = {
  1: ["cargo", "cargoOtro"],
  2: ["mas"],
  3: ["menos"],
  4: ["notas"],
  5: ["primeraVez", "primeraVezOtro"],
  6: ["competidores", "comparacion"],
  7: ["participacion"],
  8: ["masCompra", "masCompraOtro"],
  9: ["nps", "npsPorque"],
  10: ["extranaria"],
  11: ["mide", "inspeccion", "inspeccionNombre", "inspeccionCelular", "inspeccionHorario", "atencion", "atencionDestaca", "atencionMejorar", "atencionComentario"],
};

export function isValorStep(n: number): boolean {
  return Number.isInteger(n) && n >= PASO_PRIMERO && n <= PASO_CIERRE;
}

export function isOptionalStep(step: number): boolean {
  return !(PASOS_OBLIGATORIOS as readonly number[]).includes(step);
}

/**
 * Casillas que se miran como mucho en una pregunta de varias opciones (hay 12 atributos): más que esto es un formulario
 * armado a mano y se rechaza sin mirar el contenido.
 */
export const MAX_CHECKS_RAW = 24;
/** Tope del formulario entero de un paso (además del Content-Length que mira el proxy): campos y caracteres. */
export const MAX_VALOR_FIELDS = 40;
export function maxValorChars(cfg: ValorConfig = loadValorConfig()): number {
  return cfg.limites.maxTextoCorto * 20;
}

export type ValorFieldError =
  | "cargo"
  | "mas_cantidad"
  | "mas_desconocido"
  | "menos_max"
  | "menos_desconocido"
  | "menos_repetido"
  | "notas"
  | "primeraVez"
  | "comparacion"
  | "participacion"
  | "masCompra_max"
  | "masCompra_desconocido"
  | "nps"
  | "mide"
  | "inspeccion"
  | "inspeccion_celular"
  | "empresa"
  | "tamano"
  | "limite"
  | "atencion"
  | "atencion_max";

export const VALOR_ERROR_TEXT: Record<ValorFieldError, string> = {
  cargo: "Elija una de las opciones de cargo.",
  mas_cantidad: "Elija exactamente 3 opciones.",
  mas_desconocido: "Elija solo opciones de la lista.",
  menos_max: "Elija como máximo 2 opciones.",
  menos_desconocido: "Elija solo opciones de la lista.",
  menos_repetido: "No puede elegir aquí algo que eligió como lo más importante.",
  notas: "Califique con una nota del 1 al 5.",
  primeraVez: "Elija una de las opciones.",
  comparacion: "Elija Mejor, Igual o Peor en cada fila.",
  participacion: "Elija una de las opciones.",
  masCompra_max: "Elija como máximo 2 opciones.",
  masCompra_desconocido: "Elija solo opciones de la lista.",
  nps: "Elija una nota del 0 al 10.",
  mide: "Elija una de las opciones.",
  inspeccion: "Elija Sí o No.",
  inspeccion_celular: "Escriba un celular válido para coordinar la inspección (9 dígitos).",
  empresa: "Escriba el RUC o la razón social de su empresa.",
  atencion: ATENCION_ERROR_TEXT.atencion,
  atencion_max: ATENCION_ERROR_TEXT.atencion_max,
  tamano: "La respuesta es demasiado larga. Acórtela y vuelva a enviarla.",
  limite: "Recibimos demasiados intentos desde esta conexión o con este enlace. Espere unos minutos y vuelva a intentarlo: sus respuestas ya guardadas no se pierden.",
};

export function isValorFieldError(v: string): v is ValorFieldError {
  return v in VALOR_ERROR_TEXT;
}

/** Lo mínimo de FormData que se usa (FormData real o uno armado en pruebas). */
export interface ValorFormLike {
  get(name: string): FormDataEntryValue | null;
  getAll(name: string): FormDataEntryValue[];
  keys(): Iterable<string>;
}

export type ValorPatch = { [K in ValorAnswerKey]?: ValueSurveyAnswers[K] | null };

export type ParsedStep = { ok: true; patch: ValorPatch } | { ok: false; errors: ValorFieldError[] };

/** Texto de una línea: sin saltos ni espacios repetidos, recortado a `max`. "" si no vino. */
export function shortText(v: FormDataEntryValue | null | undefined, max: number): string {
  if (typeof v !== "string") return "";
  return v.replace(/\s+/g, " ").trim().slice(0, max).trim();
}

function oneOf(v: FormDataEntryValue | null, ids: Set<string>): { value: string | null; bad: boolean } {
  if (v === null || (typeof v === "string" && v.trim() === "")) return { value: null, bad: false };
  if (typeof v !== "string" || !ids.has(v.trim())) return { value: null, bad: true };
  return { value: v.trim(), bad: false };
}

function intIn(v: FormDataEntryValue | null, min: number, max: number): number | null {
  if (typeof v !== "string" || !/^\d{1,2}$/.test(v.trim())) return null;
  const n = Number(v.trim());
  return n >= min && n <= max ? n : null;
}

/** Casillas: ids únicos (repetidos cuentan una vez); `raw` = cuántas llegaron; `unknown` si alguna no es de la lista. */
function checks(f: ValorFormLike, name: string, ids: Set<string>): { list: string[]; raw: number; unknown: boolean } {
  const all = f.getAll(name);
  const vals = all.map((v) => (typeof v === "string" ? v.trim() : "\u0000")).filter((v) => v !== "");
  const list = [...new Set(vals)];
  return { list, raw: all.length, unknown: list.some((v) => !ids.has(v)) };
}

const ids = (list: { id: string }[]) => new Set(list.map((o) => o.id));
const orNull = <T>(v: T | null | undefined | "", empty = false): T | null => (v === undefined || v === null || v === "" || empty ? null : (v as T));

/** Celular peruano: 9 dígitos que empiezan con 9 (se aceptan espacios, guiones y el 51 o +51 delante). */
export function normCelular(v: string): string | null {
  const d = v.replace(/[\s\-().]/g, "").replace(/^\+?51(?=9\d{8}$)/, "");
  return /^9\d{8}$/.test(d) ? d : null;
}

/**
 * Valida un paso. `answers` = lo guardado hasta ahora (la 3 y la 4 dependen de la 2). La 2 y la 9 son obligatorias; en
 * las demás, no responder es válido (la clave se borra).
 */
export function parseValorStep(step: number, f: ValorFormLike, answers: ValueSurveyAnswers, cfg: ValorConfig = loadValorConfig()): ParsedStep {
  const max = cfg.limites.maxTextoCorto;
  const P = cfg.preguntas;
  const attrIds = ids(cfg.atributos);
  const errors: ValorFieldError[] = [];
  const patch: ValorPatch = {};
  switch (step) {
    case 1: {
      const c = oneOf(f.get("cargo"), ids(P.cargo.opciones));
      if (c.bad) errors.push("cargo");
      patch.cargo = c.value;
      const otro = shortText(f.get("cargoOtro"), max);
      patch.cargoOtro = c.value === "otro" ? orNull(otro) : null;
      break;
    }
    case 2: {
      const m = checks(f, "mas", attrIds);
      if (m.raw > MAX_CHECKS_RAW || m.unknown) errors.push("mas_desconocido");
      else if (m.list.length !== P.mas.elegir) errors.push("mas_cantidad");
      if (errors.length) break;
      patch.mas = m.list;
      // cambiar la 2 no deja en la 3 un atributo que ahora es de los más importantes, ni notas de los que ya no lo son
      const menos = (answers.menos ?? []).filter((x) => !m.list.includes(x));
      if (answers.menos && menos.length !== answers.menos.length) patch.menos = orNull(menos, menos.length === 0);
      if (answers.notas) {
        const notas = Object.fromEntries(Object.entries(answers.notas).filter(([k]) => m.list.includes(k)));
        if (Object.keys(notas).length !== Object.keys(answers.notas).length) patch.notas = Object.keys(notas).length ? notas : null;
      }
      break;
    }
    case 3: {
      const m = checks(f, "menos", attrIds);
      const mas = new Set(answers.mas ?? []);
      if (m.raw > MAX_CHECKS_RAW || m.unknown) errors.push("menos_desconocido");
      else if (m.list.some((x) => mas.has(x))) errors.push("menos_repetido");
      else if (m.list.length > P.menos.elegir) errors.push("menos_max");
      patch.menos = orNull(m.list, m.list.length === 0);
      break;
    }
    case 4: {
      const mas = new Set(answers.mas ?? []);
      const notas: Record<string, number> = {};
      for (const k of new Set(f.keys())) {
        if (!k.startsWith("nota_")) continue;
        const attr = k.slice(5);
        const v = f.get(k);
        if (v === null || v === "") continue;
        // nota de un atributo que no eligió en la 2 (o que no existe): formulario armado a mano
        if (!mas.has(attr)) {
          errors.push("notas");
          break;
        }
        const n = intIn(v, 1, 5);
        if (n === null) {
          errors.push("notas");
          break;
        }
        notas[attr] = n;
      }
      patch.notas = Object.keys(notas).length ? notas : null;
      break;
    }
    case 5: {
      const c = oneOf(f.get("primeraVez"), ids(P.primeraVez.opciones));
      if (c.bad) errors.push("primeraVez");
      patch.primeraVez = c.value;
      const otro = shortText(f.get("primeraVezOtro"), max);
      patch.primeraVezOtro = c.value === "otro" ? orNull(otro) : null;
      break;
    }
    case 6: {
      patch.competidores = orNull(shortText(f.get("competidores"), max));
      const filas = ids(P.competencia.filas);
      const valores = ids(P.competencia.valores);
      const comp: Record<string, string> = {};
      for (const k of new Set(f.keys())) {
        if (!k.startsWith("comp_")) continue;
        const fila = k.slice(5);
        const v = f.get(k);
        if (v === null || v === "") continue;
        if (!filas.has(fila) || typeof v !== "string" || !valores.has(v)) {
          errors.push("comparacion");
          break;
        }
        comp[fila] = v;
      }
      patch.comparacion = Object.keys(comp).length ? comp : null;
      break;
    }
    case 7: {
      const c = oneOf(f.get("participacion"), ids(P.participacion.opciones));
      if (c.bad) errors.push("participacion");
      patch.participacion = c.value;
      break;
    }
    case 8: {
      const m = checks(f, "masCompra", ids(P.masCompra.opciones));
      if (m.raw > MAX_CHECKS_RAW || m.unknown) errors.push("masCompra_desconocido");
      else if (m.list.length > P.masCompra.elegir) errors.push("masCompra_max");
      patch.masCompra = orNull(m.list, m.list.length === 0);
      const otro = shortText(f.get("masCompraOtro"), max);
      patch.masCompraOtro = m.list.includes("otro") ? orNull(otro) : null;
      break;
    }
    case 9: {
      const n = intIn(f.get("nps"), 0, 10);
      if (n === null) errors.push("nps");
      patch.nps = n;
      patch.npsPorque = orNull(shortText(f.get("npsPorque"), max));
      break;
    }
    case 10: {
      patch.extranaria = orNull(shortText(f.get("extranaria"), max));
      break;
    }
    case 11: {
      const m = oneOf(f.get("mide"), ids(P.mide.opciones));
      if (m.bad) errors.push("mide");
      patch.mide = m.value;
      const i = oneOf(f.get("inspeccion"), ids(P.inspeccion.opciones));
      if (i.bad) errors.push("inspeccion");
      patch.inspeccion = i.value;
      if (i.value === "si") {
        patch.inspeccionNombre = orNull(shortText(f.get("inspeccionNombre"), max));
        const cel = shortText(f.get("inspeccionCelular"), 40);
        const norm = normCelular(cel);
        if (!norm) errors.push("inspeccion_celular");
        patch.inspeccionCelular = norm;
        patch.inspeccionHorario = orNull(shortText(f.get("inspeccionHorario"), max));
      } else {
        patch.inspeccionNombre = null;
        patch.inspeccionCelular = null;
        patch.inspeccionHorario = null;
      }
      // corrida M: atención del asesor comercial, opcional (sin campo = no se toca lo guardado)
      if (f.get("atencion") !== null) {
        const at = parseAtencion(f);
        if (!at.ok) errors.push(...at.errors);
        else {
          patch.atencion = at.value.atencion;
          patch.atencionDestaca = orNull(at.value.destaca, at.value.destaca.length === 0);
          patch.atencionMejorar = orNull(at.value.mejorar, at.value.mejorar.length === 0);
          patch.atencionComentario = at.value.comentario;
        }
      }
      break;
    }
    default:
      throw new Error(`parseValorStep: paso ${step} no existe`);
  }
  if (errors.length) return { ok: false, errors: [...new Set(errors)] };
  return { ok: true, patch };
}

/** Paso 0 del enlace general: lo que escribió (una línea, hasta limites.maxEmpresaTexto) o error si está vacío. */
export function parseEmpresaTexto(f: Pick<ValorFormLike, "get">, cfg: ValorConfig = loadValorConfig()): { ok: true; texto: string } | { ok: false; errors: ValorFieldError[] } {
  const t = shortText(f.get("empresa"), cfg.limites.maxEmpresaTexto);
  return t.length >= 2 ? { ok: true, texto: t } : { ok: false, errors: ["empresa"] };
}

/**
 * true si el formulario no puede ser un paso real: más de MAX_VALOR_FIELDS campos, más de maxValorChars caracteres en total
 * o algún archivo. La server action lo rechaza antes de abrir la encuesta (misma idea que surveyFormTooLarge).
 */
export function valorFormTooLarge(form: Iterable<[string, FormDataEntryValue]>, cfg: ValorConfig = loadValorConfig()): boolean {
  const maxChars = maxValorChars(cfg);
  let fields = 0;
  let chars = 0;
  for (const [k, v] of form) {
    if (typeof v !== "string") return true;
    fields++;
    chars += k.length + v.length;
    if (fields > MAX_VALOR_FIELDS || chars > maxChars) return true;
  }
  return false;
}

/** Orden aleatorio de los atributos (Fisher–Yates con crypto) para un respondiente; se fija al empezar (answers.orden). */
export function shuffledOrder(cfg: ValorConfig = loadValorConfig(), rnd: (n: number) => number = randomInt): string[] {
  const out = cfg.atributos.map((a) => a.id);
  for (let i = out.length - 1; i > 0; i--) {
    const j = rnd(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * Atributos en el orden de este respondiente: los de `orden` que siguen existiendo y, al final, los que se agregaron a la
 * configuración después de que empezó.
 */
export function orderedAttributes(answers: ValueSurveyAnswers, cfg: ValorConfig = loadValorConfig()): ValorConfig["atributos"] {
  const byId = new Map(cfg.atributos.map((a) => [a.id, a]));
  const seen = new Set<string>();
  const out: ValorConfig["atributos"] = [];
  for (const id of answers.orden ?? []) {
    const a = byId.get(id);
    if (a && !seen.has(id)) {
      out.push(a);
      seen.add(id);
    }
  }
  for (const a of cfg.atributos) if (!seen.has(a.id)) out.push(a);
  return out;
}

/** Primera obligatoria sin responder (2 o 9), o null. */
export function missingRequired(answers: ValueSurveyAnswers, cfg: ValorConfig = loadValorConfig()): 2 | 9 | null {
  if (!answers.mas || answers.mas.length !== cfg.preguntas.mas.elegir) return 2;
  if (typeof answers.nps !== "number") return 9;
  return null;
}

/**
 * Paso al retomar: el siguiente al último guardado (las opcionales que saltó cuentan como pasadas); si le falta una
 * obligatoria anterior, esa.
 */
export function resumeStep(r: { paso: number; answers: ValueSurveyAnswers }, cfg: ValorConfig = loadValorConfig()): number {
  const next = Math.min(Math.max(r.paso + 1, PASO_PRIMERO), PASO_CIERRE);
  const miss = missingRequired(r.answers, cfg);
  return miss !== null && miss < next ? miss : next;
}

/** El paso pedido en la URL, si se puede mostrar (no se salta adelante ni a la 3/4 sin la 2); si no, el de retomar. */
export function allowedStep(requested: number | null, r: { paso: number; answers: ValueSurveyAnswers }, cfg: ValorConfig = loadValorConfig()): number {
  const resume = resumeStep(r, cfg);
  if (requested === null || !isValorStep(requested)) return resume;
  const reach = Math.max(resume, Math.min(r.paso + 1, PASO_CIERRE));
  if (requested > reach) return resume;
  if ((requested === 3 || requested === 4) && missingRequired(r.answers, cfg) === 2) return 2;
  return requested;
}

/** "Pregunta 3 de 10" / "Para terminar" y el porcentaje de la barra de avance. */
export function stepProgress(step: number): { label: string; pct: number } {
  if (step >= PASO_CIERRE) return { label: "Para terminar", pct: 100 };
  const n = Math.max(PASO_PRIMERO, step);
  return { label: `Pregunta ${n} de ${PASO_ULTIMA_PREGUNTA}`, pct: Math.round(((n - 1) / PASO_ULTIMA_PREGUNTA) * 100) };
}
