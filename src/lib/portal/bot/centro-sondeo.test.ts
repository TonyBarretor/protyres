/**
 * Corrida P — el bot de WhatsApp y la voz en los pasos 1 (centro de compra) y 2 (sondeo): `centro`, `lugar`, `decisor`,
 * `tipo`, `sondeo` y *falta*; la ubicación de WhatsApp; el reporte por voz que trae el lugar, la persona y su papel (con
 * confirmación y corrección); el sondeo dictado (varias respuestas, dato que no encaja -> nota, corrección, nada
 * inventado); los avisos al cotizar y al registrar la OC; y que un vendedor no ve lo de otro. Empresas inventadas.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SettingsSchema, type Settings } from "../../settings";
import { JsonStore } from "../../store/json-store";
import { FakeWhatsAppClient } from "../../whatsapp/client";
import { BotHandler } from "../../whatsapp/handler";
import { parseWebhook, type InboundMessage } from "../../whatsapp/webhook";
import type { LlmClient } from "../report/extract";
import { extractSondeo, sondeoByRules } from "../report/sondeo-extract";
import { avanceDe } from "../centro/avance";
import { ensureSondeoPreguntas } from "../sondeo/estado";
import { JsonPortalStore } from "../store";
import type { SunatRecordInput } from "../store/types";
import { PORTAL_HELP } from "./commands/ayuda";
import { NO_VER_CENTRO } from "./commands/centro";
import { NO_VER_SONDEO } from "./commands/sondeo";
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
const ZETA = "20999000055";
const AJENA = "20999000066";
const VIZA = "20999000077";

let seq = 0;
let client: FakeWhatsAppClient;
let portal: JsonPortalStore;
let prices: JsonStore;
let bot: BotHandler;
let ids: Record<string, number>;
let frankId: number;
const saved: Record<string, string | undefined> = {};

const textMsg = (body: string, from = FRANK): InboundMessage => ({ id: `wamid.p${++seq}`, from, timestamp: "1", type: "text", text: body, forwarded: false });
const audioMsg = (from = FRANK): InboundMessage => ({ id: `wamid.p${++seq}`, from, timestamp: "1", type: "audio", forwarded: false, media: { id: `aud-${seq}`, mimeType: "audio/ogg; codecs=opus" } });
/** Ubicación como la manda WhatsApp (webhook real). */
function locationMsg(lat: number, lng: number, extra: { name?: string; address?: string } = {}, from = FRANK): InboundMessage {
  const payload = { object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { messages: [{ id: `wamid.p${++seq}`, from, timestamp: "1", type: "location", location: { latitude: lat, longitude: lng, ...extra } }] } }] }] };
  return parseWebhook(payload).messages[0];
}
/** Pulsa el botón / fila `title` del último interactivo (como lo manda WhatsApp). */
function press(title: string): InboundMessage {
  const last = client.interactives().at(-1);
  if (!last) throw new Error("no hubo interactivo");
  const hit = last.type === "button" ? last.buttons.find((b) => b.title === title) : last.sections.flatMap((s) => s.rows).find((r) => r.title === title);
  if (!hit) throw new Error(`no hay botón ${title}`);
  const interactive = last.type === "button" ? { type: "button_reply", button_reply: { id: hit.id, title: hit.title } } : { type: "list_reply", list_reply: { id: hit.id, title: hit.title } };
  const payload = { object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { messages: [{ id: `wamid.p${++seq}`, from: FRANK, timestamp: "1", type: "interactive", interactive }] } }] }] };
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

/** Deepgram simulado: devuelve las transcripciones en orden. */
function fakeDeepgram(queue: string[]): typeof fetch {
  return (async () => {
    const transcript = queue.shift() ?? "";
    return new Response(JSON.stringify({ metadata: { duration: 6 }, results: { channels: [{ alternatives: [{ transcript, confidence: 0.95 }] }] } }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
}

/** Modelo simulado: responde con `input` (tool_use) a cada llamada y guarda lo pedido. */
function fakeLlm(input: unknown): LlmClient & { calls: Anthropic.MessageCreateParamsNonStreaming[] } {
  const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
  return {
    calls,
    messages: {
      async create(params) {
        calls.push(params);
        return { content: [{ type: "tool_use", id: `tu_${calls.length}`, name: String(params.tools?.[0] && "name" in params.tools[0] ? params.tools[0].name : "x"), input } as Anthropic.ToolUseBlock] };
      },
    },
  };
}

const sunat = (ruc: string, direccion: string): SunatRecordInput => ({
  ruc,
  encontrado: true,
  razonSocial: null,
  estado: "ACTIVO",
  condicion: "HABIDO",
  ubigeo: "150131",
  departamento: "LIMA",
  provincia: "LIMA",
  distrito: "SAN ISIDRO",
  direccion,
  piezas: null,
  anexos: 0,
  fecha: "2026-11-23",
});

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
  frankId = (await portal.upsertUser({ nombre: "Frank Rodríguez", whatsapp: FRANK, rol: "vendedor" })).id;
  const otro = await portal.upsertUser({ nombre: "Otro Vendedor", whatsapp: OTRO, rol: "vendedor" });
  const r = await portal.upsertCompanies([
    { ruc: ZETA, razonSocial: "TRANSPORTES ZETA BUS S.A.C.", sector: "pasajeros", departamento: "LIMA", unidades: 40, llantasPiso: 240 },
    { ruc: AJENA, razonSocial: "CARGAS AJENAS PRUEBA S.A.C.", sector: "carga", departamento: "LIMA", unidades: 20, llantasPiso: 200 },
    { ruc: VIZA, razonSocial: "VIZAPRUEBA LLANTAS E.I.R.L.", sector: "carga", departamento: "LIMA", unidades: 0, llantasPiso: 0 },
  ]);
  ids = r.ids;
  await portal.setOwner(ids[ZETA], frankId);
  await portal.setOwner(ids[VIZA], frankId);
  await portal.setOwner(ids[AJENA], otro.id);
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

describe("comandos del centro de compra", () => {
  it("el router reconoce centro, lugar, decisor, sondeo (con medida) y tipo (con el tipo al final)", () => {
    expect(parsePortalCommand("centro zeta bus")).toEqual({ name: "centro", args: "zeta bus" });
    expect(parsePortalCommand("Centro de compra de Zeta")?.name).toBe("centro");
    expect(parsePortalCommand("lugar zeta: patio, Panamericana Sur km 38, Lurín")?.name).toBe("lugar");
    expect(parsePortalCommand("decisor zeta")?.name).toBe("decisor");
    expect(parsePortalCommand("sondeo de zeta: usan 12R22.5 marca Aeolus, compran 40 al mes")).toMatchObject({ name: "sondeo" });
    expect(parsePortalCommand("tipo vizacon revendedor")).toEqual({ name: "tipo_cliente", args: "vizacon revendedor" });
    expect(parsePortalCommand("tipo de cliente vizacon")?.name).toBe("tipo_cliente");
    // no le roba al cotizador: "tipo: …" es un campo y "tipo de llanta 295/80R22.5" un pedido
    expect(parsePortalCommand("tipo: mixta")).toBeNull();
    expect(parsePortalCommand("tipo de llanta 295/80R22.5 x4")).toBeNull();
    for (const c of ["*centro ZBUSS*", "*lugar ZBUSS*", "*decisor ZBUSS*", "*sondeo ZBUSS*", "*falta*", "*tipo VIZACON revendedor*"]) expect(PORTAL_HELP).toContain(c);
  });

  it("`lugar` en una línea -> guarda el lugar y pregunta si es el centro; *Sí* lo deja como principal; `centro` lo muestra primero con Cómo llegar", async () => {
    const out = await say("lugar zeta bus: patio, Antigua Panamericana Sur km 38, Lurín, portón azul frente al grifo");
    expect(out).toContain("✔ Lugar guardado: Patio — Antigua Panamericana Sur km 38, Lurín (Portón azul frente al grifo)");
    expect(out).toContain("¿Es el *centro de compra*");
    const ok = await say(press("Sí, es el centro"));
    expect(ok).toContain("*Centro de compra principal*: Patio");
    expect(ok).toContain("Cómo llegar: https://www.google.com/maps/search/");
    const [place] = await portal.listPlaces(ids[ZETA]);
    expect(place).toMatchObject({ tipo: "patio", distrito: "Lurín", origen: "escrito", esCentro: true, centroPrincipal: true });

    await portal.addPlace({ companyId: ids[ZETA], tipo: "oficina", direccion: "Av. Uno 123", distrito: "San Isidro", origen: "escrito" });
    await portal.addContact({ companyId: ids[ZETA], nombre: "Carlos Rojas", cargo: "Jefe de mantenimiento", telefono: "987654321", papeles: ["usa"] });
    const centro = await say("centro zeta bus");
    // corrida U: el comportamiento pedido cambia la etiqueta: el centro de compra va con su nombre delante y en color neutro
    expect(centro).toContain("🏭 *TRANSPORTES ZETA BUS* — Centro de compra: ubicado");
    // el principal primero, con su Cómo llegar
    expect(centro.indexOf("⭐ Patio")).toBeLessThan(centro.indexOf("Oficina — Av. Uno 123"));
    expect(centro).toContain("*Carlos Rojas* — Jefe de mantenimiento · Usa las llantas · 987654321");
    expect(centro).toContain("Falta: identificar al decisor (*decisor TRANSPORTES ZETA BUS*)");
  });

  it("`lugar` sin datos con SUNAT -> ofrece el domicilio fiscal; sin SUNAT pregunta tipo, dirección, distrito y referencia", async () => {
    await portal.upsertSunat([sunat(ZETA, "Av. Fiscal 500, San Isidro, Lima")]);
    const first = await say("lugar zeta bus");
    expect(first).toContain("*1.* Domicilio fiscal (SUNAT): Av. Fiscal 500");
    expect(first).toContain("Escribir otra dirección");
    expect(await say("1")).toContain("✔ Lugar guardado: Oficina — Av. Fiscal 500");
    expect(await say("no")).toContain("sin ser centro de compra");
    expect((await portal.listPlaces(ids[ZETA]))[0]).toMatchObject({ origen: "fiscal", esCentro: false });

    expect(await say("lugar vizaprueba")).toContain("¿Qué tipo de lugar es?");
    expect(await say("taller")).toContain("¿Cuál es la dirección?");
    expect(await say("Av. Argentina 2450")).toContain("¿En qué distrito?");
    expect(await say("Callao")).toContain("¿Alguna referencia");
    const done = await say("saltar");
    expect(done).toContain("✔ Lugar guardado: Taller — Av. Argentina 2450, Callao");
  });

  it("`decisor`: sin personas pide nombre, cargo y celular; con personas, lista para elegir", async () => {
    expect(await say("decisor zeta bus")).toContain("¿Quién decide la compra de llantas en *TRANSPORTES ZETA BUS*?");
    expect(await say("Juan Pérez, gerente general, 987 111 222")).toContain("✔ *Juan Pérez* queda como decisor principal");
    let [p] = await portal.listContacts(ids[ZETA]);
    expect(p).toMatchObject({ nombre: "Juan Pérez", cargo: "Gerente general", telefono: "987111222", decisorPrincipal: true });
    expect(p.papeles).toContain("decide");

    await portal.addContact({ companyId: ids[ZETA], nombre: "Rosa Díaz", cargo: "Logística", papeles: ["compra"] });
    const list = await say("decisor zeta bus");
    expect(list).toContain("*2.* Rosa Díaz — Logística");
    expect(await say("2")).toContain("✔ *Rosa Díaz* queda como decisor principal");
    p = (await portal.listContacts(ids[ZETA])).find((c) => c.nombre === "Rosa Díaz")!;
    expect(p.decisorPrincipal).toBe(true);
    expect(avanceDe((await portal.centroResumen([ids[ZETA]]))[0]).decisorIdentificado).toBe(true);
  });

  it("`tipo vizaprueba revendedor` confirma el tipo; `tipo de cliente` muestra el sugerido", async () => {
    const show = await say("tipo de cliente vizaprueba");
    expect(show).toContain("*VIZAPRUEBA LLANTAS*: Revendedor _(sugerido: la razón social dice «llanta»)_");
    expect(await say("tipo vizaprueba revendedor")).toContain("✔ *VIZAPRUEBA LLANTAS* queda como *Revendedor*");
    expect((await portal.getCompany(ids[VIZA]))?.tipoCliente).toBe("revendedor");
  });

  it("empresa de otro vendedor: no muestra lugares, personas ni sondeo, y no deja cambiarlos", async () => {
    await portal.addPlace({ companyId: ids[AJENA], tipo: "patio", direccion: "Calle Secreta 1", origen: "escrito", esCentro: true });
    await portal.addContact({ companyId: ids[AJENA], nombre: "Persona Ajena", telefono: "999888777" });
    const c = await say("centro cargas ajenas");
    expect(c).toBe(NO_VER_CENTRO);
    expect(c).not.toContain("Calle Secreta");
    expect(await say("sondeo cargas ajenas")).toBe(NO_VER_SONDEO);
    expect(await say("decisor cargas ajenas")).toBe(NO_VER_CENTRO);
    expect(await say("lugar cargas ajenas: patio, Av. Dos 2, Ate")).toContain("Esa empresa es de otro vendedor");
    expect(await portal.listPlaces(ids[AJENA])).toHaveLength(1);
    expect(await say("tipo cargas ajenas revendedor")).toContain("Solo el dueño de la empresa");
  });
});

describe("ubicación de WhatsApp", () => {
  it("el webhook trae latitud, longitud, nombre y dirección", () => {
    const m = locationMsg(-12.27, -76.87, { name: "Patio Zeta", address: "Panamericana Sur km 38" });
    expect(m).toMatchObject({ type: "location", location: { latitude: -12.27, longitude: -76.87, name: "Patio Zeta", address: "Panamericana Sur km 38" } });
    expect(m.text).toBeUndefined();
  });

  it("después de nombrar la empresa: guarda el lugar con coordenadas (origen whatsapp) y pregunta si es el centro; Cómo llegar va al punto", async () => {
    await say("centro zeta bus");
    const out = await say(locationMsg(-12.2712, -76.8721, { name: "Patio Lurín" }));
    expect(out).toContain("📍 Guardé tu ubicación como lugar de *TRANSPORTES ZETA BUS*: Patio Lurín");
    expect(out).toContain("¿Es el *centro de compra*");
    const ok = await say(press("Sí, es el centro"));
    expect(ok).toContain("Cómo llegar: https://www.google.com/maps/dir/?api=1&destination=-12.2712,-76.8721");
    const [p] = await portal.listPlaces(ids[ZETA]);
    expect(p).toMatchObject({ origen: "whatsapp", lat: -12.2712, lng: -76.8721, tipo: "patio", centroPrincipal: true });
    const c = await portal.getCompany(ids[ZETA]);
    expect(c).toMatchObject({ centroLat: -12.2712, centroLng: -76.8721 });
  });

  it("sin empresa reciente pregunta de cuál es; la respuesta la guarda", async () => {
    const ask = await say(locationMsg(-12.1, -77.0));
    expect(ask).toContain("¿De qué empresa es este lugar?");
    const out = await say("zeta bus");
    expect(out).toContain("📍 Guardé tu ubicación como lugar de *TRANSPORTES ZETA BUS*");
    expect((await portal.listPlaces(ids[ZETA]))[0]).toMatchObject({ origen: "whatsapp", lat: -12.1, lng: -77 });
  });

  it("de quien no es del portal sigue al cotizador como siempre (sin lugar)", async () => {
    const before = (await portal.listPlacesFor()).length;
    await bot.handle(locationMsg(-12.1, -77.0, {}, "51911111111"));
    expect((await portal.listPlacesFor()).length).toBe(before);
  });
});

describe("reporte por voz con el centro de compra", () => {
  const SAID = "Fui a la oficina de Zeta Bus; las unidades están en Lurín, en la antigua Panamericana Sur kilómetro 38, y las llantas las ve el jefe de mantenimiento, Carlos, su celular es 987 654 321.";

  it("propone el lugar como centro, la persona con su papel y la visita a la oficina; *Corregir* «no es el centro»; *Sí* guarda todo", async () => {
    process.env.DEEPGRAM_API_KEY = "dg-test";
    await portal.upsertSunat([sunat(ZETA, "Av. Fiscal 500, San Isidro, Lima")]);
    configureReportBot({ llm: null, logMessage: (e) => prices.logMessage(e), deepgramFetch: fakeDeepgram([SAID]), downloadMedia: async () => ({ data: Buffer.from("OggS-fake"), mimeType: "audio/ogg; codecs=opus" }) });
    const out = await say(audioMsg());
    expect(out).toContain("*Reporte de visita* — TRANSPORTES ZETA BUS");
    expect(out).toContain("• Contacto: Carlos — Jefe de mantenimiento · Usa las llantas · 987654321");
    expect(out).toContain("• Lugar nuevo: Patio — Antigua Panamericana Sur km 38, Lurín · propuesto como *centro de compra*");
    expect(out).toContain("• Visita a la oficina (queda como *Oficina visitada*)");
    expect(await say(press("Corregir"))).toContain("¿Qué corrijo?");
    const fixed = await say("no es el centro de compra");
    expect(fixed).toContain("• Lugar nuevo: Patio — Antigua Panamericana Sur km 38, Lurín");
    expect(fixed).not.toContain("propuesto como *centro de compra*");
    const ok = await say(press("Sí, guardar"));
    expect(ok).toContain("✔ Guardado: visita — *TRANSPORTES ZETA BUS*");
    expect(ok).toContain("• Lugar: Patio — Antigua Panamericana Sur km 38, Lurín");
    expect(ok).toContain("• Oficina visitada");
    const lugares = await portal.listPlaces(ids[ZETA]);
    const patio = lugares.find((p) => p.tipo === "patio")!;
    expect(patio).toMatchObject({ origen: "voz", esCentro: false });
    expect(lugares.find((p) => p.origen === "fiscal")?.visitadoAt).not.toBeNull();
    const [carlos] = await portal.listContacts(ids[ZETA]);
    expect(carlos).toMatchObject({ nombre: "Carlos", cargo: "Jefe de mantenimiento", telefono: "987654321", papeles: ["usa"], lugarId: patio.id });
    const av = avanceDe((await portal.centroResumen([ids[ZETA]]))[0]);
    expect(av).toMatchObject({ oficinaVisitada: true, centroUbicado: false });
  });

  it("sin corregir: el lugar queda como centro de compra principal (Centro de compra ubicado)", async () => {
    const out = await say(SAID);
    expect(out).toContain("propuesto como *centro de compra*");
    const ok = await say("sí");
    expect(ok).toContain("— *centro de compra principal*");
    expect(avanceDe((await portal.centroResumen([ids[ZETA]]))[0]).avance).toBe("centro_ubicado");
  });

  it("con el resumen a la vista, la ubicación compartida va con el lugar del reporte", async () => {
    await say(SAID);
    expect(await say(locationMsg(-12.27, -76.87))).toContain("📍 Ubicación agregada al lugar");
    await say("sí");
    const patio = (await portal.listPlaces(ids[ZETA])).find((p) => p.tipo === "patio")!;
    expect(patio).toMatchObject({ lat: -12.27, lng: -76.87, origen: "whatsapp" });
  });

  it("el modelo propone una dirección y un celular que no se dijeron: se descartan", async () => {
    const llm = fakeLlm({
      empresa: { nombre: "Zeta Bus", ruc: null },
      tipo: "visita",
      contacto: { nombre: "Carlos", cargo: "Jefe de mantenimiento", telefono: "911111111", papeles: ["usa"] },
      interes: { medidas: [] },
      proximaAccion: null,
      etapaSugerida: "visita_realizada",
      ocurrioEn: null,
      confianza: "alta",
      faltantes: [],
      lugar: { tipo: "patio", direccion: "Av. Inventada 999", distrito: "Chorrillos", esCentro: true },
    });
    configureReportBot({ llm, logMessage: (e) => prices.logMessage(e) });
    const out = await say("Visité Zeta Bus, me atendió Carlos, el jefe de mantenimiento.");
    expect(out).not.toContain("Inventada");
    expect(out).not.toContain("911111111");
    expect(out).toContain("• Contacto: Carlos — Jefe de mantenimiento · Usa las llantas");
    // la herramienta del reporte lleva las preguntas del sondeo (una sola llamada)
    expect(llm.calls).toHaveLength(1);
    expect(String(llm.calls[0].system)).toContain("<preguntas>");
  });
});

describe("sondeo", () => {
  it("`sondeo` muestra el indicador y lo que falta; *falta* pregunta una por una (botones en sí/no) y guarda cada respuesta", async () => {
    const out = await say("sondeo zeta bus");
    expect(out).toContain("📋 *Sondeo de TRANSPORTES ZETA BUS* — Sondeo 0 de 12 · faltan 3 clave");
    expect(out).toContain("• Medidas que usan _(clave)_");
    const q1 = await say(press("Completar sondeo"));
    expect(q1).toContain("*Medidas que usan* _(clave)_");
    const q2 = await say("12R22.5 x 20, 295/80R22.5");
    expect(q2).toContain("✔ 12R22.5 (20 unid.), 295/80R22.5");
    expect(q2).toContain("*¿A quién le compran hoy?*");
    expect(await say("saltar")).toContain("*Llantas que compran*");
    const q4 = await say("unas 40 al mes");
    expect(q4).toContain("✔ 40 al mes");
    // sigue: Marcas (texto), costo por km (sí/no con botones)
    await say("Aeolus, Michelin");
    const yn = client.interactives().at(-1)!;
    expect(yn.type).toBe("button");
    const det = await say(press("Sí"));
    expect(det).toContain("¿Cuánto les sale?");
    await say("0.03 dólares por km");
    const end = await say("listo");
    expect(end).toContain("✔ Listo (4 respuestas guardadas). Sondeo 4 de 12 · falta 1 clave");
    const r = await portal.listSondeoRespuestas(ids[ZETA]);
    expect(r.map((x) => x.valor)).toContainEqual({ tipo: "si_no", si: true, detalle: "0.03 dólares por km" });
    expect(r.every((x) => x.origen === "bot")).toBe(true);
  });

  it("sondeo dictado: reparte varias respuestas, lo que no encaja queda como nota, se corrige antes de guardar", async () => {
    const out = await say("sondeo de zeta bus: usan 12R22.5 marca Aeolus, compran unas 40 al mes, le compran a Llantas del Sur, van a provincia, reencauchan una vez, tienen un taller propio en Chilca");
    expect(out).toContain("• Medidas que usan: 12R22.5");
    expect(out).toContain("• Marcas que usan hoy: Aeolus");
    expect(out).toContain("• Llantas que compran: 40 al mes");
    expect(out).toContain("• ¿A quién le compran hoy?: Llantas del Sur");
    expect(out).toContain("• Tipo de operación: A provincias");
    expect(out).toContain("• ¿Reencauchan?: Sí (una vez)");
    expect(out).toContain("📝 Queda como nota (no encaja en ninguna pregunta): «tienen un taller propio en Chilca»");
    expect(out).toContain("Falta: ¿Miden su costo por kilómetro?");
    const fixed = await say("no, son 50 al mes");
    expect(fixed).toContain("✏️ Corregí: Llantas que compran.");
    expect(fixed).toContain("• Llantas que compran: 50 al mes");
    expect(fixed).toContain("• Medidas que usan: 12R22.5");
    const ok = await say(press("Sí, guardar"));
    expect(ok).toContain("✔ Sondeo de *TRANSPORTES ZETA BUS* guardado: 6 respuestas y 1 nota.");
    expect(ok).toContain("Sondeo 6 de 12 · claves completas");
    const preguntas = await ensureSondeoPreguntas(portal);
    const vol = preguntas.find((p) => p.clave === "volumen")!;
    const r = await portal.listSondeoRespuestas(ids[ZETA]);
    expect(r.find((x) => x.preguntaId === vol.id)?.valor).toEqual({ tipo: "numero", numero: 50, periodo: "mes", detalle: null });
    const acts = await portal.listActivities({ companyId: ids[ZETA] });
    expect(acts.some((a) => a.texto === "Sondeo (sin pregunta): tienen un taller propio en Chilca")).toBe(true);
  });

  it("por voz: los números dictados se pasan a cifras y entra por el comando dictado", async () => {
    process.env.DEEPGRAM_API_KEY = "dg-test";
    configureReportBot({ llm: null, logMessage: (e) => prices.logMessage(e), deepgramFetch: fakeDeepgram(["Sondeo de Zeta Bus: usan doce R veintidós punto cinco, compran cuarenta al mes."]), downloadMedia: async () => ({ data: Buffer.from("OggS-fake"), mimeType: "audio/ogg; codecs=opus" }) });
    const out = await say(audioMsg());
    expect(out).toContain("• Medidas que usan: 12R22.5");
    expect(out).toContain("• Llantas que compran: 40 al mes");
    await say("sí");
    expect((await portal.listSondeoRespuestas(ids[ZETA])).every((x) => x.origen === "voz")).toBe(true);
  });

  it("nada inventado: sin número dicho no hay volumen (aunque el modelo lo proponga); medidas y marcas solo si se dijeron", async () => {
    const preguntas = (await ensureSondeoPreguntas(portal)).filter((p) => p.juego === "principal");
    const llm = fakeLlm({
      respuestas: [
        { clave: "volumen", numero: 40, periodo: "mes", cita: "compran bastantes llantas" },
        { clave: "medidas", medidas: [{ medida: "295/80R22.5", unidades: null }], cita: "usan de todo" },
        { clave: "marcas", marcas: ["Michelin"], cita: "usan de todo" },
        { clave: "proveedor", texto: "Llantas del Sur", cita: "le compran a Llantas del Sur" },
      ],
      notas: ["el dueño viaja mucho"],
    });
    const r = await extractSondeo("compran bastantes llantas, usan de todo, le compran a Llantas del Sur", preguntas, { client: llm });
    expect(r.via).toBe("llm");
    expect(r.respuestas.map((x) => x.clave)).toEqual(["proveedor"]);
    // una nota que no se dijo tampoco entra
    expect(r.notas).toEqual([]);
    // reglas: igual
    expect(sondeoByRules("compran bastantes llantas", preguntas).items.find((i) => i.clave === "volumen")).toBeUndefined();
    // el modelo recibe la lista vigente de preguntas
    expect(String(llm.calls[0].system)).toContain("- volumen (numero; unidad: llantas al año): Llantas que compran");
  });

  it("una pregunta desactivada por el supervisor no se propone; una nueva sí llega al modelo", async () => {
    const preguntas = await ensureSondeoPreguntas(portal);
    await portal.updateSondeoPregunta(preguntas.find((p) => p.clave === "operacion")!.id, { activa: false });
    await portal.addSondeoPregunta({ juego: "principal", texto: "¿Tienen GPS en las unidades?", tipo: "si_no" });
    const out = await say("sondeo de zeta bus: van a provincia, usan 12R22.5");
    expect(out).not.toContain("Tipo de operación");
    expect(out).toContain("Falta:");
    expect(out).toContain("¿Tienen GPS en las unidades?");
  });

  it("el reporte de visita también alimenta el sondeo (en la misma confirmación); lo que solo quieren probar no cuenta", async () => {
    // medida + verbo de reporte: "¿cotización o reporte?" (como siempre)
    expect(await say("Visité Zeta Bus, usan 295/80R22.5, compran 40 llantas al mes y quieren probar Fenixway.")).toContain("¿Es una *cotización* o un *reporte*");
    const out = await say("reporte");
    expect(out).toContain("• Sondeo: Medidas que usan: 295/80R22.5 · Llantas que compran: 40 al mes");
    const ok = await say("sí");
    expect(ok).toContain("• Sondeo: 2 respuestas");
    expect(await portal.listSondeoRespuestas(ids[ZETA])).toHaveLength(2);
    await say("Visité Zeta Bus, quieren cotizar 11R22.5 y compran bastantes llantas.");
    const none = await say("reporte");
    expect(none).not.toContain("• Sondeo:");
  });
});

describe("avisos al cotizar y al registrar la orden", () => {
  it("`oc` sin decisor ni claves: una línea de aviso, y la OC se registra igual", async () => {
    const out = await say("oc zeta bus 4500123");
    expect(out).toContain("🧾 OC *4500123* de *TRANSPORTES ZETA BUS* registrada");
    expect(out).toContain("Ojo: vas a registrar la orden sin saber quién decide y sin 3 preguntas clave del sondeo.");
  });

  it("con decisor y las claves respondidas no hay aviso", async () => {
    const c = await portal.addContact({ companyId: ids[ZETA], nombre: "Juan Pérez" });
    await portal.setDecisorPrincipal(ids[ZETA], c.id);
    await say("sondeo de zeta bus: usan 12R22.5, compran 40 al mes, le compran a Llantas del Sur");
    await say("sí");
    const out = await say("oc zeta bus 4500124");
    expect(out).toContain("registrada");
    expect(out).not.toContain("Ojo: vas a");
  });
});
