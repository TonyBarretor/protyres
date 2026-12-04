/**
 * Corrida N — "Agrupar por temas" las respuestas abiertas de la encuesta de valor con el modelo ya integrado
 * (structuredCall, medido y con los topes diarios de guard/usage.ts, propósito "encuesta_temas"; LLM_DISABLED=1 o sin
 * ANTHROPIC_API_KEY = sin modelo). Fuera de src/lib/portal/survey a propósito: la encuesta (lógica y página pública) no
 * importa el modelo; solo la acción del portal que el usuario pulsa.
 *
 * NO se llama en cada carga de la página: solo al pulsar el botón; el resultado se guarda (value_survey_themes) con una
 * clave que sale de las respuestas agrupadas (sha256 de ids y textos). La página muestra lo guardado si la clave coincide;
 * si llegaron respuestas nuevas la clave cambia y se ofrece volver a agrupar. Sin modelo (o si falla), lista simple.
 * El texto de los clientes va al modelo como DATO (data-block.ts): numerado, dentro de <respuestas>, sin empresas.
 */
import { llmAvailable, llmModel, structuredCall } from "./client";
import { dataBlock, dataName, dataRule } from "./data-block";
import { runWithUsage, UsageCapExceeded, type UsageSink } from "../guard/usage";
import type { PortalStore } from "../portal/store/types";
import { MAX_THEMES, parseSavedThemes, themesKey, THEMES_PURPOSE, type OpenAnswer, type ValueTheme, type ValueThemes } from "../portal/survey/valor/themes";

const MAX_ANSWERS = 400;
const MIN_ANSWERS = 3;

const SYSTEM = [
  "Eres analista de una encuesta a clientes de 360 Tyres, un importador y distribuidor de llantas para flotas en Perú.",
  "Recibes respuestas abiertas numeradas de clientes. Agrúpalas en temas (como máximo " + MAX_THEMES + "), de más a menos respuestas.",
  "Cada tema: un nombre corto en español (2 a 5 palabras, sin nombres de empresas ni de personas), un resumen de una línea en lenguaje llano y los números de las respuestas que entran en él.",
  "Cada respuesta va en un solo tema; si una no encaja en ninguno, déjala fuera. No inventes respuestas ni números.",
  dataRule(["respuestas"]),
].join("\n");

const SCHEMA = {
  type: "object",
  properties: {
    temas: {
      type: "array",
      maxItems: MAX_THEMES,
      items: {
        type: "object",
        properties: {
          nombre: { type: "string", description: "2 a 5 palabras" },
          resumen: { type: "string", description: "una línea" },
          respuestas: { type: "array", items: { type: "integer" }, description: "números de las respuestas de este tema" },
        },
        required: ["nombre", "respuestas"],
      },
    },
  },
  required: ["temas"],
};

/** Valida lo que devolvió el modelo: números existentes, cada respuesta en un solo tema, nombres cortos, temas no vacíos. */
export function validateThemes(raw: unknown, answers: Pick<OpenAnswer, "id">[], modelo: string): ValueThemes {
  const used = new Set<number>();
  const temas: ValueTheme[] = [];
  const list = raw && typeof raw === "object" && Array.isArray((raw as { temas?: unknown }).temas) ? ((raw as { temas: unknown[] }).temas as unknown[]) : [];
  for (const t of list) {
    if (temas.length >= MAX_THEMES || !t || typeof t !== "object") continue;
    const o = t as { nombre?: unknown; resumen?: unknown; respuestas?: unknown };
    const nombre = dataName(typeof o.nombre === "string" ? o.nombre : "", 60);
    if (!nombre) continue;
    const ids: string[] = [];
    for (const n of Array.isArray(o.respuestas) ? o.respuestas : []) {
      const i = typeof n === "number" ? n : Number(n);
      if (!Number.isInteger(i) || i < 1 || i > answers.length || used.has(i)) continue;
      used.add(i);
      ids.push(answers[i - 1]!.id);
    }
    if (!ids.length) continue;
    temas.push({ nombre, resumen: dataName(typeof o.resumen === "string" ? o.resumen : "", 200), ids });
  }
  temas.sort((a, b) => b.ids.length - a.ids.length);
  const sinTema = answers.filter((_, i) => !used.has(i + 1)).map((a) => a.id);
  return { temas, sinTema, total: answers.length, modelo };
}

export type GroupThemesResult =
  | { ok: true; themes: ValueThemes; cached: boolean }
  | { ok: false; reason: "pocas" | "sin_modelo" | "tope" | "error"; message: string };

/**
 * "Agrupar por temas": usa lo guardado si la clave coincide (sin llamar al modelo); si no, llama al modelo una vez y lo
 * guarda. `usage`: quién provoca el gasto (teléfono del usuario) y dónde se registra (los topes diarios cuentan).
 */
export async function groupThemes(
  store: Pick<PortalStore, "getValueThemes" | "saveValueThemes">,
  answers: OpenAnswer[],
  opts: { userId?: number | null; now?: Date; usage?: { phone: string; sink?: UsageSink | null; log?: (m: string) => void }; force?: boolean } = {},
): Promise<GroupThemesResult> {
  if (answers.length < MIN_ANSWERS) return { ok: false, reason: "pocas", message: `Hay ${answers.length} respuesta${answers.length === 1 ? "" : "s"} abierta${answers.length === 1 ? "" : "s"}: no hace falta agrupar.` };
  const key = themesKey(answers);
  if (!opts.force) {
    const saved = parseSavedThemes((await store.getValueThemes(key))?.data);
    if (saved) return { ok: true, themes: saved, cached: true };
  }
  if (!llmAvailable()) return { ok: false, reason: "sin_modelo", message: "El modelo de lenguaje no está disponible: queda la lista simple." };
  const sample = answers.slice(0, MAX_ANSWERS);
  const lines = sample.map((a, i) => `${i + 1}. ${a.texto.replace(/\s+/g, " ").slice(0, 300)}`).join("\n");
  const call = () =>
    structuredCall<unknown>({
      purpose: THEMES_PURPOSE,
      system: SYSTEM,
      content: [{ type: "text", text: dataBlock("respuestas", lines) }],
      toolName: "agrupar_temas",
      toolDescription: "Devuelve los temas de las respuestas con los números de las respuestas de cada uno.",
      inputSchema: SCHEMA,
    });
  let raw: unknown;
  try {
    raw = opts.usage ? await runWithUsage({ phone: opts.usage.phone, sink: opts.usage.sink ?? undefined, notices: new Set(), log: opts.usage.log }, call) : await call();
  } catch (err) {
    if (err instanceof UsageCapExceeded) return { ok: false, reason: "tope", message: `Hoy se alcanzó el tope de uso del modelo (${err.message}): queda la lista simple.` };
    return { ok: false, reason: "error", message: `No pude agrupar por temas (${(err as Error).message}): queda la lista simple.` };
  }
  if (raw === null) return { ok: false, reason: "sin_modelo", message: "El modelo no está disponible: queda la lista simple." };
  const themes = validateThemes(raw, sample, llmModel());
  if (answers.length > sample.length) themes.sinTema.push(...answers.slice(sample.length).map((a) => a.id));
  themes.total = answers.length;
  if (!themes.temas.length) return { ok: false, reason: "error", message: "El modelo no devolvió temas: queda la lista simple." };
  await store.saveValueThemes({ key, data: themes as unknown as Record<string, unknown>, createdBy: opts.userId ?? null, at: opts.now });
  return { ok: true, themes, cached: false };
}
