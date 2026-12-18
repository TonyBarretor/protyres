/**
 * Corrida U (4) — `sector <empresa> <sector>` por el bot, escrito y por voz: confirma el sector (exacto o aproximado),
 * `sector <empresa>` muestra el sugerido y ofrece la lista, la lista vuelve como comando, el permiso (su vendedor o el
 * supervisor) y que el router no le roba un pedido al cotizador. Empresas inventadas.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SettingsSchema, type Settings } from "../../settings";
import { JsonStore } from "../../store/json-store";
import { FakeWhatsAppClient } from "../../whatsapp/client";
import { BotHandler } from "../../whatsapp/handler";
import { parseWebhook, type InboundMessage } from "../../whatsapp/webhook";
import { JsonPortalStore } from "../store";
import { PORTAL_HELP } from "./commands/ayuda";
import { splitSector } from "./commands/sector";
import { configureReportBot } from "./report";
import { parsePortalCommand } from "./router";

const settings: Settings = SettingsSchema.parse({
  company: { name: "Professional Tyres", tradeName: "360° Tyres", signatureName: "360 by Professional Tyres", taxId: "RUC: 20565716396" },
  pricing: { currency: "USD", taxPct: 18, own: { pricesIncludeTax: true, maxDiscountPct: 20, defaultDiscountPct: 0 }, provider: { marginPct: 15, pricesIncludeTax: false }, exchangeRates: { PEN: 3.75 }, stalePriceDays: 30 },
  quote: { numberFormat: "COT-{NNNN}", counterStart: 1, validityDays: 7 },
  salespeople: { "51900000001": { name: "Frank Rodríguez" } },
});

const FRANK = "51900000001";
const OTRO = "51900000003";
const ZETA = "20999300055";
const AJENA = "20999300066";

let seq = 0;
let client: FakeWhatsAppClient;
let portal: JsonPortalStore;
let prices: JsonStore;
let bot: BotHandler;
let ids: Record<string, number>;
const saved: Record<string, string | undefined> = {};

const textMsg = (body: string, from = FRANK): InboundMessage => ({ id: `wamid.s${++seq}`, from, timestamp: "1", type: "text", text: body, forwarded: false });
const audioMsg = (from = FRANK): InboundMessage => ({ id: `wamid.s${++seq}`, from, timestamp: "1", type: "audio", forwarded: false, media: { id: `aud-${seq}`, mimeType: "audio/ogg; codecs=opus" } });
function press(title: string): InboundMessage {
  const last = client.interactives().at(-1);
  if (!last) throw new Error("no hubo interactivo");
  const hit = last.type === "button" ? last.buttons.find((b) => b.title === title) : last.sections.flatMap((s) => s.rows).find((r) => r.title === title);
  if (!hit) throw new Error(`no hay botón ${title}`);
  const interactive = last.type === "button" ? { type: "button_reply", button_reply: { id: hit.id, title: hit.title } } : { type: "list_reply", list_reply: { id: hit.id, title: hit.title } };
  const payload = { object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { messages: [{ id: `wamid.s${++seq}`, from: FRANK, timestamp: "1", type: "interactive", interactive }] } }] }] };
  return parseWebhook(payload).messages[0];
}
const say = async (m: InboundMessage | string): Promise<string> => {
  const before = client.sent.length;
  await bot.handle(typeof m === "string" ? textMsg(m) : m);
  return client.sent
    .slice(before)
    .filter((x) => x.kind === "text" || x.kind === "interactive")
    .map((x) => x.body ?? "")
    .join("\n---\n");
};

function fakeDeepgram(queue: string[]): typeof fetch {
  return (async () => {
    const transcript = queue.shift() ?? "";
    return new Response(JSON.stringify({ metadata: { duration: 6 }, results: { channels: [{ alternatives: [{ transcript, confidence: 0.95 }] }] } }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
}

beforeEach(async () => {
  for (const k of ["PORTAL_SESSION_SECRET", "PORTAL_BASE_URL", "LLM_DISABLED", "DEEPGRAM_API_KEY", "PHOTOS_DISABLED"]) saved[k] = process.env[k];
  process.env.PORTAL_SESSION_SECRET = "test-secret-0123456789abcdef";
  process.env.PORTAL_BASE_URL = "https://portal.example.pe";
  process.env.LLM_DISABLED = "1";
  process.env.PHOTOS_DISABLED = "1";
  delete process.env.DEEPGRAM_API_KEY;
  client = new FakeWhatsAppClient();
  prices = JsonStore.memory();
  portal = JsonPortalStore.memory();
  const frank = await portal.upsertUser({ nombre: "Frank Rodríguez", whatsapp: FRANK, rol: "vendedor" });
  const otro = await portal.upsertUser({ nombre: "Otro Vendedor", whatsapp: OTRO, rol: "vendedor" });
  const r = await portal.upsertCompanies([
    { ruc: ZETA, razonSocial: "TRANSPORTES ZETA BUS S.A.C.", sector: "pasajeros", departamento: "LIMA", unidades: 40, llantasPiso: 240 },
    { ruc: AJENA, razonSocial: "CARGAS AJENAS PRUEBA S.A.C.", sector: "carga", departamento: "LIMA", unidades: 20, llantasPiso: 200 },
  ]);
  ids = r.ids;
  await portal.setOwner(ids[ZETA], frank.id);
  await portal.setOwner(ids[AJENA], otro.id);
  await portal.setSectoresSugeridos([{ companyId: ids[ZETA], sector: "pasajeros", motivo: "su flota está en el padrón de pasajeros del MTC" }]);
  configureReportBot({ llm: null, logMessage: (e) => prices.logMessage(e), downloadMedia: async () => ({ data: Buffer.from("OggS-fake"), mimeType: "audio/ogg; codecs=opus" }) });
  bot = new BotHandler({ client, store: prices, settings, portalStore: portal });
});

afterEach(() => {
  configureReportBot(null);
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("router", () => {
  it("reconoce sector al inicio, escrito o dictado; no le roba un pedido ni un campo al cotizador", () => {
    expect(parsePortalCommand("sector zeta bus minería")).toEqual({ name: "sector", args: "zeta bus minería" });
    expect(parsePortalCommand("Sector de Zeta Bus, construcción")).toEqual({ name: "sector", args: "de Zeta Bus, construcción" });
    expect(parsePortalCommand("El sector de Zeta Bus es minería")?.name).toBe("sector");
    expect(parsePortalCommand("Cambia el sector de Zeta Bus a minería")?.name).toBe("sector");
    expect(parsePortalCommand("ponle sector minería a Zeta Bus")?.name).toBe("sector");
    expect(parsePortalCommand("sector: minería")).toBeNull();
    expect(parsePortalCommand("sector minero 295/80R22.5 x4")).toBeNull();
    expect(parsePortalCommand("visité Zeta Bus, son del sector minero")?.name).not.toBe("sector");
    expect(PORTAL_HELP).toContain("*sector ZBUSS minería*");
  });

  it("splitSector: el sector al final (una a tres palabras) o al principio con «a»", () => {
    expect(splitSector("zeta bus minería")).toEqual({ query: "zeta bus", sector: "mineria" });
    expect(splitSector("de Zeta Bus, carga general")).toEqual({ query: "Zeta Bus", sector: "carga_general" });
    expect(splitSector("de Zeta Bus es construcción")).toEqual({ query: "Zeta Bus", sector: "construccion" });
    expect(splitSector("de Zeta Bus a courier y distribución")).toEqual({ query: "Zeta Bus", sector: "courier" });
    expect(splitSector("minería a Zeta Bus")).toEqual({ query: "Zeta Bus", sector: "mineria" });
    expect(splitSector("zeta bus")).toEqual({ query: "zeta bus", sector: null });
    expect(splitSector("transportes cargo")).toEqual({ query: "transportes cargo", sector: null });
  });
});

describe("sector por el bot", () => {
  it("`sector zeta bus minería` lo confirma (con nota en la actividad)", async () => {
    expect(await say("sector zeta bus minería")).toContain("✔ *TRANSPORTES ZETA BUS* queda en el sector *Minería*.");
    expect((await portal.getCompany(ids[ZETA]))?.sectorConfirmado).toBe("mineria");
    const acts = await portal.listActivities({ companyId: ids[ZETA] });
    expect(acts.find((a) => a.data?.evento === "sector")).toMatchObject({ canal: "whatsapp", texto: "Sector: Minería" });
  });

  it("`sector zeta bus` muestra el sugerido con su motivo y la lista; elegir de la lista lo confirma", async () => {
    const out = await say("sector zeta bus");
    expect(out).toContain("*TRANSPORTES ZETA BUS*: sector *Pasajeros* _(sugerido: su flota está en el padrón de pasajeros del MTC)_.");
    const list = client.interactives().at(-1)!;
    expect(list.type).toBe("list");
    if (list.type === "list") expect(list.sections.flatMap((s) => s.rows).length).toBeLessThanOrEqual(10);
    expect(await say(press("Construcción"))).toContain("queda en el sector *Construcción*");
    expect((await portal.getCompany(ids[ZETA]))?.sectorConfirmado).toBe("construccion");
  });

  it("`sector zeta bus sin clasificar` vuelve al sugerido", async () => {
    await say("sector zeta bus minería");
    expect(await say("sector zeta bus sin clasificar")).toContain("sector sin confirmar (se muestra el sugerido: *Pasajeros*)");
    expect((await portal.getCompany(ids[ZETA]))?.sectorConfirmado).toBeNull();
  });

  it("un vendedor no cambia el sector de una empresa de otro", async () => {
    expect(await say("sector cargas ajenas minería")).toContain("Solo el dueño de la empresa (o el supervisor) puede cambiar su sector.");
    expect((await portal.getCompany(ids[AJENA]))?.sectorConfirmado).toBeNull();
  });

  it("sin empresa explica cómo se usa", async () => {
    expect(await say("sector minería")).toContain("Escríbelo así: *sector ZBUSS minería*");
  });

  it("por voz: «Cambia el sector de Zeta Bus a minerías» (Deepgram oyó otra cosa) se entiende aproximado; canal voz", async () => {
    process.env.DEEPGRAM_API_KEY = "dg-test";
    configureReportBot({ llm: null, logMessage: (e) => prices.logMessage(e), deepgramFetch: fakeDeepgram(["Cambia el sector de Zeta Bus a minerías."]), downloadMedia: async () => ({ data: Buffer.from("OggS-fake"), mimeType: "audio/ogg; codecs=opus" }) });
    const out = await say(audioMsg());
    expect(out).toContain("queda en el sector *Minería*");
    expect((await portal.getCompany(ids[ZETA]))?.sectorConfirmado).toBe("mineria");
    const acts = await portal.listActivities({ companyId: ids[ZETA] });
    expect(acts.find((a) => a.data?.evento === "sector")?.canal).toBe("voz");
  });
});
