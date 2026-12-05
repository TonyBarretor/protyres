/**
 * PRICE_STORE=json usa el archivo aunque DATABASE_URL esté definida (como PORTAL_STORE=json): los ensayos locales
 * apuntan DATABASE_URL a un lugar inofensivo en vez de vaciarla (CLAUDE.md). Con una URL que no responde, nada intenta
 * conectarse.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("PRICE_STORE=json", () => {
  it("el store de precios y los lectores de stock leen el archivo sin tocar DATABASE_URL", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "price-switch-"));
    vi.stubEnv("DATABASE_URL", "postgresql://nadie:x@127.0.0.1:9/ninguna");
    vi.stubEnv("PRICE_STORE", "json");
    vi.stubEnv("STORE_PATH", path.join(dir, "store.json"));
    vi.stubEnv("STORE_SEED_PATH", path.join(dir, "no-hay-seed.json.gz"));
    const { getStore, __setStoreForTests } = await import("./index");
    __setStoreForTests(null);
    const store = await getStore();
    expect(store.constructor.name).toBe("JsonStore");
    const { readOwnStock, readRecentQuotes } = await import("./own-stock");
    const { readPriceSizes } = await import("./price-sizes");
    await expect(readOwnStock()).resolves.toMatchObject({ rows: [] });
    await expect(readPriceSizes()).resolves.toEqual([]);
    await expect(readRecentQuotes(null)).resolves.toEqual([]);
    __setStoreForTests(null);
  });
});
