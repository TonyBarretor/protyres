/**
 * Corrida H, punto 2 — base de Postgres para las pruebas de integración (`npm run test:pg`).
 *
 * Nunca toca los datos reales: con PGTEST_URL usa esa base (un Postgres local); si no, crea en el mismo servidor de
 * DATABASE_URL una base aparte `protyres_pgtest_<pid>_<azar>`, le aplica todas las migraciones (src/cli/migrate.ts) y
 * la elimina al terminar. Las pruebas se conectan con la misma URL que producción salvo el nombre de la base: mismo
 * intermediario de conexiones (pooler de Supabase en modo transacción, puerto 6543), mismas opciones y tamaño de pool
 * (src/lib/store/pg-options.ts).
 */
import postgres from "postgres";
import { applyMigrations } from "../cli/migrate";

// Corrida R: src/cli/migrate.ts importa src/cli/env.ts (dotenv), que en cada worker de las pruebas volvía a poner
// DATABASE_URL (la base real) después de que el globalSetup la quitó: getStore() abría un PgStore contra producción (el
// consumo del tablero, el resumen de precios de Datos). En un worker (PGTEST_DB_URL ya puesta) se quita otra vez.
if (process.env.PGTEST_DB_URL) delete process.env.DATABASE_URL;

export const TEST_DB_PREFIX = "protyres_pgtest_";

export interface TestDatabase {
  url: string;
  name: string;
  /** Elimina la base (solo si la creó esta corrida). */
  drop(): Promise<void>;
}

function adminClient(url: string) {
  return postgres(url, { prepare: false, max: 1, connect_timeout: 20, onnotice: () => undefined });
}

export async function createTestDatabase(log: (m: string) => void = () => undefined): Promise<TestDatabase> {
  const local = process.env.PGTEST_URL;
  if (local) {
    const sql = adminClient(local);
    try {
      await applyMigrations(sql, () => undefined);
    } finally {
      await sql.end({ timeout: 5 });
    }
    return { url: local, name: new URL(local).pathname.slice(1), drop: async () => undefined };
  }
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error("test:pg necesita PGTEST_URL (Postgres local) o DATABASE_URL (crea una base aparte en ese servidor)");
  // el segundo del reloj va en el nombre: así se reconocen las bases que quedaron de corridas cortadas a la mitad
  const name = `${TEST_DB_PREFIX}${Math.floor(Date.now() / 1000)}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = adminClient(base);
  try {
    // bases de corridas anteriores que se cortaron a la mitad: más de 3 h según el segundo de su nombre (otras corridas
    // que estén en marcha a la vez no se tocan)
    const old = await admin<{ datname: string }[]>`select datname from pg_database where datname like ${TEST_DB_PREFIX + "%"}`;
    const limit = Date.now() / 1000 - 3 * 3600;
    for (const o of old) {
      const m = /^protyres_pgtest_(\d{10})_[a-z0-9]+$/.exec(o.datname);
      if (m && Number(m[1]) < limit) await admin.unsafe(`drop database if exists "${o.datname}" with (force)`).catch(() => undefined);
    }
    await admin.unsafe(`create database "${name}"`);
  } finally {
    await admin.end({ timeout: 5 });
  }
  const u = new URL(base);
  u.pathname = `/${name}`;
  const url = u.toString();
  log(`test:pg: base temporal ${name}`);
  const sql = adminClient(url);
  try {
    // en Supabase las extensiones (pg_trgm) viven en el esquema "extensions", que una base nueva no trae
    await sql.unsafe("create schema if not exists extensions");
    await applyMigrations(sql, () => undefined);
  } finally {
    await sql.end({ timeout: 5 });
  }
  return {
    url,
    name,
    async drop() {
      if (!name.startsWith(TEST_DB_PREFIX)) return;
      const a = adminClient(base);
      try {
        await a.unsafe(`drop database if exists "${name}" with (force)`);
      } finally {
        await a.end({ timeout: 5 });
      }
    },
  };
}

/** URL de la base de pruebas (la pone el globalSetup en PGTEST_DB_URL). */
export function testDbUrl(): string {
  const url = process.env.PGTEST_DB_URL;
  if (!url) throw new Error("PGTEST_DB_URL no está definida: corre estas pruebas con npm run test:pg");
  return url;
}

/** Vacía las tablas (entre archivos de prueba), sin tocar el esquema. Solo en la base de pruebas. */
export async function truncateAll(url: string): Promise<void> {
  const name = new URL(url).pathname.slice(1);
  if (!process.env.PGTEST_URL && !name.startsWith(TEST_DB_PREFIX)) throw new Error(`truncateAll: ${name} no es una base de pruebas`);
  const sql = adminClient(url);
  try {
    const tables = await sql<{ tablename: string }[]>`select tablename from pg_tables where schemaname = 'public'`;
    if (tables.length) await sql.unsafe(`truncate ${tables.map((t) => `"${t.tablename}"`).join(", ")} restart identity cascade`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}
