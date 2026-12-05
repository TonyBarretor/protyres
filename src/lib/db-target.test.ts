/**
 * Seguro contra escribir en producción desde la terminal (04/12): a qué base apunta un comando, --produccion y
 * --base-temporal. Las pruebas de los comandos reales están en src/cli/produccion-guard.test.ts.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyTempBase, dbTarget, guardWrite, productionHosts, ProductionWriteRefused } from "./db-target";

const PROD = "postgresql://postgres.abc:secreto@aws-1-us-west-2.pooler.supabase.com:6543/postgres";
const HOSTS = ["*.supabase.com", "*.supabase.co"];

describe("a qué base apunta", () => {
  it("producción por el host (comodín), nunca muestra la contraseña; local y JSON no son producción", () => {
    const t = dbTarget("precios", { DATABASE_URL: PROD }, HOSTS);
    expect(t).toMatchObject({ kind: "postgres", host: "aws-1-us-west-2.pooler.supabase.com", database: "postgres", produccion: true });
    expect(t.label).toBe("Postgres aws-1-us-west-2.pooler.supabase.com/postgres (PRODUCCIÓN)");
    expect(t.label).not.toContain("secreto");
    expect(dbTarget("precios", { DATABASE_URL: "postgres://u:p@localhost:5432/protyres" }, HOSTS).produccion).toBe(false);
    expect(dbTarget("precios", {}, HOSTS)).toMatchObject({ kind: "json", produccion: false, label: "JSON local (data/store.json)" });
    // el portal con PORTAL_STORE=json va al JSON aunque haya DATABASE_URL
    expect(dbTarget("portal", { DATABASE_URL: PROD, PORTAL_STORE: "json", PORTAL_STORE_PATH: "/tmp/p.json" }, HOSTS)).toMatchObject({ kind: "json", label: "JSON local (/tmp/p.json)" });
  });

  it("las bases temporales de test:pg en el mismo servidor no son producción; una URL ilegible sí", () => {
    expect(dbTarget("precios", { DATABASE_URL: PROD.replace(/\/postgres$/, "/protyres_pgtest_123_ab") }, HOSTS).produccion).toBe(false);
    expect(dbTarget("precios", { DATABASE_URL: "no es una url" }, HOSTS).produccion).toBe(true);
  });

  it("los hosts salen de config/db.json y PRODUCTION_DB_HOSTS manda", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbcfg-"));
    const cfg = path.join(dir, "db.json");
    fs.writeFileSync(cfg, JSON.stringify({ produccionHosts: ["db.ejemplo.pe"] }));
    expect(productionHosts({}, cfg)).toEqual(["db.ejemplo.pe"]);
    expect(productionHosts({ PRODUCTION_DB_HOSTS: "a.com, *.b.com" }, cfg)).toEqual(["a.com", "*.b.com"]);
    expect(productionHosts({}, path.join(dir, "no-existe.json"))).toEqual(HOSTS);
    expect(productionHosts({})).toEqual(HOSTS); // el config/db.json del repo
    expect(dbTarget("precios", { DATABASE_URL: "postgres://u:p@db.ejemplo.pe/x" }, productionHosts({}, cfg)).produccion).toBe(true);
  });
});

describe("guardWrite", () => {
  it("muestra la base y se niega a escribir en producción sin --produccion", () => {
    const log: string[] = [];
    expect(() => guardWrite({ stores: ["precios", "portal"], env: { DATABASE_URL: PROD }, argv: ["node", "x"], log: (m) => log.push(m), comando: "portal:limpiar-stock" })).toThrow(ProductionWriteRefused);
    expect(log).toEqual(["Escribe en: Postgres aws-1-us-west-2.pooler.supabase.com/postgres (PRODUCCIÓN)"]);
    expect(() => guardWrite({ stores: ["precios"], env: { DATABASE_URL: PROD }, argv: ["node", "x"], log: () => undefined })).toThrow(/sin --produccion/);
    // con el indicador, sí
    expect(guardWrite({ stores: ["precios"], env: { DATABASE_URL: PROD }, argv: ["node", "x", "--produccion"], log: () => undefined })[0].produccion).toBe(true);
    expect(guardWrite({ stores: ["precios"], env: { DATABASE_URL: PROD }, produccion: true, log: () => undefined })).toHaveLength(1);
    // fuera de producción no hace falta
    expect(() => guardWrite({ stores: ["precios", "portal"], env: {}, argv: ["node", "x"], log: () => undefined })).not.toThrow();
  });
});

describe("--base-temporal", () => {
  it("quita la opción de argv y deja el proceso en el JSON de esa carpeta, sin DATABASE_URL", () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "base-")), "nueva");
    const argv = ["node", "cmd.ts", "--aplicar", "--base-temporal", dir, "--filas-stock", "3"];
    const env: Record<string, string | undefined> = { DATABASE_URL: PROD, PGTEST_DB_URL: "x" };
    expect(applyTempBase(argv, env)).toBe(dir);
    expect(argv).toEqual(["node", "cmd.ts", "--aplicar", "--filas-stock", "3"]);
    expect(fs.existsSync(dir)).toBe(true);
    expect(env).toEqual({ STORE_PATH: path.join(dir, "store.json"), STORE_SEED_PATH: path.join(dir, "seed.json.gz"), PORTAL_STORE: "json", PORTAL_STORE_PATH: path.join(dir, "portal-store.json") });
    expect(dbTarget("precios", env).produccion).toBe(false);
    expect(applyTempBase(["node", "x"], {})).toBeNull();
    expect(() => applyTempBase(["node", "x", "--base-temporal"], {})).toThrow("necesita una carpeta");
  });
});
