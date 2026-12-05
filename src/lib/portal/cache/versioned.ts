/**
 * Corrida R — caché en el servidor para datos que cambian poco (padrón, SUNAT, puntajes, resultados de Match,
 * configuración, catálogos de filtros). Mismo patrón que la tabla de precios (PgStore.allRows, corrida K): el dato se
 * guarda en memoria de la instancia y, antes de usarlo, se compara su VERSIÓN con una consulta mínima a la base (un
 * conteo, un max(id) de la corrida, un max(updated_at)). Si otra instancia o un comando lo recalculó o lo cargó, la
 * versión cambia y se vuelve a leer: nadie ve un dato viejo después de una carga, y no hace falta avisar a cada instancia.
 *
 * - `version` se pide una vez por petición (React `cache` en `versionOnce`), y puede ir en paralelo con lo demás.
 * - Dos lecturas a la vez del mismo dato vencido comparten la carga (no se lee dos veces).
 * - `invalidate(name)`: lo que se recalcula en esta misma instancia (una server action) lo suelta sin esperar a la versión.
 * - Nunca guardes aquí datos que dependen de quién mira (el vendedor y su cartera): la clave es el nombre + `key`, sin
 *   usuario. Los datos del vendedor (Hoy, Pipeline, próximas acciones, pedidos) siguen leyéndose frescos.
 */

interface Entry<T> {
  version: string;
  value: T;
}

const entries = new Map<string, Entry<unknown>>();
const loading = new Map<string, { version: string; p: Promise<unknown> }>();

export interface VersionedSource<T> {
  /** Nombre único del dato (más `key` si hay variantes: filtros, juego de preguntas). */
  name: string;
  key?: string;
  /** Versión actual en la base (consulta mínima). Una cadena; cambia cuando cambia el dato. */
  version: () => Promise<string>;
  load: () => Promise<T>;
}

/** El dato, desde la memoria si su versión sigue igual. Lo devuelto es compartido: no lo modifiques (clónalo si hace falta). */
export async function cachedVersioned<T>(src: VersionedSource<T>): Promise<T> {
  if (process.env.PORTAL_CACHE === "0") return src.load();
  const id = src.key ? `${src.name}:${src.key}` : src.name;
  const version = await src.version();
  const hit = entries.get(id);
  if (hit && hit.version === version) return hit.value as T;
  const inflight = loading.get(id);
  if (inflight && inflight.version === version) return inflight.p as Promise<T>;
  const p = src.load().then(
    (value) => {
      entries.set(id, { version, value });
      if (loading.get(id)?.p === p) loading.delete(id);
      return value;
    },
    (err: unknown) => {
      if (loading.get(id)?.p === p) loading.delete(id);
      throw err;
    },
  );
  loading.set(id, { version, p });
  return p;
}

/** Suelta un dato (todas sus variantes) en esta instancia. Sin nombre: todo. */
export function invalidateVersioned(name?: string): void {
  if (!name) {
    entries.clear();
    loading.clear();
    return;
  }
  for (const k of [...entries.keys()]) if (k === name || k.startsWith(`${name}:`)) entries.delete(k);
  for (const k of [...loading.keys()]) if (k === name || k.startsWith(`${name}:`)) loading.delete(k);
}

/** Para pruebas: cuántos datos hay en memoria. */
export function versionedSize(): number {
  return entries.size;
}
