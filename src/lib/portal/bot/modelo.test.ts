/**
 * Corrida M (sección 12, punto 5) — el modelo del vehículo por el bot, escrito y por voz (transcripción inyectada):
 * "modelo de la placa ABC-123: Volkswagen 17.230", "los buses Mercedes de ZBUSS son O500", "modelo ZBUSS"; si falta un
 * dato (el modelo o la empresa) pregunta solo eso y acepta la respuesta también por voz. Empresas y placas inventadas.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SettingsSchema, type Settings } from "../../settings";
import { JsonStore } from "../../store/json-store";
import { FakeWhatsAppClient } from "../../whatsapp/client";
import { BotHandler } from "../../whatsapp/handler";
import type { InboundMessage } from "../../whatsapp/webhook";
import { JsonPortalStore } from "../store";
import type { FleetVehicleInput } from "../store/types";
import { PORTAL_HELP } from "./commands/ayuda";
import { compactarDictado, configureModeloBot, parseGrupoModelo, parseModeloArgs } from "./commands/modelo";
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
const RUC = "20999000111";
const AJENA = "20999000222";

let seq = 0;
let client: FakeWhatsAppClient;
let portal: JsonPortalStore;
let prices: JsonStore;
let bot: BotHandler;
let companyId: number;
const saved: Record<string, string | undefined> = {};

const textMsg = (body: string, from = FRANK): InboundMessage => ({ id: `wamid.m${++seq}`, from, timestamp: "1", type: "text", text: body, forwarded: false });
const audioMsg = (from = FRANK): InboundMessage => ({ id: `wamid.m${++seq}`, from, timestamp: "1", type: "audio", forwarded: false, media: { id: `aud-${seq}`, mimeType: "audio/ogg; codecs=opus" } });
const say = async (m: InboundMessage | string): Promise<string> => {
  const before = client.sent.length;
  await bot.handle(typeof m === "string" ? textMsg(m) : m);
  return client.sent
    .slice(before)
    .filter((x) => x.kind === "text" || x.kind === "interactive")
    .map((x) => x.body ?? "")
    .join("\n---\n");
};

/** Deepgram simulado: devuelve las transcripciones en orden. */
const queue: string[] = [];
const fakeDeepgram = (async () => {
  const transcript = queue.shift() ?? "";
  return new Response(JSON.stringify({ metadata: { duration: 6 }, results: { channels: [{ alternatives: [{ transcript, confidence: 0.95 }] }] } }), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;
const voice = (transcript: string): InboundMessage => {
  queue.push(transcript);
  return audioMsg();
};

function veh(cid: number, placa: string, marca: string, clase: string, anio: number, ejes: number): FleetVehicleInput {
  return { companyId: cid, placa, marca, clase, anio, ejes, llantas: 6, llantasFuente: null, pesoBruto: null, chasis: null, departamento: "LIMA", origen: "pasajeros", medidaProbable: "295/80R22.5", confianza: "media" };
}

beforeEach(async () => {
  for (const k of ["PORTAL_SESSION_SECRET", "PORTAL_BASE_URL", "LLM_DISABLED", "DEEPGRAM_API_KEY", "PHOTOS_DISABLED"]) saved[k] = process.env[k];
  process.env.PORTAL_SESSION_SECRET = "test-secret-0123456789abcdef";
  process.env.PORTAL_BASE_URL = "https://portal.example.pe";
  process.env.LLM_DISABLED = "1";
  process.env.PHOTOS_DISABLED = "1";
  process.env.DEEPGRAM_API_KEY = "dg-test";
  queue.length = 0;
  client = new FakeWhatsAppClient();
  prices = JsonStore.memory();
  portal = JsonPortalStore.memory();
  const frank = await portal.upsertUser({ nombre: "Frank Rodríguez", whatsapp: FRANK, rol: "vendedor" });
  const otro = await portal.upsertUser({ nombre: "Otro Vendedor", whatsapp: OTRO, rol: "vendedor" });
  const r = await portal.upsertCompanies([
    { ruc: RUC, razonSocial: "TRANSPORTES PRUEBA BUS S.A.C.", sector: "pasajeros", departamento: "LIMA", unidades: 10 },
    { ruc: AJENA, razonSocial: "CARGAS AJENAS PRUEBA S.A.C.", sector: "carga", departamento: "LIMA", unidades: 1 },
  ]);
  companyId = r.ids[RUC];
  await portal.upsertFleet([
    ...["PBA101", "PBA102", "PBA103", "PBA104", "PBA105", "PBA106"].map((p) => veh(companyId, p, "MERCEDES BENZ", "OMNIBUS", 2018, 2)),
    ...["PBB201", "PBB202", "PBB203"].map((p) => veh(companyId, p, "VOLVO", "OMNIBUS", 2019, 3)),
    veh(companyId, "PBC301", "VOLKSWAGEN", "CAMION", 2015, 2),
    veh(r.ids[AJENA], "AJE001", "SCANIA", "REMOLCADOR", 2020, 3),
  ]);
  await portal.setOwner(companyId, frank.id);
  await portal.setOwner(r.ids[AJENA], otro.id);
  configureModeloBot({ prices: null });
  configureReportBot({ llm: null, logMessage: (e) => prices.logMessage(e), deepgramFetch: fakeDeepgram, downloadMedia: async () => ({ data: Buffer.from("OggS-fake"), mimeType: "audio/ogg; codecs=opus" }) });
  bot = new BotHandler({ client, store: prices, settings, portalStore: portal });
});

afterEach(() => {
  configureReportBot(null);
  configureModeloBot(null);
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const model = async (placa: string) => (await portal.listVehicleModels([placa]))[0] ?? null;

describe("router y lectura de la frase", () => {
  it("reconoce las tres frases y no le roba al cotizador ni a un reporte", () => {
    expect(parsePortalCommand("modelo de la placa ABC-123: Volkswagen 17.230")).toEqual({ name: "modelo", args: "de la placa ABC-123: Volkswagen 17.230" });
    expect(parsePortalCommand("Modelo zbuss")).toEqual({ name: "modelo", args: "zbuss" });
    expect(parsePortalCommand("los buses Mercedes de Zbuss son O500")?.name).toBe("modelo_grupo");
    expect(parsePortalCommand("Las unidades Volvo de Prisma son modelo FH 440")?.name).toBe("modelo_grupo");
    // sin marca de vehículo es un reporte; con medida o cantidad, un pedido; "modelo: …", un campo del cotizador
    expect(parsePortalCommand("los camiones de zbuss son nuevos")).toBeNull();
    expect(parsePortalCommand("modelo flama 66 295/80R22.5")).toBeNull();
    expect(parsePortalCommand("modelo valor 96 x4")).toBeNull();
    expect(parsePortalCommand("modelo: valor 96")).toBeNull();
    // el botón de la lista de modelos de `oc` (id "modelo 2") es su respuesta, no este comando
    expect(parsePortalCommand("modelo 2")).toBeNull();
    expect(PORTAL_HELP).toContain("*modelo ZBUSS*");
  });

  it("placa escrita o dictada, el modelo después; la marca, el tipo, la empresa y el modelo del grupo", () => {
    expect(parseModeloArgs("de la placa ABC-123: Volkswagen 17.230")).toEqual({ kind: "placa", placa: "ABC123", modelo: "Volkswagen 17.230", dijoPlaca: true });
    expect(parseModeloArgs("de la placa a be ce 1 2 3, es el modelo 17 230")).toMatchObject({ placa: "ABC123", modelo: "17 230" });
    expect(parseModeloArgs("de la placa")).toMatchObject({ kind: "placa", placa: null });
    expect(parseModeloArgs("de zbuss")).toEqual({ kind: "empresa", query: "zbuss" });
    expect(parseGrupoModelo("los buses Mercedes de Zbuss son O500")).toEqual({ marca: "mercedes", clases: ["OMNIBUS"], query: "zbuss", modelo: "O500" });
    expect(parseGrupoModelo("los Mercedes Benz de Transportes Prueba Bus son del modelo O 500 U.")).toEqual({ marca: "mercedes benz", clases: null, query: "transportes prueba bus", modelo: "O 500 U" });
    expect(parseGrupoModelo("los Volvo son B7R")).toMatchObject({ marca: "volvo", query: "", modelo: "B7R" });
    expect(compactarDictado("o 500")).toBe("O500");
    expect(compactarDictado("b 7 r")).toBe("B7R");
    expect(compactarDictado("17 230")).toBe("17 230");
  });
});

describe("por texto", () => {
  it("«modelo de la placa …: …»: guarda la placa, su grupo como probable y lo dice", async () => {
    const out = await say("modelo de la placa PBA-101: Mercedes Benz O 500 U");
    expect(out).toContain("✔ *TRANSPORTES PRUEBA BUS*: Modelo O 500 U guardado en PBA-101 y como probable a 5 unidades más de su grupo.");
    expect(out).toContain("«Modelos sin medida»");
    expect(await model("PBA101")).toMatchObject({ modelo: "O 500 U", origen: "dictado", probable: false });
    expect(await model("PBA106")).toMatchObject({ modelo: "O 500 U", probable: true });
    expect(await model("PBB201")).toBeNull();
  });

  it("sin el modelo pregunta solo el modelo; la respuesta lo guarda", async () => {
    expect(await say("modelo de la placa PBC-301")).toContain("¿Qué modelo es la placa *PBC-301* (VOLKSWAGEN CAMION 2015, de TRANSPORTES PRUEBA BUS)?");
    expect(await say("Volkswagen 17.230")).toContain("Modelo 17.230 guardado en PBC-301");
    expect(await model("PBC301")).toMatchObject({ modelo: "17.230" });
  });

  it("«modelo …» lista los grupos sin modelo, de mayor a menor, con la placa a consultar", async () => {
    const out = await say("modelo prueba bus");
    expect(out).toContain("🚌 *Modelos de TRANSPORTES PRUEBA BUS* — conocidos: 0% de la flota (0 de 10)");
    expect(out).toContain("Con 2 consultas cubres el 90% de la flota de TRANSPORTES PRUEBA BUS.");
    expect(out.indexOf("MERCEDES BENZ · OMNIBUS · 2018 · 2 ejes — 6 unid. · placa *PBA-101*")).toBeLessThan(out.indexOf("VOLVO · OMNIBUS · 2019 · 3 ejes — 3 unid. · placa *PBB-201*"));
    expect(out).toContain("consultavehicular.sunarp.gob.pe");
    expect(out).toContain("https://portal.example.pe/portal/empresas/");
  });

  it("«los Volvo son B7R» sin empresa pregunta solo la empresa; otro vendedor no puede", async () => {
    expect(await say("los Volvo son B7R")).toContain("¿De qué empresa son los VOLVO B7R?");
    expect(await say("prueba bus")).toContain("VOLVO B7R como modelo probable de 3 unidades.");
    expect(await model("PBB203")).toMatchObject({ modelo: "B7R", probable: true });
    expect(await say("los Scania de cargas ajenas son R450")).toContain("Esa empresa es de otro vendedor");
    expect(await model("AJE001")).toBeNull();
  });

  it("«modelo valor 96» (no es empresa ni placa) sigue al cotizador", async () => {
    const out = await say("modelo valor 96");
    expect(out).not.toContain("No encontré «valor 96»");
    expect(out).not.toContain("Modelos de");
  });
});

describe("por voz", () => {
  it("la placa dictada letra por letra y el modelo en palabras", async () => {
    const out = await say(voice("Modelo de la placa pe be be dos cero dos, be siete erre."));
    expect(out).toContain("Modelo B7R guardado en PBB-202");
    expect(await model("PBB202")).toMatchObject({ modelo: "B7R", origen: "dictado", probable: false });
    expect(await model("PBB201")).toMatchObject({ modelo: "B7R", probable: true });
  });

  it("«los buses Mercedes de … son o quinientos»: probable en los ómnibus Mercedes", async () => {
    const out = await say(voice("Los buses Mercedes de Prueba Bus son o quinientos."));
    expect(out).toContain("MERCEDES BENZ O500 como modelo probable de 6 unidades (omnibus).");
    expect(await model("PBA103")).toMatchObject({ modelo: "O500", probable: true });
    const acts = await portal.listActivities({ companyId });
    expect(acts.some((a) => a.canal === "voz" && /registró el modelo MERCEDES BENZ O500 como probable en 6 unidades/.test(a.texto ?? ""))).toBe(true);
  });

  it("falta el modelo: la pregunta se responde con otra nota de voz", async () => {
    expect(await say(voice("Modelo de la placa pe be ce tres cero uno."))).toContain("¿Qué modelo es la placa *PBC-301*");
    expect(await say(voice("diecisiete doscientos treinta"))).toContain("guardado en PBC-301");
    expect((await model("PBC301"))?.modelo).toMatch(/^17.?230$/);
  });

  it("un modelo dictado con cifras que parecen una medida («seis uno dos dos» -> 6.00-12) sigue siendo el comando, no una cotización", async () => {
    const out = await say(voice("Modelo de la placa pe be ce tres cero uno, zeta ka seis uno dos dos."));
    expect(out).toContain("guardado en PBC-301");
    expect(out).not.toContain("Cotización nueva");
    expect((await model("PBC301"))?.modelo).toBe("ZK6122");
    // un pedido dictado de verdad sigue yendo al cotizador
    expect(parsePortalCommand("Cotízame cuatro Flama 77 en 295 80 22.5")).toBeNull();
  });

  it("falta la empresa: la pregunta se responde por voz", async () => {
    expect(await say(voice("Los Volvo son be siete erre."))).toContain("¿De qué empresa son los VOLVO B7R?");
    expect(await say(voice("Prueba Bus."))).toContain("VOLVO B7R como modelo probable de 3 unidades.");
  });
});
