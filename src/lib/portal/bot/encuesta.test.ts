/**
 * Corrida N — `encuesta <empresa>` y `encuestas` en el bot (encuesta de valor). Empresas, contactos y usuarios inventados.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SettingsSchema, type Settings } from "../../settings";
import { JsonStore } from "../../store/json-store";
import { FakeWhatsAppClient } from "../../whatsapp/client";
import { BotHandler } from "../../whatsapp/handler";
import type { InboundMessage } from "../../whatsapp/webhook";
import { ensureValueLink } from "../survey/valor/tokens";
import { FX_ENV, inviteFixture, type InviteFixture } from "../survey/valor/invites.fixture";
import { PORTAL_HELP } from "./commands/ayuda";
import { configureReportBot } from "./report";
import { parsePortalCommand, routeIntent } from "./router";

const settings: Settings = SettingsSchema.parse({
  company: { name: "Professional Tyres", tradeName: "360° Tyres", signatureName: "360 by Professional Tyres", taxId: "RUC: 20565716396" },
  pricing: { currency: "USD", taxPct: 18, own: { pricesIncludeTax: true, maxDiscountPct: 20, defaultDiscountPct: 0 }, provider: { marginPct: 15, pricesIncludeTax: false }, exchangeRates: { PEN: 3.75 }, stalePriceDays: 30 },
  quote: { numberFormat: "COT-{NNNN}", counterStart: 1, validityDays: 7 },
  salespeople: { "51900000001": { name: "Frank Prueba" } },
});
let seq = 0;
const text = (from: string, body: string): InboundMessage => ({ id: `wamid.enc${++seq}`, from, timestamp: "1", type: "text", text: body, forwarded: false });

let client: FakeWhatsAppClient;
let f: InviteFixture;
let bot: BotHandler;
const saved: Record<string, string | undefined> = {};

beforeEach(async () => {
  for (const k of ["PORTAL_SESSION_SECRET", "PORTAL_BASE_URL", "LLM_DISABLED", "DEEPGRAM_API_KEY"]) saved[k] = process.env[k];
  process.env.PORTAL_SESSION_SECRET = FX_ENV.PORTAL_SESSION_SECRET;
  process.env.PORTAL_BASE_URL = FX_ENV.PORTAL_BASE_URL;
  process.env.LLM_DISABLED = "1";
  delete process.env.DEEPGRAM_API_KEY;
  client = new FakeWhatsAppClient();
  f = await inviteFixture();
  bot = new BotHandler({ client, store: JsonStore.memory(), settings, portalStore: f.store });
});

afterEach(() => {
  configureReportBot({});
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const textsTo = (to: string) => client.sent.filter((m) => m.to === to && m.kind === "text").map((m) => (m as { body: string }).body);

describe("router", () => {
  it("`encuesta <empresa>` y `encuestas`; no se roban un pedido ni un reporte", () => {
    expect(parsePortalCommand("encuesta alfa")).toEqual({ name: "encuesta", args: "alfa" });
    expect(parsePortalCommand("Encuesta para Transportes Alfa")).toEqual({ name: "encuesta", args: "Transportes Alfa" });
    expect(parsePortalCommand("encuestas")).toEqual({ name: "encuestas", args: "" });
    expect(parsePortalCommand("avance de encuestas")?.name).toBe("encuestas");
    expect(parsePortalCommand("avance")?.name).toBe("avance");
    // sola: dice cómo se usa (antes caía al cotizador: "No encontré ninguna medida…")
    expect(parsePortalCommand("encuesta")).toEqual({ name: "encuesta", args: "" });
    expect(parsePortalCommand("encuesta de valor")).toEqual({ name: "encuesta", args: "" });
    expect(parsePortalCommand("encuesta: Juan")).toBeNull();
    expect(parsePortalCommand("encuesta alfa 295/80R22.5 x4")).toBeNull();
    expect(routeIntent({ text: "encuesta alfa", state: "idle", isPortalUser: true }).intent).toBe("portal_command");
    // quien no es del portal: sigue al cotizador como siempre
    expect(routeIntent({ text: "encuesta alfa", state: "idle", isPortalUser: false }).intent).toBe("passthrough");
  });
  it("está en la ayuda", () => {
    expect(PORTAL_HELP).toContain("*encuesta ZBUSS*");
    expect(PORTAL_HELP).toContain("*encuestas*");
  });
});

describe("`encuesta <empresa>`", () => {
  it("aviso y, aparte, el texto con el enlace personal para reenviar; queda registrada la invitación por WhatsApp", async () => {
    await bot.handle(text(f.frank.whatsapp!, "encuesta transportes alfa"));
    const out = textsTo(f.frank.whatsapp!);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain("*Encuesta de valor* — TRANSPORTES ALFA S.A.C.");
    expect(out[0]).toContain("Reenvía a Ana Alfa (987 654 321)");
    expect(out[0]).toContain("registrada como invitada por WhatsApp");
    const url = (await ensureValueLink(f.store, f.ids.alfa, { env: FX_ENV })).url;
    expect(out[1]).toContain(url);
    expect(out[1]).toMatch(/^Estimado\/a Ana Alfa:/);
    expect(out[1]).toContain("Frank Prueba\nAsesor comercial · 360 Tyres\nCelular: 900 000 001");
    expect(out[1]).not.toContain("*");
    const inv = await f.store.listValueInvites({ companyIds: [f.ids.alfa] });
    expect(inv.map((i) => [i.canal, i.tipo, i.userId])).toEqual([["whatsapp", "invitacion", f.frank.id]]);
    // otra vez el mismo día: mismo enlace y no registra otra invitación
    await bot.handle(text(f.frank.whatsapp!, "encuesta alfa"));
    expect(textsTo(f.frank.whatsapp!).at(-1)).toContain(url);
    expect(await f.store.listValueInvites({ companyIds: [f.ids.alfa] })).toHaveLength(1);
  });
  it("a los 5 días da el recordatorio (más corto) y lo registra una sola vez", async () => {
    await f.store.recordValueInvites([{ companyId: f.ids.alfa, canal: "correo_cco", tipo: "invitacion", at: new Date(Date.now() - 6 * 86_400_000) }]);
    await bot.handle(text(f.frank.whatsapp!, "encuesta alfa"));
    const [aviso, msg] = textsTo(f.frank.whatsapp!).slice(-2);
    expect(aviso).toContain("recordatorio");
    expect(msg).toContain("Hace unos días le pedimos 3 minutos");
    await bot.handle(text(f.frank.whatsapp!, "encuesta alfa"));
    expect(textsTo(f.frank.whatsapp!).at(-1)).not.toContain("Hace unos días");
    expect((await f.store.listValueInvites({ companyIds: [f.ids.alfa] })).map((i) => i.tipo)).toEqual(["invitacion", "recordatorio"]);
  });
  it("respeta el alcance: el vendedor no envía la de otro; el técnico no entra", async () => {
    await bot.handle(text(f.frank.whatsapp!, "encuesta gamma logistica"));
    expect(textsTo(f.frank.whatsapp!).at(-1)).toContain("no es tuya");
    expect(await f.store.listValueInvites()).toHaveLength(0);
    await bot.handle(text(f.tec.whatsapp!, "encuesta alfa"));
    expect(textsTo(f.tec.whatsapp!).at(-1)).toContain("vendedor, el supervisor y el administrador");
    // el supervisor sí
    await bot.handle(text(f.sup.whatsapp!, "encuesta gamma logistica"));
    expect(textsTo(f.sup.whatsapp!).at(-1)).toContain((await ensureValueLink(f.store, f.ids.gamma, { env: FX_ENV })).url);
  });
});

describe("`encuesta` sola", () => {
  it("explica cómo pedir el enlace (no va al cotizador)", async () => {
    await bot.handle(text(f.frank.whatsapp!, "encuesta"));
    const t = textsTo(f.frank.whatsapp!).join("\n");
    expect(t).toContain("*encuesta ");
    expect(t).not.toContain("medida");
  });
});

describe("`encuestas`", () => {
  it("avance de su alcance: invitados, abrieron, respondieron y tasa", async () => {
    await f.store.recordValueInvites([
      { companyId: f.ids.alfa, canal: "whatsapp", tipo: "invitacion" },
      { companyId: f.ids.beta, canal: "whatsapp", tipo: "invitacion" },
      { companyId: f.ids.gamma, canal: "whatsapp", tipo: "invitacion" },
    ]);
    const r = await f.store.createValueResponse({ origen: "empresa", companyId: f.ids.alfa, respondentHash: "x1" });
    await f.store.saveValueResponse(r.id, { answers: { nps: 10 }, completar: true }, new Date());
    await bot.handle(text(f.frank.whatsapp!, "encuestas"));
    const out = textsTo(f.frank.whatsapp!).at(-1)!;
    expect(out).toContain("tus clientes");
    expect(out).toContain("Clientes reales: 2 (1 con correo o celular, 1 sin ninguno)");
    expect(out).toContain("Invitados: 2 · abrieron: 1 · parciales: 0 · respondieron: 1");
    expect(out).toContain("Tasa de respuesta: *50 %* de los invitados");
    expect(out).toContain("https://portal.ejemplo.pe/portal/encuestas");
    await bot.handle(text(f.sup.whatsapp!, "encuestas"));
    expect(textsTo(f.sup.whatsapp!).at(-1)).toContain("Invitados: 3 · abrieron: 1 · parciales: 0 · respondieron: 1");
  });
});
