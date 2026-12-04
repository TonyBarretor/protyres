/**
 * Corrida N — "En sus palabras": respuestas abiertas de la encuesta de valor (pregunta 9 "¿por qué esa nota?", pregunta
 * 10 "¿qué extrañaría?" y los "Otro" de cargo, pregunta 5 y pregunta 8), con empresa y cargo, y su agrupado por temas.
 *
 * Aquí, sin modelo: las respuestas, la clave del agrupado y la lectura de lo guardado. La llamada al modelo ("Agrupar por
 * temas") está aparte (survey-themes.ts, junto al cliente del modelo): nada de la encuesta importa el modelo (regla de la corrida C3,
 * off-topic.test.ts); solo la acción del portal que lo pide.
 */
import { createHash } from "node:crypto";
import type { PortalStore } from "../../store/types";
import { opcionLabel, type ValorConfig } from "./config";
import type { ValorItem } from "./dataset";

export type OpenSource = "nps_porque" | "extranaria" | "cargoOtro" | "primeraVezOtro" | "masCompraOtro";

export const OPEN_SOURCE_LABEL: Record<OpenSource, string> = {
  nps_porque: "Por qué esa nota",
  extranaria: "Qué extrañaría",
  cargoOtro: "Cargo (otro)",
  primeraVezOtro: "Por qué nos compró (otro)",
  masCompraOtro: "Para comprarnos más (otro)",
};

export interface OpenAnswer {
  /** `${responseId}:${fuente}` (estable). */
  id: string;
  responseId: number;
  fuente: OpenSource;
  texto: string;
  companyId: number | null;
  /** Razón social; en el enlace general sin empresa, lo que escribió. */
  empresa: string;
  cargo: string;
  nps: number | null;
}

export function empresaDe(item: ValorItem): string {
  if (item.company) return item.company.razonSocial;
  const t = item.r.empresaTexto?.trim();
  return t ? `${t} (sin enlazar)` : "Sin empresa";
}

export function cargoDe(item: ValorItem, cfg: ValorConfig): string {
  const a = item.r.answers;
  if (!a.cargo) return "Cargo sin indicar";
  if (a.cargo === "otro" && a.cargoOtro?.trim()) return a.cargoOtro.trim();
  return opcionLabel("cargo", a.cargo, cfg);
}

/** Todas las respuestas abiertas con texto (parciales incluidas), las más recientes primero. */
export function openAnswers(items: ValorItem[], cfg: ValorConfig): OpenAnswer[] {
  const out: OpenAnswer[] = [];
  for (const it of items) {
    const a = it.r.answers;
    const add = (fuente: OpenSource, raw: string | undefined, when = true) => {
      const texto = raw?.trim();
      if (!texto || !when) return;
      out.push({ id: `${it.r.id}:${fuente}`, responseId: it.r.id, fuente, texto, companyId: it.r.companyId, empresa: empresaDe(it), cargo: cargoDe(it, cfg), nps: typeof a.nps === "number" ? a.nps : null });
    };
    add("nps_porque", a.npsPorque);
    add("extranaria", a.extranaria);
    add("primeraVezOtro", a.primeraVezOtro, a.primeraVez === "otro");
    add("masCompraOtro", a.masCompraOtro, !!a.masCompra?.includes("otro"));
    add("cargoOtro", a.cargoOtro, a.cargo === "otro");
  }
  return out;
}

// ── temas ──

export interface ValueTheme {
  nombre: string;
  resumen: string;
  /** ids de OpenAnswer. */
  ids: string[];
}

export interface ValueThemes {
  temas: ValueTheme[];
  /** Respuestas que el modelo no puso en ningún tema. */
  sinTema: string[];
  total: number;
  modelo: string;
}

export const THEMES_PURPOSE = "encuesta_temas";
export const MAX_THEMES = 8;

/** Clave del agrupado: depende de qué respuestas se agrupan (ids y textos), no del orden. */
export function themesKey(answers: Pick<OpenAnswer, "id" | "texto">[]): string {
  const rows = answers.map((a) => [a.id, a.texto]).sort((x, y) => (x[0]! < y[0]! ? -1 : x[0]! > y[0]! ? 1 : 0));
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

/** Lo guardado, validado (null si no es un agrupado). */
export function parseSavedThemes(data: Record<string, unknown> | null | undefined): ValueThemes | null {
  if (!data || !Array.isArray(data.temas)) return null;
  const temas = (data.temas as unknown[])
    .filter((t): t is ValueTheme => !!t && typeof t === "object" && typeof (t as ValueTheme).nombre === "string" && Array.isArray((t as ValueTheme).ids))
    .map((t) => ({ nombre: t.nombre, resumen: typeof t.resumen === "string" ? t.resumen : "", ids: t.ids.filter((x) => typeof x === "string") }));
  const sinTema = Array.isArray(data.sinTema) ? (data.sinTema as unknown[]).filter((x): x is string => typeof x === "string") : [];
  return { temas, sinTema, total: typeof data.total === "number" ? data.total : 0, modelo: typeof data.modelo === "string" ? data.modelo : "" };
}

export async function loadSavedThemes(store: Pick<PortalStore, "getValueThemes">, answers: OpenAnswer[]): Promise<{ themes: ValueThemes; createdAt: Date } | null> {
  if (!answers.length) return null;
  const entry = await store.getValueThemes(themesKey(answers));
  const themes = parseSavedThemes(entry?.data);
  return entry && themes ? { themes, createdAt: entry.createdAt } : null;
}
