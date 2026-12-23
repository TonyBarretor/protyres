/**
 * Corrida T, sección 3, por el bot (BotHandler.handle, como el webhook) con Deepgram simulado: el dato crítico dictado se
 * repite con *Correcto* / *Corregir*, corregir acepta solo la parte equivocada y nada se guarda sin confirmar. RUC dictado
 * cifra a cifra (y uno mal oído que se parece a uno del padrón), contacto dictado con celular y correo deletreado (y el
 * dominio de los demás contactos de la empresa). Datos inventados.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PriceRow } from "../../ingest/types";
import { SettingsSchema, type Settings } from "../../settings";
import { JsonStore } from "../../store/json-store";
import { FakeWhatsAppClient } from "../../whatsapp/client";
import { BotHandler } from "../../whatsapp/handler";
import type { InboundMessage } from "../../whatsapp/webhook";
import { readRuc } from "../voice/datos";
import { JsonPortalStore } from "../store";
import { configureReportBot } from "./report";
import { getPending } from "./state";

const settings: Settings = SettingsSchema.parse({
  company: { name: "Professional Tyres", tradeName: "360° Tyres", signatureName: "360 by Professional Tyres", taxId: "RUC: 20565716396" },
  pricing: { currency: "USD", taxPct: 18, own: { pricesIncludeTax: true, maxDiscountPct: 20, defaultDiscountPct: 0 }, provider: { marginPct: 15, pricesIncludeTax: false }, exchangeRates: { PEN: 3.75 }, stalePriceDays: 30 },
  quote: { numberFormat: "COT-{NNNN}", counterStart: 1, validityDays: 7 },
  salespeople: { "51900000001": { name: "Frank Rodríguez" } },
});

const FRANK = "51900000001";
/** Con dígito verificador válido (como los del padrón). */
const RUC_ZETA = "20999000054";
const RUC_SOL = "20600000013";
const TODAY = new Date().toISOString().slice(0, 10);
const ROW: PriceRow = {
  id: "own-valor99",
  provider: "360 Tyres",
  kind: "own",
  brand: "Fenixway",
  model: "Valor 99",
  size: "295/80R22.5",
  cost: 480,
  description: "295/80R22.5 FENIXWAY VALOR 99",
  sizeDisplay: "295/80R22.5",
  sizeRaw: "295/80R22.5",
  isTyre: true,
  ply: 18,
  priceIncludesTax: true,
  currency: "USD",
  stock: null,
  priceDate: TODAY,
  source: "excel",
  sourceRef: "t.xlsx",
};

let seq = 0;
const now = () => String(Math.floor(Date.now() / 1000));
const text = (body: string): InboundMessage => ({ id: `wamid.t${++seq}`, from: FRANK, timestamp: now(), type: "text", text: body, forwarded: false });
const button = (id: string, title: string): InboundMessage => ({ id: `wamid.t${++seq}`, from: FRANK, timestamp: now(), type: "interactive", text: id, interactiveId: `pt:${id}`, interactiveType: "button_reply", interactiveTitle: title, forwarded: false });
const audio = (): InboundMessage => ({ id: `wamid.t${++seq}`, from: FRANK, timestamp: now(), type: "audio", forwarded: false, media: { id: `aud-${seq}`, mimeType: "audio/ogg; codecs=opus" } });

let client: FakeWhatsAppClient;
let portal: JsonPortalStore;
let bot: BotHandler;
let zetaId: number;
let transcript = "";
const saved: Record<string, string | undefined> = {};
let urls: string[] = [];
const deepgram = (async (url: string) => (urls.push(String(url)), new Response(JSON.stringify({ metadata: { duration: 6 }, results: { channels: [{ alternatives: [{ transcript, confidence: 0.9 }] }] } }), { status: 200, headers: { "Content-Type": "application/json" } }))) as unknown as typeof fetch;

beforeEach(async () => {
  for (const k of ["PORTAL_SESSION_SECRET", "PORTAL_BASE_URL", "LLM_DISABLED", "DEEPGRAM_API_KEY", "PHOTOS_DISABLED"]) saved[k] = process.env[k];
  process.env.PORTAL_SESSION_SECRET = "test-secret-0123456789abcdef";
  process.env.PORTAL_BASE_URL = "https://portal.example.pe";
  process.env.LLM_DISABLED = "1";
  process.env.PHOTOS_DISABLED = "1";
  process.env.DEEPGRAM_API_KEY = "dg-test-key";
  client = new FakeWhatsAppClient();
  const prices = JsonStore.memory();
  await prices.upsertRows([ROW]);
  portal = JsonPortalStore.memory();
  const frankId = (await portal.upsertUser({ nombre: "Frank Rodríguez", whatsapp: FRANK, rol: "vendedor" })).id;
  const r = await portal.upsertCompanies([{ ruc: RUC_ZETA, razonSocial: "TRANSPORTES ZETA BUS S.A.C.", sector: "pasajeros", departamento: "LIMA", unidades: 40, llantasPiso: 240 }]);
  zetaId = r.ids[RUC_ZETA];
  await portal.setOwner(zetaId, frankId);
  const veh = (placa: string) => ({ companyId: zetaId, placa, marca: "VOLVO", clase: "OMNIBUS", anio: 2019, ejes: 2, llantas: 6, llantasFuente: null, pesoBruto: null, chasis: null, departamento: "LIMA", origen: "pasajeros" as const, medidaProbable: "295/80R22.5", confianza: "media" as const });
  await portal.upsertFleet([veh("ABC123"), veh("BVX704")]);
  urls = [];
  await portal.addPlace({ companyId: zetaId, tipo: "base", nombre: "Base Huachipa", distrito: "Lurigancho", origen: "escrito" });
  await portal.addContact({ companyId: zetaId, nombre: "Rosa Díaz", cargo: "jefa de mantenimiento", telefono: "911222333", email: "rdiaz@zetabus.com.pe", createdBy: frankId });
  configureReportBot({ llm: null, deepgramFetch: deepgram, downloadMedia: async () => ({ data: Buffer.from("OggS-prueba"), mimeType: "audio/ogg" }), logMessage: (e) => prices.logMessage(e) });
  bot = new BotHandler({ client, store: prices, settings, portalStore: portal });
});

afterEach(() => {
  configureReportBot(null);
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const since = (from: number) => client.texts().slice(from).join("\n---\n");
const send = async (m: InboundMessage) => {
  const n = client.texts().length;
  await bot.handle(m);
  return since(n);
};
const say = (body: string) => send(text(body));
const dictate = (t: string) => {
  transcript = t;
  return send(audio());
};
const lastButtons = () => {
  const m = client.interactives().at(-1);
  return m?.type === "button" ? m.buttons.map((b) => b.title) : [];
};

describe("RUC dictado", () => {
  it("cifra a cifra con «doble» y «triple»: se repite con Correcto / Corregir; corregir solo el final", async () => {
    await say("nueva empresa");
    // Deepgram oyó un 8 al final en vez de un 3 (el RUC sigue teniendo 11 dígitos, pero el verificador no cuadra)
    let out = await dictate("veinte seis cero doble cero triple cero uno ocho");
    expect(out).toContain("no es válido");
    expect(await getPending(portal, FRANK, new Date())).toMatchObject({ kind: "new_company", field: "ruc" });
    out = await dictate("dos cero seis cero cero cero cero cero cero uno tres");
    expect(out).toContain(`RUC: *${RUC_SOL}*`);
    expect(lastButtons()).toEqual(["Correcto", "Corregir"]);
    // nada se guarda ni avanza sin confirmar
    expect(await getPending(portal, FRANK, new Date())).toMatchObject({ kind: "dato_confirm" });
    expect(await send(button("corregir", "Corregir"))).toContain("solo la parte que está mal");
    out = await say("termina en 4");
    expect(out).toContain("RUC: *20600000014*");
    expect(out).toContain("no es válido");
    out = await say("termina en 13");
    expect(out).toContain(`RUC: *${RUC_SOL}*`);
    out = await send(button("correcto", "Correcto"));
    expect(out).toContain(`✔ RUC *${RUC_SOL}*.`);
    expect(out).toContain("¿Cuál es la *razón social*?");
    expect(await getPending(portal, FRANK, new Date())).toMatchObject({ kind: "new_company", field: "razonSocial", data: { ruc: RUC_SOL } });
  });

  it("mal oído por un dígito: propone el RUC que existe en el padrón", async () => {
    const heard = RUC_ZETA.slice(0, 9) + "6" + RUC_ZETA[10];
    expect(readRuc(heard).ok).toBe(false);
    await say("nueva empresa");
    const out = await dictate(heard.split("").join(" "));
    expect(out).toContain("¿Es alguna de estas?");
    expect(out).toContain(`*${RUC_ZETA}* TRANSPORTES ZETA BUS S.A.C.`);
    expect(lastButtons()).toEqual([RUC_ZETA]);
    expect(await send(button(RUC_ZETA, RUC_ZETA))).toContain("Ese RUC ya está en el portal: no la dupliqué.");
    expect(await portal.countCompanies()).toBe(1);
  });
});

describe("buscar una empresa con lo mal oído", () => {
  it("un RUC con un dígito mal (escrito o dictado) propone la empresa que existe", async () => {
    const heard = RUC_ZETA.slice(0, 4) + "8" + RUC_ZETA.slice(5);
    const out = await say(`empresa ${heard}`);
    expect(out).toContain(`No encontré «${heard}» tal cual. ¿Es alguna de estas?`);
    expect(out).toContain("TRANSPORTES ZETA BUS S.A.C.");
    expect(await say("1")).toContain("TRANSPORTES ZETA BUS S.A.C.");
  });

  it("un nombre dictado que suena como una empresa del vendedor («seta bus»)", async () => {
    const out = await dictate("empresa seta bus");
    expect(out).toContain("No encontré «seta bus» tal cual. ¿Es alguna de estas?");
    expect(out).toContain("TRANSPORTES ZETA BUS S.A.C.");
  });
});

describe("placa dictada contra la flota", () => {
  it("una placa que no está en la flota del cliente: propone la más parecida (y la que está no se comenta)", async () => {
    let out = await dictate("Cotízame cuatro Valor 99 en 295 80 22.5 para la placa a be ce uno dos ocho, para Zeta Bus");
    expect(out).toContain("🚗 Línea 1: *ABC-128* no está en la flota de *TRANSPORTES ZETA BUS*; la más parecida es *ABC-123*. Si es esa, escribe *placa 1 ABC-123*.");
    await say("cancelar");
    out = await dictate("Cotízame cuatro Valor 99 en 295 80 22.5 para la placa be ve equis siete cero cuatro, para Zeta Bus");
    expect(out).not.toContain("no está en la flota");
  });
});

describe("términos clave de Deepgram", () => {
  it("van las empresas del vendedor, sus personas y sus lugares", async () => {
    await dictate("hola");
    const terms = new URL(urls.at(-1)!).searchParams.getAll("keyterm");
    expect(terms).toEqual(expect.arrayContaining(["TRANSPORTES ZETA BUS", "Rosa Díaz", "Base Huachipa", "Lurigancho"]));
  });
});

describe("contacto dictado", () => {
  it("celular en palabras y correo deletreado: se confirma; el dominio de los demás contactos se sugiere; corregir solo el dominio", async () => {
    let out = await dictate("Contacto Zeta Bus Juan Pérez jefe de flota nueve ocho siete seis cinco cuatro tres dos uno correo juan punto perez arroba zeta bus punto pe");
    expect(out).toContain("📞 Celular: *987 654 321*");
    expect(out).toContain("✉️ Correo: *juan.perez@zetabus.pe*");
    expect(out).toContain("¿No será *juan.perez@zetabus.com.pe*?");
    expect(lastButtons()).toEqual(["Correcto", "Corregir"]);
    // todavía no se guardó
    expect((await portal.listContacts(zetaId)).map((c) => c.nombre)).toEqual(["Rosa Díaz"]);
    await send(button("corregir", "Corregir"));
    out = await say("@zetabus.com.pe");
    expect(out).toContain("✉️ Correo: *juan.perez@zetabus.com.pe*");
    expect(out).not.toContain("¿No será");
    out = await send(button("correcto", "Correcto"));
    expect(out).toContain("✔ Contacto guardado en *TRANSPORTES ZETA BUS S.A.C.*");
    const juan = (await portal.listContacts(zetaId)).find((c) => c.nombre === "Juan Pérez");
    expect(juan).toMatchObject({ cargo: "Jefe de flota", telefono: "987654321", email: "juan.perez@zetabus.com.pe" });
  });

  it("celular corto: lo dice al repetirlo; corregir con las cifras que faltan al final", async () => {
    let out = await dictate("contacto zeta bus Carlos Ruiz gerente nueve ocho siete seis cinco cuatro tres dos");
    expect(out).toContain("📞 Celular: *98765432*");
    expect(out).toContain("el celular tiene 9 dígitos");
    out = await say("987654329");
    expect(out).toContain("📞 Celular: *987 654 329*");
    expect(out).not.toContain("⚠️");
    out = await say("correcto");
    expect(out).toContain("✔ Contacto guardado");
    expect((await portal.listContacts(zetaId)).find((c) => c.nombre === "Carlos Ruiz")?.telefono).toBe("987654329");
  });

  it("escrito no pide confirmación (como siempre)", async () => {
    const out = await say("contacto zeta bus: Ana Ruiz, compras, 987654321");
    expect(out).toContain("✔ Contacto guardado");
  });
});
