/**
 * Cada comando de terminal que escribe en la base se niega a hacerlo en producción sin --produccion (04/12), y
 * --base-temporal deja ensayar un comando sin depender de vaciar DATABASE_URL.
 *
 * Los comandos corren de verdad (tsx) con una DATABASE_URL de "producción" INVENTADA (host *.supabase.co que no existe):
 * si el seguro fallara, el comando intentaría conectarse a un host inexistente y fallaría por otra razón; nunca llega a
 * la base real. Sin VITEST en el entorno del hijo (si no, el store del portal sería uno en memoria).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { PriceRow } from "../lib/ingest/types";
import { JsonPortalStore } from "../lib/portal/store";
import { JsonStore } from "../lib/store/json-store";

const FAKE_PROD = "postgresql://postgres.x:clave@db-no-existe.supabase.co:6543/postgres";
const TSX = path.resolve("node_modules/.bin/tsx");

function childEnv(extra: Record<string, string> = {}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("VITEST") && k !== "PRODUCTION_DB_HOSTS" && k !== "PORTAL_STORE" && k !== "PORTAL_STORE_PATH" && k !== "STORE_PATH") env[k] = v;
  return { ...env, DATABASE_URL: FAKE_PROD, LLM_DISABLED: "1", PHOTOS_DISABLED: "1", ...extra };
}

function run(script: string, args: string[], env = childEnv()): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const p = spawn(TSX, ["--tsconfig", "tsconfig.cli.json", `src/cli/${script}`, ...args], { cwd: process.cwd(), env: env as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    const t = setTimeout(() => p.kill("SIGKILL"), 60_000);
    p.on("close", (code) => (clearTimeout(t), resolve({ code, out })));
  });
}

const EXISTING = "package.json"; // un archivo que existe (el seguro va antes de leerlo)

/** Comando, argumentos que llegan a escribir. */
const WRITERS: [string, string[]][] = [
  ["ingest.ts", ["x.csv"]],
  ["migrate.ts", []],
  ["photos.ts", ["--source", "JCH"]],
  ["portal-cerrar-sesiones.ts", ["--usuario", "2"]],
  ["portal-avisos-cron.ts", ["--instalar"]],
  ["portal-clear-demo.ts", []],
  ["portal-import-contactos.ts", [EXISTING]],
  ["portal-import-mtc.ts", []],
  ["portal-import-ruc.ts", ["20100000001"]],
  ["portal-import-ruc.ts", ["--desde-ventas", "--crear-manuales"]],
  ["portal-import-sunat.ts", []],
  ["portal-import-suppliers.ts", []],
  ["portal-import-ventas.ts", [EXISTING]],
  ["portal-limpiar-stock.ts", ["--aplicar", "--filas-stock", "1", "--filas-basura", "1"]],
  ["portal-recalc-match.ts", []],
  ["portal-recalc-score.ts", []],
  ["portal-recalc-sector.ts", []],
  ["portal-sector-sugerir.ts", []],
  ["portal-seed-demo.ts", []],
  ["portal-seed-users.ts", []],
  ["portal-simulate.ts", ["--db", "--script", "scripts/guion-frank.txt"]],
  ["quote.ts", ["11R22.5 x2"]],
  ["wa-simulate.ts", []],
];

describe("comandos que escriben en la base", () => {
  it("todos se niegan a escribir en producción sin --produccion, y dicen a qué base apuntan", async () => {
    const results = await Promise.all(WRITERS.map(async ([script, args]) => ({ script, ...(await run(script, args)) })));
    for (const r of results) {
      expect.soft(r.code, `${r.script}\n${r.out}`).toBe(1);
      expect.soft(r.out, r.script).toContain("Escribe en: Postgres db-no-existe.supabase.co/postgres (PRODUCCIÓN)");
      expect.soft(r.out, r.script).toContain("No escribo en producción (db-no-existe.supabase.co) sin --produccion");
      expect.soft(r.out, r.script).not.toContain("clave");
    }
  }, 120_000);

  it("las vistas previas y lecturas no lo piden (se niegan por otra cosa o siguen)", async () => {
    const r = await run("portal-limpiar-stock.ts", []);
    expect(r.out).not.toContain("No escribo en producción");
  }, 60_000);

  it("con --produccion pasa el seguro (y aquí falla al conectar al host inventado)", async () => {
    const r = await run("portal-clear-demo.ts", ["--produccion"]);
    expect(r.out).toContain("Escribe en: Postgres db-no-existe.supabase.co/postgres (PRODUCCIÓN)");
    expect(r.out).not.toContain("No escribo en producción");
    expect(r.code).toBe(1);
  }, 60_000);
});

describe("--base-temporal", () => {
  it("ensaya la limpieza de stock sobre un JSON en una carpeta, aunque DATABASE_URL apunte a producción", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "protyres-base-"));
    const row = (id: string, o: Partial<PriceRow>): PriceRow => ({ id, provider: "Protyres", kind: "stock", code: id.toUpperCase(), description: id, brand: "Fenixway", model: id, size: "295/80R22.5", sizeDisplay: "295/80R22.5", sizeRaw: "295/80R22.5", isTyre: true, cost: null, priceIncludesTax: false, currency: "USD", stock: 5, priceDate: "2026-11-23", source: "pdf", sourceRef: "STOCK 23112026.pdf", ...o });
    const s = new JsonStore(path.join(dir, "store.json"), path.join(dir, "seed.json.gz"));
    await s.upsertRows([row("n1", {}), row("o1", { priceDate: "2026-10-05", sourceRef: "STOCK 05102026.pdf" })]);
    await s.upsertRows([row("x1", { provider: "es un formato de cotización", kind: "provider", cost: 1, sourceRef: "Cotizacion 443.xlsx" })]);
    const pre = await run("portal-limpiar-stock.ts", ["--base-temporal", dir]);
    expect(pre.out).toContain(`Base temporal: ${dir}`);
    expect(pre.out).toContain(`Base: JSON local (${path.join(dir, "store.json")})`);
    expect(pre.out).toContain("--aplicar --filas-stock 1 --filas-basura 1");
    const app = await run("portal-limpiar-stock.ts", ["--aplicar", "--filas-stock", "1", "--filas-basura", "1", "--base-temporal", dir]);
    expect(app.code, app.out).toBe(0);
    expect(app.out).toContain("Listo: 1 productos quedaron en 0 (sin borrarse) y se borraron 1 filas");
    const after = new JsonStore(path.join(dir, "store.json"), path.join(dir, "seed.json.gz"));
    expect((await after.allRows()).map((r) => [r.id, r.stock]).sort()).toEqual([
      ["n1", 5],
      ["o1", 0],
    ]);
  }, 120_000);

  it("corrida U: portal:sector-sugerir ensaya en modo prueba sobre una copia y escribe en ella sin --dry-run", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "protyres-sector-"));
    const file = path.join(dir, "portal-store.json");
    const s = new JsonPortalStore(file);
    await s.upsertCompanies([
      { ruc: "20999200001", razonSocial: "MINERA PRUEBA GUARDIA S.A.C.", sector: "carga", unidades: 5 },
      { ruc: "20999200002", razonSocial: "INVERSIONES PRUEBA GUARDIA S.A.C.", sector: "carga", unidades: 2 },
    ]);
    await s.flush();
    const before = fs.readFileSync(file, "utf8");
    const pre = await run("portal-sector-sugerir.ts", ["--dry-run", "--base-temporal", dir]);
    expect(pre.code, pre.out).toBe(0);
    expect(pre.out).toContain(`Base temporal: ${dir}`);
    expect(pre.out).toContain("modo prueba: no se escribió nada");
    expect(pre.out).toMatch(/Minería\s+1\s+\(50 %\)/);
    expect(pre.out).toMatch(/Sin clasificar\s+1\s+\(50 %\)/);
    expect(pre.out).not.toContain("No escribo en producción");
    expect(fs.readFileSync(file, "utf8")).toBe(before);
    const app = await run("portal-sector-sugerir.ts", ["--base-temporal", dir]);
    expect(app.code, app.out).toBe(0);
    expect(app.out).toContain("Guardadas (cambiaron): 1");
    const after = new JsonPortalStore(file);
    expect((await after.getCompanyByRuc("20999200001"))?.sectorSugerido).toBe("mineria");
  }, 120_000);
});
