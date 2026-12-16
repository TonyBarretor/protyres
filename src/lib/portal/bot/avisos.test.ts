/**
 * Corrida S, parte 4 — comando `avisos` / `activar avisos`: responde con el enlace de entrada que lleva a /portal/avisos
 * y los pasos para iPhone y Android. Quien no es del portal sigue al cotizador como siempre.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JsonStore } from "../../store/json-store";
import { FakeWhatsAppClient } from "../../whatsapp/client";
import { BotHandler } from "../../whatsapp/handler";
import type { InboundMessage } from "../../whatsapp/webhook";
import { SETTINGS } from "../datos/__fixtures__/data";
import { JsonPortalStore } from "../store/json-portal-store";
import { PORTAL_HELP } from "./commands/ayuda";
import { parsePortalCommand, routeIntent } from "./router";

const VENDEDOR = "51900000001";
let seq = 0;
const text = (from: string, body: string): InboundMessage => ({ id: `wamid.avisos${++seq}`, from, timestamp: "1", type: "text", text: body, forwarded: false });
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ["PORTAL_BASE_URL", "LLM_DISABLED", "PORTAL_SESSION_SECRET"]) saved[k] = process.env[k];
  process.env.PORTAL_BASE_URL = "https://portal.demo";
  process.env.LLM_DISABLED = "1";
  process.env.PORTAL_SESSION_SECRET = "secreto-de-prueba-0123456789abcdef";
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("router", () => {
  it("`avisos` y sus formas; con más texto no es el comando", () => {
    for (const t of ["avisos", "Avisos", "activar avisos", "Activar avisos en el teléfono", "mis avisos", "recibir avisos en mi celular", "quiero avisos"]) expect(parsePortalCommand(t)?.name, t).toBe("avisos");
    for (const t of ["avisos de ZBUSS", "avisos 295/80R22.5 x4", "avisame mañana"]) expect(parsePortalCommand(t)?.name ?? null, t).not.toBe("avisos");
    expect(routeIntent({ text: "activar avisos", state: "idle", isPortalUser: true }).intent).toBe("portal_command");
    expect(routeIntent({ text: "avisos", state: "idle", isPortalUser: false }).intent).toBe("passthrough");
  });

  it("está en la ayuda del portal", () => {
    expect(PORTAL_HELP).toContain("*avisos*");
  });
});

describe("comando avisos", () => {
  it("responde con el enlace de entrada que lleva a Avisos y los pasos de iPhone y Android", async () => {
    const portal = JsonPortalStore.memory();
    await portal.upsertUser({ nombre: "Frank Vendedor", whatsapp: VENDEDOR, rol: "vendedor" });
    const client = new FakeWhatsAppClient();
    const bot = new BotHandler({ client, store: JsonStore.memory(), settings: SETTINGS, portalStore: portal });
    await bot.handle(text(VENDEDOR, "activar avisos"));
    const body = client.sent.map((m) => m.body ?? "").join("\n");
    expect(body).toContain("*Avisos en tu teléfono*");
    expect(body).toMatch(/https:\/\/portal\.demo\/portal\/login\?t=[^&\s]+&next=%2Fportal%2Favisos/);
    expect(body).toContain("Añadir a pantalla de inicio");
    expect(body).toContain("iOS 16.4");
    expect(body).toContain("Instalar app");
  });
});
