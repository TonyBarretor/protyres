/**
 * A qué base escribe un comando de terminal, y el seguro contra escribir en producción sin querer (04/12: un ensayo de
 * `portal:limpiar-stock` que debía ir a una base JSON temporal escribió en producción porque el paso que vaciaba
 * DATABASE_URL falló dentro de una cadena de comandos).
 *
 *  - Producción = DATABASE_URL cuyo host está en la lista de config/db.json (`produccionHosts`, comodín `*.`) o en
 *    PRODUCTION_DB_HOSTS (separados por coma; manda sobre el archivo). Las bases temporales de test:pg
 *    (`protyres_pgtest_*`, mismo servidor) no son producción.
 *  - Todo comando que ESCRIBE muestra la base antes de aplicar (`guardWrite`) y, si es producción, se niega salvo que
 *    reciba `--produccion`. Leer y las vistas previas no lo necesitan.
 *  - `--base-temporal <carpeta>` (lo procesa src/cli/env.ts para todos los comandos): store JSON en esa carpeta, sin
 *    DATABASE_URL, para ensayos y pruebas; nunca hace falta vaciar variables de entorno.
 */
import fs from "node:fs";
import path from "node:path";

type Env = Record<string, string | undefined>;

export const PRODUCTION_FLAG = "--produccion";
export const TEMP_BASE_FLAG = "--base-temporal";
export const PGTEST_DB_PREFIX = "protyres_pgtest_";

const DEFAULT_HOSTS = ["*.supabase.com", "*.supabase.co"];

export function productionHosts(env: Env = process.env, configPath = path.resolve(process.cwd(), "config/db.json")): string[] {
  const fromEnv = (env.PRODUCTION_DB_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (fromEnv.length) return fromEnv;
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath, "utf8")) as { produccionHosts?: unknown };
    if (Array.isArray(cfg.produccionHosts) && cfg.produccionHosts.every((h) => typeof h === "string")) return (cfg.produccionHosts as string[]).map((h) => h.toLowerCase());
  } catch {
    // sin archivo: los de siempre
  }
  return DEFAULT_HOSTS;
}

function hostMatches(host: string, pattern: string): boolean {
  if (pattern.startsWith("*.")) return host.endsWith(pattern.slice(1)) || host === pattern.slice(2);
  return host === pattern;
}

export interface DbTarget {
  /** "postgres" con DATABASE_URL; "json" sin ella. */
  kind: "postgres" | "json";
  host: string | null;
  database: string | null;
  produccion: boolean;
  /** "Postgres aws-1-….supabase.com/postgres (PRODUCCIÓN)" o "JSON local (data/store.json)": nunca la contraseña. */
  label: string;
}

/**
 * La base de un store: "precios" (getStore: DATABASE_URL) o "portal" (getPortalStore: DATABASE_URL salvo PORTAL_STORE=json).
 */
export function dbTarget(store: "precios" | "portal" = "precios", env: Env = process.env, hosts = productionHosts(env)): DbTarget {
  const url = (env.DATABASE_URL ?? "").trim();
  if (!url || (store === "portal" && env.PORTAL_STORE === "json")) {
    const file = store === "portal" ? (env.PORTAL_STORE_PATH || "data/portal-store.json") : (env.STORE_PATH || "data/store.json");
    return { kind: "json", host: null, database: null, produccion: false, label: `JSON local (${file})` };
  }
  let host = "";
  let database = "";
  try {
    const u = new URL(url);
    host = u.hostname.toLowerCase();
    database = decodeURIComponent(u.pathname.replace(/^\//, ""));
  } catch {
    // una URL que no se entiende se trata como producción: mejor negarse que escribir donde no se sabe
    return { kind: "postgres", host: null, database: null, produccion: true, label: "Postgres (DATABASE_URL ilegible; se trata como PRODUCCIÓN)" };
  }
  const produccion = hosts.some((p) => hostMatches(host, p)) && !database.startsWith(PGTEST_DB_PREFIX);
  return { kind: "postgres", host, database, produccion, label: `Postgres ${host}/${database}${produccion ? " (PRODUCCIÓN)" : ""}` };
}

export class ProductionWriteRefused extends Error {}

let productionFlagSeen = false;

/** `--produccion`: se quita de argv (parseArgs de cada comando no lo conoce) y queda anotado para guardWrite. */
export function takeProductionFlag(argv: string[] = process.argv): boolean {
  let seen = false;
  for (let i = argv.length - 1; i >= 2; i--) if (argv[i] === PRODUCTION_FLAG) (argv.splice(i, 1), (seen = true));
  if (seen) productionFlagSeen = true;
  return seen;
}

/**
 * Antes de escribir: dice a qué base va y, si es producción sin `--produccion`, lanza ProductionWriteRefused sin haber
 * escrito nada. `stores`: los stores que el comando escribe.
 */
export function guardWrite(opts: { stores: ("precios" | "portal")[]; produccion?: boolean; argv?: string[]; env?: Env; log?: (m: string) => void; comando?: string }): DbTarget[] {
  const env = opts.env ?? process.env;
  const allowed = opts.produccion ?? (productionFlagSeen || (opts.argv ?? process.argv).includes(PRODUCTION_FLAG));
  const targets = [...new Set(opts.stores)].map((s) => dbTarget(s, env));
  const log = opts.log ?? ((m: string) => console.log(m));
  const seen = new Set<string>();
  for (const t of targets) if (!seen.has(t.label)) (seen.add(t.label), log(`Escribe en: ${t.label}`));
  const prod = targets.find((t) => t.produccion);
  if (prod && !allowed)
    throw new ProductionWriteRefused(
      `No escribo en producción (${prod.host ?? "DATABASE_URL"}) sin ${PRODUCTION_FLAG}. Si de verdad es para producción, vuelve a correrlo con ${PRODUCTION_FLAG}${opts.comando ? ` (npm run ${opts.comando} -- … ${PRODUCTION_FLAG})` : ""}; para ensayar, usa ${TEMP_BASE_FLAG} <carpeta>.`,
    );
  return targets;
}

/**
 * `--base-temporal <carpeta>`: quita la opción de argv (para que parseArgs de cada comando no la vea), crea la carpeta y
 * deja el proceso apuntando al store JSON de esa carpeta: sin DATABASE_URL, PORTAL_STORE=json. Se llama DESPUÉS de cargar
 * .env (si no, dotenv volvería a poner DATABASE_URL). Devuelve la carpeta o null.
 */
export function applyTempBase(argv: string[] = process.argv, env: Env = process.env): string | null {
  const i = argv.findIndex((a) => a === TEMP_BASE_FLAG || a.startsWith(`${TEMP_BASE_FLAG}=`));
  if (i < 0) return null;
  const inline = argv[i].includes("=") ? argv[i].slice(argv[i].indexOf("=") + 1) : null;
  const dir = inline ?? argv[i + 1];
  if (!dir || dir.startsWith("--")) throw new Error(`${TEMP_BASE_FLAG} necesita una carpeta.`);
  argv.splice(i, inline !== null ? 1 : 2);
  const abs = path.resolve(dir);
  fs.mkdirSync(abs, { recursive: true });
  delete env.DATABASE_URL;
  delete env.PGTEST_DB_URL;
  env.STORE_PATH = path.join(abs, "store.json");
  env.STORE_SEED_PATH = path.join(abs, "seed.json.gz");
  env.PORTAL_STORE = "json";
  env.PORTAL_STORE_PATH = path.join(abs, "portal-store.json");
  return abs;
}
