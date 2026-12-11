/**
 * Corrida M — piezas puras que comparten los dos stores (JSON y Postgres) para el modelo del vehículo: mismas reglas, mismo
 * orden, misma salida.
 */
import type { ModelSuggestion } from "../store/types";
import { canonicalTyre } from "./keys";

/** Alternativas canónicas, sin repetir y sin la de equipo original. */
export function altList(list: readonly string[] | null | undefined, oe: string): string[] {
  const out: string[] = [];
  for (const a of list ?? []) {
    const c = canonicalTyre(a);
    if (c && c !== oe && !out.includes(c)) out.push(c);
  }
  return out;
}

/** Sugerencias: la forma escrita más usada de cada modelo; por marca, de más a menos vehículos, luego por nombre. */
export function modelSuggestionList(entries: { marcaKey: string; forms: Map<string, number>; vehiculos: number }[]): ModelSuggestion[] {
  return entries
    .map((e) => ({ marcaKey: e.marcaKey, modelo: [...e.forms].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0], vehiculos: e.vehiculos }))
    .sort((a, b) => a.marcaKey.localeCompare(b.marcaKey) || b.vehiculos - a.vehiculos || a.modelo.localeCompare(b.modelo));
}
