/**
 * Corrida O — aviso de stock propio desactualizado al cotizar: una línea al final de las opciones, una vez al día por
 * vendedor; la cotización no cambia (el resto del mensaje es idéntico al de un stock al día). Las pruebas golden del
 * cotizador no cargan stock: el aviso no aparece en ellas (siguen idénticas).
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ingestExcel } from "../../ingest/tabular";
import { JsonStore } from "../../store/json-store";
import { FakeWhatsAppClient } from "../../whatsapp/client";
import { BotHandler } from "../../whatsapp/handler";
import type { InboundMessage } from "../../whatsapp/webhook";
import { JsonPortalStore } from "../store/json-portal-store";
import { NOW, row, SETTINGS } from "./__fixtures__/data";
import { latestStockDate, staleStockNotice } from "./stock-notice";

const FRANK = "51900000001";
const OTRO = "51900000002";
let seq = 0;
const text = (from: string, body: string): InboundMessage => ({ id: `wamid.aviso.${++seq}`, from, timestamp: "1", type: "text", text: body, forwarded: false });
const NOTICE = "⚠️ Ojo: stock propio del 23/11 (hace 11 días).";

async function bot(stockDate: string | null) {
  const store = JsonStore.memory();
  const xls = await ingestExcel(fs.readFileSync(path.resolve(process.cwd(), "samples/proveedor-a-lista.xlsx")), { provider: "Llantas del Sur", sourceRef: "a.xlsx", priceDate: "2026-11-20" });
  await store.upsertRows(xls.rows);
  if (stockDate) await store.upsertRows([row("s1", { priceDate: stockDate, size: "315/80R22.5", sizeDisplay: "315/80R22.5", description: "315/80R22.5 20PR PRUEBA" })]);
  const client = new FakeWhatsAppClient();
  const portal = JsonPortalStore.memory();
  await portal.upsertUser({ nombre: "Vico Vendedor", whatsapp: FRANK, rol: "vendedor" });
  await portal.upsertUser({ nombre: "Otro Vendedor", whatsapp: OTRO, rol: "vendedor" });
  const b = new BotHandler({ client, store, settings: SETTINGS, portalStore: portal });
  const ask = async (from: string, body: string) => {
    const before = client.sent.length;
    await b.handle(text(from, body));
    return client.sent.slice(before).map((m) => m.body ?? "");
  };
  return { store, ask };
}

const REQUEST = "Michelin 11R22.5 XZE2+ x4 para Transportes ABC, juan@abc.com";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("aviso de stock propio desactualizado al cotizar", () => {
  it("una línea al final de las opciones, una vez al día por vendedor; al día siguiente, otra vez", async () => {
    const { ask } = await bot("2026-11-23");
    const first = await ask(FRANK, REQUEST);
    expect(first).toHaveLength(1);
    expect(first[0].endsWith(`\n\n${NOTICE}`)).toBe(true);
    await ask(FRANK, "cancelar");
    const second = await ask(FRANK, REQUEST);
    expect(second[0]).not.toContain("Ojo: stock propio");
    // otro vendedor, el mismo día: a él también
    expect((await ask(OTRO, REQUEST))[0]).toContain(NOTICE);
    // el día siguiente (05/12 en Lima): hace 12 días
    vi.setSystemTime(new Date("2026-12-05T15:00:00Z"));
    await ask(FRANK, "cancelar");
    expect((await ask(FRANK, REQUEST))[0]).toContain("⚠️ Ojo: stock propio del 23/11 (hace 12 días).");
  });

  it("la cotización no cambia: el mensaje es el mismo que con el stock al día, más la línea", async () => {
    const stale = (await (await bot("2026-11-23")).ask(FRANK, REQUEST))[0];
    const fresh = (await (await bot("2026-12-01")).ask(FRANK, REQUEST))[0];
    expect(fresh).not.toContain("Ojo: stock propio");
    expect(stale).toBe(`${fresh}\n\n${NOTICE}`);
  });

  it("sin stock cargado no hay aviso (lo que falta se ve con `datos`)", async () => {
    const { ask } = await bot(null);
    expect((await ask(FRANK, REQUEST))[0]).not.toContain("Ojo");
  });

  it("con el umbral de config: 7 días justos todavía no avisa; el aviso se puede apagar", async () => {
    const store = JsonStore.memory();
    await store.upsertRows([row("s1", { priceDate: "2026-11-27" })]);
    expect(await staleStockNotice(store, FRANK, { umbral: 7, now: NOW })).toBeNull();
    expect(await staleStockNotice(store, FRANK, { umbral: 6, now: NOW })).toBe("⚠️ Ojo: stock propio del 27/11 (hace 7 días).");
    expect(await staleStockNotice(store, OTRO, { umbral: 6, now: NOW, enabled: false })).toBeNull();
    expect(latestStockDate(await store.dataSummary())).toBe("2026-11-27");
  });

  it("un error del store no rompe la cotización", async () => {
    const store = Object.assign(JsonStore.memory(), { dataSummary: async () => Promise.reject(new Error("db down")) });
    const logs: string[] = [];
    expect(await staleStockNotice(store, FRANK, { umbral: 7, now: NOW, log: (m) => logs.push(m) })).toBeNull();
    expect(logs[0]).toContain("db down");
  });
});
