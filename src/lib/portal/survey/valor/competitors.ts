/**
 * Corrida N — pregunta 6 ("¿A quién más le compra llantas y qué marcas usa?"): separa marcas y proveedores del texto libre.
 * Puro, sin modelo.
 *
 *   Marcas: las conocidas del cotizador (src/lib/tyre/brands.ts, con sus variantes: "michellin" -> Michelin), salvo las que
 *     también son palabras comunes en español ("general", "federal", "titan"...), que solo cuentan escritas completas
 *     ("general tire").
 *   Proveedores: lo que queda de cada tramo (separado por comas, punto y coma, barras, saltos de línea, " y ", " e ") sin
 *     las marcas y sin las palabras de relleno del principio y del final ("le compramos a", "también", "marcas"...). Se
 *     agrupan sin tildes, mayúsculas ni signos ("Llantas del Sur" = "LLANTAS DEL SUR"); se muestra la primera forma vista.
 */
import { fold, knownBrand } from "../../../tyre/brands";

/** Alias de marcas que también son palabras comunes: no se toman como marca sueltos. */
const AMBIGUOUS = new Set(["general", "bs", "gy", "dc", "fate", "advance", "sunny", "titan", "galaxy", "federal", "torque", "alliance", "hilo", "sika", "fenix", "nama", "evergreen", "dynamo", "armour", "agate", "onyx", "kelly", "boto"]);

/** Palabras de relleno que se quitan al principio y al final de un tramo. */
const FILLER = new Set(
  [
    "a", "al", "de", "del", "la", "las", "el", "los", "lo", "le", "les", "y", "e", "o", "u", "en", "con", "que", "por", "para", "su", "sus", "mi", "mis", "nos", "se",
    "compro", "compramos", "compra", "compran", "compraba", "comprabamos", "tambien", "ademas", "usamos", "uso", "usa", "usan", "utilizamos", "trabajamos", "marca", "marcas",
    "proveedor", "proveedores", "otro", "otros", "otra", "otras", "mas", "veces", "ahora", "hoy", "antes", "actualmente", "principalmente", "sobre", "todo", "solo", "solamente",
    "algunas", "algunos", "directo", "directamente", "etc", "ej", "como", "tipo",
  ].map(fold),
);

/** Un tramo que solo tiene estas palabras no es un proveedor. */
const GENERIC = new Set(["varios", "varias", "distintos", "distribuidor", "distribuidores", "importador", "importadores", "nadie", "ninguno", "ninguna", "no", "nada", "otros", "na", "n a", "x", "llantas", "llanta", "neumaticos", "neumatico"].map(fold));

export interface ParsedCompetitors {
  /** Marcas conocidas (nombre canónico), sin repetir. */
  marcas: string[];
  /** Proveedores: `key` para agrupar y `nombre` tal como lo escribió (sin el relleno). */
  proveedores: { key: string; nombre: string }[];
}

function brandAt(tokens: string[], i: number): { brand: string; len: number } | null {
  for (let len = Math.min(3, tokens.length - i); len >= 1; len--) {
    const phrase = tokens.slice(i, i + len).map(fold).join(" ");
    if (!phrase || (len === 1 && AMBIGUOUS.has(phrase))) continue;
    const b = knownBrand(phrase);
    if (b) return { brand: b, len };
  }
  return null;
}

export function parseCompetitors(text: string): ParsedCompetitors {
  const marcas = new Set<string>();
  const proveedores = new Map<string, string>();
  const tramos = text
    .replace(/\s+/g, " ")
    .split(/[,;/\n|+()]|\s+(?:y|e)\s+|\.\s|\s-\s/i)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const tramo of tramos) {
    const tokens = tramo.split(/\s+/).map((t) => t.replace(/^[^\p{L}\p{N}&]+|[^\p{L}\p{N}&.]+$/gu, "")).filter(Boolean);
    const rest: string[] = [];
    for (let i = 0; i < tokens.length; ) {
      const b = brandAt(tokens, i);
      if (b) {
        marcas.add(b.brand);
        i += b.len;
        // lo que viene después de una marca en el mismo tramo es otra cosa ("Michelin de Llantas del Sur")
        rest.push("|");
        continue;
      }
      rest.push(tokens[i]!);
      i++;
    }
    for (const part of rest.join(" ").split("|")) {
      const words = part.split(" ").filter(Boolean);
      while (words.length && FILLER.has(fold(words[0]!))) words.shift();
      while (words.length && FILLER.has(fold(words[words.length - 1]!))) words.pop();
      const nombre = words.join(" ").replace(/\.$/, "").trim();
      const key = fold(nombre);
      if (key.length < 3 || words.every((w) => GENERIC.has(fold(w)) || FILLER.has(fold(w)))) continue;
      if (/^\d+$/.test(key.replace(/\s/g, ""))) continue;
      if (!proveedores.has(key)) proveedores.set(key, nombre);
    }
  }
  return { marcas: [...marcas], proveedores: [...proveedores.entries()].map(([key, nombre]) => ({ key, nombre })) };
}
