/**
 * Corrida T (parte C) — sin modelo (apagado, sin clave, tiempo límite vencido o tope del día): los 2 o 3 comandos del
 * catálogo más parecidos al mensaje, por comparación aproximada (voice/fuzzy.ts: clave fonética + Jaro-Winkler por
 * palabra), contra sus ejemplos y su título. Solo se ofrecen lecturas que se pueden tocar de una vez: sin argumentos, o
 * con la empresa como único argumento y una empresa conocida (la nombrada en el mensaje o la última mencionada).
 */
import { fold } from "../../../tyre/brands";
import type { Company } from "../../store/types";
import type { ReplyButton } from "../../../whatsapp/interactive";
import { jaroWinkler, phoneticKey } from "../../voice/fuzzy";
import type { CatalogEntry } from "./catalogo";

/** Palabras que no distinguen un comando (y los nombres de empresa de los ejemplos). */
const STOP = new Set(
  "que de del la las el los un una unos unas a al en con por para mi mis me te tu tus su sus le les lo y o es son ya hay mas muy como cual cuales quien donde cuando este esta esto eso ese esa ver dame dime muestrame quiero puedes tengo tiene zbuss zeta bus transportes abc".split(" "),
);

function tokens(s: string): string[] {
  return (fold(s).match(/[a-zñ0-9/.]+/g) ?? []).filter((w) => w.length >= 3 && !STOP.has(w)).map((w) => (/\d/.test(w) ? w : phoneticKey(w)));
}

/** Dice aproximado entre dos listas de palabras (una palabra empareja si se parecen ≥ 0,88). */
function similarity(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const used = new Set<number>();
  let hits = 0;
  for (const x of a) {
    let best = -1;
    let bestScore = 0.88;
    b.forEach((y, i) => {
      if (used.has(i)) return;
      const s = x === y ? 1 : jaroWinkler(x, y);
      if (s >= bestScore) {
        best = i;
        bestScore = s;
      }
    });
    if (best >= 0) {
      used.add(best);
      hits++;
    }
  }
  return (2 * hits) / (a.length + b.length);
}

export interface Sugerencia {
  entry: CatalogEntry;
  score: number;
  button: ReplyButton;
}

/** Los `max` comandos más parecidos que se pueden tocar (mejor primero). `empresa` = la conocida para los que la piden. */
export function sugerir(text: string, catalogo: CatalogEntry[], empresa: Company | null, max = 3): Sugerencia[] {
  const t = tokens(text);
  const out: Sugerencia[] = [];
  for (const entry of catalogo) {
    const needs = entry.requiere;
    if (needs.some((a) => a !== "empresa")) continue;
    if (needs.includes("empresa") && !empresa) continue;
    // lo que escribe nunca sale de un toque por parecido (asignarse, cerrar el portal): solo lecturas
    if (entry.escribe) continue;
    const score = Math.max(...[entry.titulo, ...entry.ejemplos, entry.descripcion].map((p) => similarity(t, tokens(p))));
    const id = entry.armar(empresa ? { empresa } : {});
    out.push({ entry, score, button: { id, title: entry.titulo.slice(0, 20) } });
  }
  return out
    .sort((a, b) => b.score - a.score || Number(!!b.entry.requiere.length) - Number(!!a.entry.requiere.length))
    .slice(0, max);
}
