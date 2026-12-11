/**
 * Corrida M (sección 12) — claves para comparar placa, marca y modelo, y la medida que vale para un vehículo. Puro; lo usan
 * los dos stores (JSON y Postgres guardan las claves ya calculadas) y la lógica del asistente.
 */
import { parseTyreSize } from "../../tyre/spec";
import type { Confianza } from "../store/types";

/** "abc-123" -> "ABC123" (como el índice fleet_vehicles_placa_key_idx). */
export function placaKey(p: string | null | undefined): string {
  return (p ?? "").toUpperCase().replace(/[\s-]+/g, "");
}

/** Placa para mostrar: "ABC123" -> "ABC-123" (seis caracteres); otra forma, tal cual en mayúsculas. */
export function placaDisplay(p: string): string {
  const k = placaKey(p);
  return /^[A-Z0-9]{6}$/.test(k) ? `${k.slice(0, 3)}-${k.slice(3)}` : k;
}

/** Sin tildes, mayúsculas, solo letras y cifras: "Mercedes-Benz" = "MERCEDES BENZ" = "MERCEDESBENZ". */
export function textKey(s: string | null | undefined): string {
  return (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "");
}

export const marcaKey = (m: string | null | undefined): string | null => textKey(m) || null;
export const modeloKey = (m: string | null | undefined): string => textKey(m);

/** El modelo como se escribió, sin espacios de más (máx. 60 caracteres). */
export function cleanModelo(m: string | null | undefined): string {
  return (m ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
}

/** Medida canónica ("295/80R22.5") o null si no es una medida. */
export function canonicalTyre(s: string | null | undefined): string | null {
  return s ? (parseTyreSize(s)?.canonical ?? null) : null;
}

/**
 * La medida que vale para un vehículo: la declarada en la lista del cliente, si no la de la tabla modelo -> medida, si no
 * la inferida. Confianza alta con la declarada o con el modelo confirmado; con el modelo probable del grupo, media (es el
 * modelo de otra placa del grupo, no de esta).
 */
export function medidaEfectiva(v: {
  medidaInferida: string | null;
  confianzaInferida: Confianza | null;
  medidaDeclarada?: string | null;
  medidaModelo?: string | null;
  probable?: boolean | null;
}): { medida: string | null; confianza: Confianza | null; fuente: "lista" | "modelo" | "inferida" | null } {
  if (v.medidaDeclarada) return { medida: v.medidaDeclarada, confianza: "alta", fuente: "lista" };
  if (v.medidaModelo) return { medida: v.medidaModelo, confianza: v.probable ? "media" : "alta", fuente: "modelo" };
  return { medida: v.medidaInferida, confianza: v.medidaInferida ? v.confianzaInferida : null, fuente: v.medidaInferida ? "inferida" : null };
}
