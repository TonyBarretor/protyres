/**
 * Corrida M — marcas de vehículo y tipos dichos por el vendedor ("los buses Mercedes de ZBUSS son O500"). Puro. El router
 * usa la lista para reconocer la frase (sin marca de vehículo, "los camiones de ZBUSS son nuevos" es un reporte); el
 * comando cruza la marca dicha con las marcas de la flota de la empresa (comparación tolerante: "Mercedes" =
 * "MERCEDES BENZ", "VW" = "VOLKSWAGEN").
 */
import { fold } from "../../tyre/brands";
import { jaroWinkler } from "../voice/fuzzy";
import { textKey } from "./keys";

/** Marcas de vehículos pesados y comerciales del padrón, plegadas (fold). Varias palabras van con un espacio. */
export const VEHICLE_BRANDS = [
  "mercedes benz",
  "mercedes",
  "volvo",
  "scania",
  "volkswagen",
  "vw",
  "hino",
  "isuzu",
  "freightliner",
  "international",
  "kenworth",
  "foton",
  "jac",
  "faw",
  "hyundai",
  "mitsubishi",
  "fuso",
  "iveco",
  "dongfeng",
  "sinotruk",
  "howo",
  "shacman",
  "yutong",
  "king long",
  "higer",
  "golden dragon",
  "zhongtong",
  "agrale",
  "marcopolo",
  "irizar",
  "modasa",
  "chevrolet",
  "nissan",
  "toyota",
  "renault",
  "daf",
  "mack",
  "jmc",
  "kia",
  "ford",
  "peterbilt",
  "sitrak",
  "camc",
  "jinbei",
  "ankai",
  "man",
] as const;

/** Lo que se dice -> forma de la marca en el padrón (solo los alias; lo demás se compara por clave). */
const ALIASES: Record<string, string> = { VW: "VOLKSWAGEN", MERCEDES: "MERCEDESBENZ", BENZ: "MERCEDESBENZ", MB: "MERCEDESBENZ" };

/** Expresión (sobre texto plegado) de una marca de vehículo, de la más larga a la más corta. */
export const VEHICLE_BRAND_RE_SOURCE = [...VEHICLE_BRANDS].sort((a, b) => b.length - a.length).map((b) => b.replace(/ /g, "\\s+")).join("|");

/** Tipo de vehículo dicho -> clases del padrón MTC. */
const TIPOS: [RegExp, string[]][] = [
  [/^(?:bus|buses|omnibus|omnibuses|micro|micros|minibus|minibuses|coaster|coasters)$/, ["OMNIBUS"]],
  [/^(?:camion|camiones)$/, ["CAMION"]],
  [/^(?:tracto|tractos|remolcador|remolcadores|tractocamion|tractocamiones|cabezal|cabezales)$/, ["REMOLCADOR"]],
  [/^(?:semirremolque|semirremolques|carreta|carretas|plataforma|plataformas|cisterna|cisternas)$/, ["SEMIRREMOLQUE"]],
  [/^(?:remolque|remolques)$/, ["REMOLQUE"]],
  [/^(?:camioneta|camionetas|pickup|pickups|panel|paneles)$/, ["CMTA PICKUP", "CMTA RURAL", "CMTA PANEL"]],
];

/** Palabras de tipo que no son una clase ("unidades", "vehículos", "carros"): todo. */
export const TIPO_WORDS_RE_SOURCE =
  "bus|buses|omnibus|omnibuses|micros?|minibus(?:es)?|coasters?|camion|camiones|tractos?|remolcador(?:es)?|tractocamion(?:es)?|cabezal(?:es)?|semirremolques?|carretas?|plataformas?|cisternas?|remolques?|camionetas?|pickups?|panel(?:es)?|unidades|vehiculos|carros|volquetes?|furgones?";

/** Clases del padrón para el tipo dicho (null = no es un tipo o no limita: "unidades", "vehículos"). */
export function clasesDeTipo(word: string): string[] | null {
  const w = fold(word);
  for (const [re, clases] of TIPOS) if (re.test(w)) return clases;
  return null;
}

/**
 * La marca de la flota que corresponde a lo dicho ("Mercedes" -> "MERCEDES BENZ"): igual por clave o alias, o la clave de
 * la flota empieza por lo dicho, o se parece mucho (Jaro-Winkler ≥ 0,9). null si ninguna o si hay dos igual de buenas.
 */
export function marcaDeFlota(dicha: string, marcas: string[]): string | null {
  const said = textKey(dicha);
  if (!said) return null;
  const target = ALIASES[said] ?? said;
  const uniq = [...new Set(marcas.filter(Boolean))];
  const exact = uniq.filter((m) => textKey(m) === target);
  if (exact.length === 1) return exact[0];
  const prefix = uniq.filter((m) => textKey(m).startsWith(target) || target.startsWith(textKey(m)));
  if (prefix.length === 1) return prefix[0];
  const scored = uniq.map((m) => ({ m, s: jaroWinkler(textKey(m), target) })).sort((a, b) => b.s - a.s);
  if (scored[0] && scored[0].s >= 0.9 && (!scored[1] || scored[1].s < scored[0].s)) return scored[0].m;
  return null;
}
