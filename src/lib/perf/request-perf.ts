/**
 * Corrida R — medición por petición, activable con PORTAL_PERF=1 (o 2: además, cada consulta). Sin datos personales:
 * solo la ruta, tiempos y el comienzo del texto SQL (nunca los parámetros).
 *
 * Cada consulta que sale por los clientes de src/lib/store/pg-options.ts (los dos stores) se anota en el registro de la
 * petición en curso: el de una prueba (`runWithPerf`) o, dentro de Next, uno por petición (React `cache`). Al terminar la
 * respuesta (`after`), una línea `[perf]` con: total, consultas, cuántas en serie (la cadena más larga de consultas que
 * no se solapan: lo que paga viajes de ida y vuelta a la base uno detrás de otro), tiempo en la base y las marcas
 * (`perfSpan`: sesión, bloques).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { cache } from "react";

export interface PerfQuery {
  /** Bloque secundario (dentro de un Suspense) en el que salió; sin bloque: el contenido principal. */
  bloque?: string;
  sql: string;
  start: number;
  end: number | null;
  ok: boolean;
}

export interface PerfSpan {
  name: string;
  start: number;
  end: number;
}

export interface PerfRecorder {
  route: string | null;
  t0: number;
  queries: PerfQuery[];
  spans: PerfSpan[];
}

const storage = new AsyncLocalStorage<PerfRecorder>();
const bloques = new AsyncLocalStorage<string>();

/** Pruebas de presupuesto: lo que corre dentro de `fn` cuenta como bloque secundario `name` (un Suspense). */
export function runInBlock<T>(name: string, fn: () => T): T {
  return bloques.run(name, fn);
}

export function perfEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!env.PORTAL_PERF && env.PORTAL_PERF !== "0";
}

export function newPerfRecorder(route: string | null = null): PerfRecorder {
  return { route, t0: performance.now(), queries: [], spans: [] };
}

/** Pruebas y comandos: corre `fn` con su propio registro (aunque PORTAL_PERF no esté puesta). */
export function runWithPerf<T>(rec: PerfRecorder, fn: () => T): T {
  return storage.run(rec, fn);
}

const requestRecorder = cache((): PerfRecorder => {
  const rec = newPerfRecorder();
  void scheduleLog(rec);
  return rec;
});

async function scheduleLog(rec: PerfRecorder): Promise<void> {
  try {
    const { after } = await import("next/server");
    after(() => console.log(perfLine(rec)));
  } catch {
    // fuera de una petición de Next (CLI): no hay a quién registrar
  }
}

/** El registro de la petición en curso, o null (medición apagada y sin `runWithPerf`). */
export function currentPerf(): PerfRecorder | null {
  const own = storage.getStore();
  if (own) return own;
  if (!perfEnabled()) return null;
  try {
    return requestRecorder();
  } catch {
    return null;
  }
}

/** Anota una consulta que empieza ahora; devuelve con qué cerrarla. */
export function perfQueryStart(text: string): ((ok: boolean) => void) | null {
  const rec = currentPerf();
  if (!rec) return null;
  const bloque = bloques.getStore();
  const q: PerfQuery = { ...(bloque ? { bloque } : {}), sql: sqlHead(text), start: performance.now(), end: null, ok: true };
  rec.queries.push(q);
  return (ok) => {
    q.end = performance.now();
    q.ok = ok;
  };
}

/** Mide un tramo con nombre (sesión, un bloque); sin medición, solo corre `fn`. */
export async function perfSpan<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const rec = currentPerf();
  if (!rec) return fn();
  const start = performance.now();
  try {
    return await fn();
  } finally {
    rec.spans.push({ name, start, end: performance.now() });
  }
}

/** Primer tramo del texto SQL, en una línea (sin parámetros: la lib los manda aparte). */
export function sqlHead(text: string, max = 90): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max)}…` : one;
}

/**
 * Consultas en serie: la cadena más larga de consultas que no se solapan en el tiempo (cada una empieza después de que
 * terminó la anterior). Codicioso por hora de fin (el clásico de intervalos), exacto para esta medida.
 */
export function serialChain(qs: Pick<PerfQuery, "start" | "end">[]): number {
  const done = qs.filter((q): q is { start: number; end: number } => q.end !== null).sort((a, b) => a.end - b.end);
  let n = 0;
  let last = -Infinity;
  for (const q of done) {
    if (q.start >= last) {
      n++;
      last = q.end;
    }
  }
  return n;
}

export interface PerfSummary {
  route: string | null;
  totalMs: number;
  consultas: number;
  serie: number;
  dbMs: number;
  spans: Record<string, number>;
}

export function perfSummary(rec: PerfRecorder, now = performance.now()): PerfSummary {
  // tiempo en la base: la unión de los intervalos (dos en paralelo no cuentan doble)
  const iv = rec.queries.filter((q) => q.end !== null).map((q) => [q.start, q.end as number] as const).sort((a, b) => a[0] - b[0]);
  let dbMs = 0;
  let cur: [number, number] | null = null;
  for (const [s, e] of iv) {
    if (!cur || s > cur[1]) {
      if (cur) dbMs += cur[1] - cur[0];
      cur = [s, e];
    } else cur[1] = Math.max(cur[1], e);
  }
  if (cur) dbMs += cur[1] - cur[0];
  const spans: Record<string, number> = {};
  for (const s of rec.spans) spans[s.name] = Math.round((spans[s.name] ?? 0) + s.end - s.start);
  return { route: rec.route, totalMs: Math.round(now - rec.t0), consultas: rec.queries.length, serie: serialChain(rec.queries), dbMs: Math.round(dbMs), spans };
}

export function perfLine(rec: PerfRecorder, env: NodeJS.ProcessEnv = process.env): string {
  const s = perfSummary(rec);
  const spans = Object.entries(s.spans)
    .map(([k, v]) => ` ${k}=${v}ms`)
    .join("");
  let line = `[perf] ${s.route ?? "?"} total=${s.totalMs}ms consultas=${s.consultas} serie=${s.serie} db=${s.dbMs}ms${spans} region=${env.VERCEL_REGION ?? "local"}`;
  if (env.PORTAL_PERF === "2") {
    for (const q of rec.queries) line += `\n[perf]   +${Math.round(q.start - rec.t0)}ms ${q.end === null ? "…" : `${Math.round(q.end - q.start)}ms`}${q.ok ? "" : " ERROR"} ${q.sql}`;
  }
  return line;
}

/** Valor de la cabecera Server-Timing (`nombre;dur=ms`), p. ej. `proxy;dur=1.2`. */
export function serverTiming(parts: Record<string, number>): string {
  return Object.entries(parts)
    .map(([k, v]) => `${k};dur=${Math.round(v * 10) / 10}`)
    .join(", ");
}
