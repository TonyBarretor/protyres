/**
 * Corrida T (parte C, 2e) — aprender de lo no entendido: los mensajes de bot_no_entendidos agrupados por texto (los más
 * frecuentes primero) para la pantalla del administrador en /portal/datos, y "enseñar": un término y lo que significa van
 * al vocabulario aprendido (el mismo de `aprende X = Y`), que el intérprete aplica antes que nada (y la voz, a cada
 * transcripción). Los errores de transcripción pura (un dictado donde Deepgram oyó otro nombre, CLAUDE.md) se listan
 * aparte: no se arreglan forzando el caso, se enseña el término o se compara aproximado (voice/fuzzy.ts).
 */
import { fold } from "../../../tyre/brands";
import type { NoEntendido, NoEntendidoResolucion, PortalStore } from "../../store/types";
import { companyForms, jaroWinkler, phoneticKey } from "../../voice/fuzzy";
import { companyKey } from "../companies";

/** Clave de agrupación: sin tildes, mayúsculas ni signos, espacios simples. */
export function claveTexto(texto: string): string {
  return fold(texto)
    .replace(/[^a-z0-9ñ/ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** El término a enseñar a partir de lo escrito: sin signos al borde ni de pregunta ("¿qué hay pa hoy?" -> "qué hay pa hoy"). */
export function terminoDe(texto: string): string {
  return texto
    .replace(/[¿?¡!.,;:"“”]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

const UMBRAL = 0.86;
const GENERIC = new Set("transportes transporte trans empresa empresas grupo corporacion inversiones servicios comercial distribuidora expreso turismo sac eirl srl".split(" "));

/**
 * ¿Un dictado con un nombre parecido (por cómo suena) a una empresa del vendedor que no está escrito tal cual? Entonces
 * probablemente Deepgram oyó otra cosa ("septa bus" por ZBUSS): error de transcripción pura.
 */
export async function pareceTranscripcion(store: PortalStore, userId: number, texto: string): Promise<boolean> {
  const { rows } = await store.searchCompanies({ ownerUserId: userId, pageSize: 60 });
  if (!rows.length) return false;
  const words = claveTexto(texto).split(" ").filter(Boolean);
  const grams: string[] = [];
  for (let n = 1; n <= 3; n++) for (let i = 0; i + n <= words.length; i++) grams.push(words.slice(i, i + n).join(" "));
  for (const c of rows) {
    const distinct = companyKey(c.razonSocial)
      .split(" ")
      .filter((w) => w.length >= 3 && !GENERIC.has(w));
    const forms = companyForms(c.razonSocial);
    // dicho tal cual (sus palabras distintivas): no es error de transcripción
    const have = new Set(words);
    if (distinct.length && distinct.every((w) => have.has(w))) continue;
    for (const g of grams) {
      const k = phoneticKey(g);
      if (k.length < 4) continue;
      if (forms.some((f) => f.length >= 4 && jaroWinkler(k, f) >= UMBRAL)) return true;
    }
  }
  return false;
}

export interface GrupoNoEntendido {
  clave: string;
  /** El texto más reciente del grupo, tal como llegó. */
  texto: string;
  veces: number;
  ultimo: Date;
  vendedores: number;
  voz: boolean;
  transcripcion: boolean;
  /** Lo que más resolvió el intérprete en el grupo. */
  resolucion: NoEntendidoResolucion;
  /** El último comando propuesto (para mostrarlo en llano). */
  comando: string | null;
  confirmados: number;
  rechazados: number;
  ensenadoComo: string | null;
  ids: number[];
}

/** Agrupa por texto (más frecuentes primero; a igual cantidad, el más reciente). */
export function agruparNoEntendidos(rows: NoEntendido[]): GrupoNoEntendido[] {
  const map = new Map<string, NoEntendido[]>();
  for (const r of rows) {
    const k = claveTexto(r.texto);
    if (!k) continue;
    map.set(k, [...(map.get(k) ?? []), r]);
  }
  const out: GrupoNoEntendido[] = [];
  for (const [clave, list] of map) {
    const sorted = [...list].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id);
    const last = sorted[0];
    const count = new Map<NoEntendidoResolucion, number>();
    for (const r of list) count.set(r.resolucion, (count.get(r.resolucion) ?? 0) + 1);
    const resolucion = [...count.entries()].sort((a, b) => b[1] - a[1])[0][0];
    out.push({
      clave,
      texto: last.texto,
      veces: list.length,
      ultimo: last.createdAt,
      vendedores: new Set(list.map((r) => r.userId ?? r.phone)).size,
      voz: list.some((r) => r.voz),
      transcripcion: list.some((r) => r.transcripcion),
      resolucion,
      comando: sorted.find((r) => r.comando)?.comando ?? null,
      confirmados: list.filter((r) => r.confirmado === true).length,
      rechazados: list.filter((r) => r.confirmado === false).length,
      ensenadoComo: sorted.find((r) => r.ensenadoComo)?.ensenadoComo ?? null,
      ids: sorted.map((r) => r.id),
    });
  }
  return out.sort((a, b) => b.veces - a.veces || b.ultimo.getTime() - a.ultimo.getTime());
}

export interface PantallaNoEntendidos {
  escritos: GrupoNoEntendido[];
  transcripcion: GrupoNoEntendido[];
  total: number;
}

/** Lo de los últimos `dias` días, en dos listas: los no entendidos y, aparte, los posibles errores de transcripción. */
export async function cargarNoEntendidos(store: PortalStore, opts: { now: Date; dias?: number; max?: number }): Promise<PantallaNoEntendidos> {
  const desde = new Date(opts.now.getTime() - (opts.dias ?? 30) * 86_400_000);
  const rows = await store.listNoEntendidos({ desde, limit: 2000 });
  const grupos = agruparNoEntendidos(rows);
  const max = opts.max ?? 20;
  return { escritos: grupos.filter((g) => !g.transcripcion).slice(0, max), transcripcion: grupos.filter((g) => g.transcripcion).slice(0, max), total: rows.length };
}

export type EnsenarResult = { ok: true; mensaje: string } | { ok: false; error: string };

/**
 * Enseñar: `termino` (como lo escriben o como lo oye Deepgram) significa `significado` (un comando como "agenda", o el
 * nombre bien escrito como "ZBUSS"). Va al vocabulario aprendido y marca esas filas como enseñadas.
 */
export async function ensenar(store: PortalStore, input: { ids: number[]; termino: string; significado: string; by: number | null; at: Date }): Promise<EnsenarResult> {
  const termino = terminoDe(input.termino);
  const significado = input.significado.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!termino) return { ok: false, error: "Escribe la frase o la palabra que el bot no entendió." };
  if (!significado) return { ok: false, error: "Escribe lo que significa (por ejemplo «agenda» o el nombre bien escrito)." };
  if (claveTexto(termino) === claveTexto(significado)) return { ok: false, error: "Lo que significa tiene que ser distinto de la frase." };
  await store.addVocabulary({ term: termino, meaning: significado, addedBy: input.by });
  const n = await store.markNoEntendidosEnsenados(input.ids, { by: input.by, como: significado, at: input.at });
  return { ok: true, mensaje: `Aprendido: «${termino}» = «${significado}»${n > 1 ? ` (${n} mensajes)` : ""}.` };
}
