/**
 * Corrida O — comando `datos` (supervisor y administrador): el resumen del inventario en pocas líneas con el enlace a
 * /portal/datos; al vendedor, una línea amable. No choca con el cotizador ni con un pedido ("datos del cliente: …").
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JsonStore } from "../../store/json-store";
import { FakeWhatsAppClient } from "../../whatsapp/client";
import { BotHandler } from "../../whatsapp/handler";
import type { InboundMessage } from "../../whatsapp/webhook";
import { CUSTOMERS, partialStores, SETTINGS } from "../datos/__fixtures__/data";
import { JsonPortalStore } from "../store/json-portal-store";
import { PORTAL_HELP } from "./commands/ayuda";
import { configureDatosBot, DATOS_SOLO_SUPERVISOR } from "./commands/datos";
import { parsePortalCommand, routeIntent } from "./router";

const ADMIN = "51900000009";
const VENDEDOR = "51900000001";
const SUPERVISOR = "51900000003";
let seq = 0;
const text = (from: string, body: string): InboundMessage => ({ id: `wamid.datos${++seq}`, from, timestamp: "1", type: "text", text: body, forwarded: false });
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ["PORTAL_BASE_URL", "LLM_DISABLED"]) saved[k] = process.env[k];
  process.env.PORTAL_BASE_URL = "https://portal.demo";
  process.env.LLM_DISABLED = "1";
});
afterEach(() => {
  configureDatosBot(null);
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

async function setup(prices: JsonStore, portal: JsonPortalStore) {
  configureDatosBot({ priceStore: prices, settings: { ...SETTINGS, customers: CUSTOMERS } });
  const client = new FakeWhatsAppClient();
  const bot = new BotHandler({ client, store: prices, settings: SETTINGS, portalStore: portal });
  const say = async (from: string, body: string) => {
    const before = client.sent.length;
    await bot.handle(text(from, body));
    return client.sent.slice(before).map((m) => m.body ?? "");
  };
  return { say };
}

describe("router", () => {
  it("`datos` y sus formas; nunca un pedido, un campo ni una respuesta con más texto", () => {
    for (const t of ["datos", "Datos", "datos del sistema", "estado de los datos", "¿Qué datos hay cargados?", "que datos tenemos"]) expect(parsePortalCommand(t)?.name, t).toBe("datos");
    for (const t of ["datos del cliente: Juan Pérez", "datos: RUC 20100000001", "datos del cliente", "datos de entrega en Lurín", "Transportes Demo\ndatos", "datos 295/80R22.5 x4"]) expect(parsePortalCommand(t), t).toBeNull();
    expect(routeIntent({ text: "datos", state: "idle", isPortalUser: true }).intent).toBe("portal_command");
    // quien no es del portal sigue al cotizador como siempre
    expect(routeIntent({ text: "datos", state: "idle", isPortalUser: false }).intent).toBe("passthrough");
  });

  it("está en la ayuda del portal", () => {
    expect(PORTAL_HELP).toContain("*datos* (supervisor y administrador)");
  });
});

describe("comando datos", () => {
  it("base parcial, administrador: el resumen en pocas líneas con lo desactualizado y el enlace", async () => {
    const { prices, portal } = await partialStores();
    const { say } = await setup(prices, portal);
    const out = await say(ADMIN, "datos");
    expect(out).toHaveLength(1);
    const body = out[0];
    expect(body).toMatch(/^🗂️ \*Datos del sistema\* \(\d{2}\/\d{2}\)/);
    expect(body).toContain("*Stock propio*: 2 productos · 36 unidades, del 23/11");
    expect(body).toContain("🔴 *Ventas reales*: Nunca se cargó el reporte de Odoo — falta cargar");
    expect(body).toContain("Detalle y subir archivos: https://portal.demo/portal/datos");
    expect(body.split("\n").length).toBeLessThanOrEqual(16);
  });

  it("base vacía: dice qué falta cargar", async () => {
    const portal = JsonPortalStore.memory();
    await portal.upsertUser({ nombre: "Sofi Supervisora", whatsapp: SUPERVISOR, rol: "supervisor" });
    const { say } = await setup(JsonStore.memory(), portal);
    const body = (await say(SUPERVISOR, "datos del sistema"))[0];
    expect(body).toContain("🔴 *Stock propio*: Sin stock cargado — falta cargar");
    expect(body).toMatch(/🔴 \d+ por cargar/);
  });

  it("base completa: todo al día en una línea", async () => {
    const { prices, portal } = await partialStores();
    await prices.upsertRows([]);
    const { say } = await setup(prices, portal);
    // stock y lista del proveedor de hoy; ventas, SUNAT, contactos y lo demás cargados
    const today = new Date().toISOString().slice(0, 10);
    const { row } = await import("../datos/__fixtures__/data");
    await prices.upsertRows([row("p1", { priceDate: today, sourceRef: `STOCK_PROTYRES_${today.slice(8, 10)}${today.slice(5, 7)}${today.slice(0, 4)}.pdf` })]);
    const body = (await say(ADMIN, "datos"))[0];
    expect(body).toContain("🟢 *Stock propio*: 1 producto · 10 unidades");
    expect(body).not.toContain("— desactualizado");
  });

  it("vendedor: una línea amable, sin datos", async () => {
    const { prices, portal } = await partialStores();
    const { say } = await setup(prices, portal);
    expect(await say(VENDEDOR, "datos")).toEqual([DATOS_SOLO_SUPERVISOR]);
  });

  it("una línea de pedido con «datos» sigue al cotizador", async () => {
    const { prices, portal } = await partialStores();
    const { say } = await setup(prices, portal);
    const out = await say(ADMIN, "Transportes Demo, datos del cliente: Juan\n295/80R22.5 x4");
    expect(out.join("\n")).not.toContain("Datos del sistema");
  });
});
