/**
 * Corrida P — el bot no repite personas ni lugares: el reporte por voz con alguien que ya está (mismo celular) lo
 * actualiza; con duda ("Carlos" y ya está "Carlos Quispe") pregunta "¿Es la misma persona?" con botones; `decisor` y
 * `contacto` igual; el mismo lugar dicho otra vez completa el que ya estaba. Empresas inventadas.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SettingsSchema, type Settings } from "../../settings";
import { JsonStore } from "../../store/json-store";
import { FakeWhatsAppClient } from "../../whatsapp/client";
import { BotHandler } from "../../whatsapp/handler";
import { parseWebhook, type InboundMessage } from "../../whatsapp/webhook";
import { JsonPortalStore } from "../store";
import { configureReportBot } from "./report";

const settings: Settings = SettingsSchema.parse({
  company: { name: "Professional Tyres", tradeName: "360° Tyres", signatureName: "360 by Professional Tyres", taxId: "RUC: 20565716396" },
  pricing: { currency: "USD", taxPct: 18, own: { pricesIncludeTax: true, maxDiscountPct: 20, defaultDiscountPct: 0 }, provider: { marginPct: 15, pricesIncludeTax: false }, exchangeRates: { PEN: 3.75 }, stalePriceDays: 30 },
  quote: { numberFormat: "COT-{NNNN}", counterStart: 1, validityDays: 7 },
  salespeople: { "51900000001": { name: "Frank Rodríguez" } },
});
const FRANK = "51900000001";
const ZETA = "20999000155";
let seq = 0;
let client: FakeWhatsAppClient;
let portal: JsonPortalStore;
let prices: JsonStore;
let bot: BotHandler;
let zeta: number;
const saved: Record<string, string | undefined> = {};

const textMsg = (body: string): InboundMessage => ({ id: `wamid.r${++seq}`, from: FRANK, timestamp: "1", type: "text", text: body, forwarded: false });
const audioMsg = (): InboundMessage => ({ id: `wamid.r${++seq}`, from: FRANK, timestamp: "1", type: "audio", forwarded: false, media: { id: `aud-${seq}`, mimeType: "audio/ogg; codecs=opus" } });
function press(title: string): InboundMessage {
  const last = client.interactives().at(-1);
  if (!last || last.type !== "button") throw new Error("no hubo botones");
  const hit = last.buttons.find((b) => b.title === title);
  if (!hit) throw new Error(`no hay botón ${title}`);
  const payload = { object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { messages: [{ id: `wamid.r${++seq}`, from: FRANK, timestamp: "1", type: "interactive", interactive: { type: "button_reply", button_reply: { id: hit.id, title: hit.title } } }] } }] }] };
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
  return (async () => new Response(JSON.stringify({ metadata: { duration: 6 }, results: { channels: [{ alternatives: [{ transcript: queue.shift() ?? "", confidence: 0.95 }] }] } }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
}
const voz = (said: string) => configureReportBot({ llm: null, logMessage: (e) => prices.logMessage(e), deepgramFetch: fakeDeepgram([said]), downloadMedia: async () => ({ data: Buffer.from("OggS-fake"), mimeType: "audio/ogg; codecs=opus" }) });

beforeEach(async () => {
  for (const k of ["PORTAL_SESSION_SECRET", "PORTAL_BASE_URL", "LLM_DISABLED", "DEEPGRAM_API_KEY", "PHOTOS_DISABLED"]) saved[k] = process.env[k];
  process.env.PORTAL_SESSION_SECRET = "test-secret-0123456789abcdef";
  process.env.PORTAL_BASE_URL = "https://portal.example.pe";
  process.env.LLM_DISABLED = "1";
  process.env.PHOTOS_DISABLED = "1";
  process.env.DEEPGRAM_API_KEY = "dg-test";
  client = new FakeWhatsAppClient();
  prices = JsonStore.memory();
  portal = JsonPortalStore.memory();
  const frank = await portal.upsertUser({ nombre: "Frank Rodríguez", whatsapp: FRANK, rol: "vendedor" });
  zeta = (await portal.upsertCompanies([{ ruc: ZETA, razonSocial: "TRANSPORTES ZETA REPETIDA S.A.C.", sector: "pasajeros", departamento: "LIMA", unidades: 40, llantasPiso: 240 }])).ids[ZETA];
  await portal.setOwner(zeta, frank.id);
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

describe("personas repetidas por el bot", () => {
  it("reporte por voz con alguien que ya está (mismo celular): lo actualiza, suma el papel y deja el cargo nuevo", async () => {
    await portal.addContact({ companyId: zeta, nombre: "Carlos Quispe", cargo: "Jefe de flota", telefono: "987654321", papeles: ["influye"] });
    voz("Visité Zeta Repetida; las llantas las ve el jefe de mantenimiento, Carlos Quispe, su celular es 987 654 321.");
    await say(audioMsg());
    const ok = await say(press("Sí, guardar"));
    expect(ok).toContain("• Contacto actualizado: Carlos Quispe (Jefe de mantenimiento) · Influye, Usa las llantas · 987654321");
    const ps = await portal.listContacts(zeta);
    expect(ps).toHaveLength(1);
    expect(ps[0]).toMatchObject({ cargo: "Jefe de mantenimiento", papeles: ["influye", "usa"] });
  });

  it("con duda pregunta «¿Es la misma persona?»: *Sí* la actualiza; *No* crea otra", async () => {
    await portal.addContact({ companyId: zeta, nombre: "Carlos Quispe", cargo: "Jefe de flota", telefono: "987654321" });
    voz("Visité Zeta Repetida; las llantas las ve el llantero, Carlos.");
    await say(audioMsg());
    const ok = await say(press("Sí, guardar"));
    expect(ok).toContain("✔ Guardado: visita");
    expect(ok).toContain("es la misma persona que *Carlos Quispe* (Jefe de flota, 987654321)?");
    expect(await portal.listContacts(zeta)).toHaveLength(1);
    expect(await say(press("Sí, es la misma"))).toContain("✔ Actualicé a *Carlos Quispe* · Usa las llantas.");
    expect(await portal.listContacts(zeta)).toHaveLength(1);
    // otra vez, y ahora es otra persona
    await say("decisor zeta repetida Carlos, gerente");
    expect((await say(press("No, es otra"))).replace(/\n/g, " ")).toContain("✔ Guardé a *Carlos* como otra persona");
    expect((await portal.listContacts(zeta)).map((c) => c.nombre).sort()).toEqual(["Carlos", "Carlos Quispe"]);
  });

  it("`contacto` con el mismo celular actualiza; `decisor` con el mismo nombre lo marca sin crear otro", async () => {
    await portal.addContact({ companyId: zeta, nombre: "Luis Ramos", telefono: "912345678" });
    expect(await say("contacto zeta repetida: Luis R., logística, 912 345 678")).toContain("ya estaba en *TRANSPORTES ZETA REPETIDA S.A.C.*: lo actualicé");
    expect(await say("decisor zeta repetida Luis Ramos, gerente general")).toContain("✔ *Luis Ramos* queda como decisor principal");
    const ps = await portal.listContacts(zeta);
    expect(ps).toHaveLength(1);
    expect(ps[0]).toMatchObject({ nombre: "Luis Ramos", decisorPrincipal: true });
  });

  it("el mismo lugar dicho otra vez (misma dirección) completa el que ya estaba", async () => {
    await portal.addPlace({ companyId: zeta, tipo: "otro", direccion: "Antigua Panamericana Sur km 38", origen: "operacion" });
    const out = await say("lugar zeta repetida: patio, Antigua Panamericana Sur kilómetro 38, Lurín, portón azul");
    expect(out).toContain("Lugar guardado");
    const ls = await portal.listPlaces(zeta);
    expect(ls).toHaveLength(1);
    expect(ls[0]).toMatchObject({ tipo: "patio", distrito: "Lurín", referencia: "Portón azul" });
  });
});
