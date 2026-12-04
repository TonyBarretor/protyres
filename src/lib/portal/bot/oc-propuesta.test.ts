/**
 * Corrida O, punto 3: el pedido (`oc`) "propón todo y confirma una vez". Cliente nuevo con domicilio fiscal de SUNAT y
 * condición de venta de Odoo; cliente recurrente (una sola confirmación); cliente sin ningún dato (todo lo que falta en un
 * mensaje, escrito o por voz); proveedor externo con y sin pago recordado; corrección en lenguaje libre (reglas y modelo
 * validado); y el Excel idéntico celda por celda al del flujo de preguntas una por una (fixture grabado con el código
 * base). Empresas, RUC, contactos, direcciones y precios inventados.
 */
import fs from "node:fs";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __setAnthropicForTests } from "../../llm/client";
import type { OutboundMessage } from "../../whatsapp/client";
import { parseWebhook, type InboundMessage } from "../../whatsapp/webhook";
import { changeSegments, condVentaDias, nextBusinessDay, parseOrderChanges, proposeOrder, validateModelChanges, type ChangeContext, type ProposalInput } from "../order/proposal";
import type { SaleInput } from "../store/types";
import { configureOrderBot, PATRICIA_REMINDER, PROPOSAL_CHANGE_PROMPT, type OcStep } from "./commands/oc";
import { dumpPedido, FRANK, ocWorld, RUC_ROCA, seedAndesQuote, type OcWorld } from "./oc-fixture";
import { configureReportBot } from "./report";
import { getPending } from "./state";

const saved: Record<string, string | undefined> = {};
let w: OcWorld;
let seq = 0;

beforeEach(async () => {
  for (const k of ["LLM_DISABLED", "PHOTOS_DISABLED", "DEEPGRAM_API_KEY", "PORTAL_SESSION_SECRET", "ANTHROPIC_API_KEY", "QUOTE_LLM_MODE"]) saved[k] = process.env[k];
  process.env.LLM_DISABLED = "1";
  process.env.PHOTOS_DISABLED = "1";
  process.env.PORTAL_SESSION_SECRET = "test-secret-0123456789abcdef";
  delete process.env.DEEPGRAM_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  w = await ocWorld();
});

afterEach(() => {
  vi.useRealTimers();
  configureOrderBot(null);
  configureReportBot(null);
  __setAnthropicForTests(undefined);
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

/** Pulsa `title` en el último interactivo (como lo manda WhatsApp). */
function press(title: string): InboundMessage {
  const last = w.client.interactives().at(-1);
  const b = last?.type === "button" ? last.buttons.find((x) => x.title === title) : undefined;
  if (!b) throw new Error(`no hay botón «${title}» (último: ${JSON.stringify(last)})`);
  const payload = { entry: [{ changes: [{ field: "messages", value: { messages: [{ id: `wamid.ocp${++seq}`, from: FRANK, timestamp: "1", type: "interactive", interactive: { type: "button_reply", button_reply: { id: b.id, title } } }] } }] }] };
  return parseWebhook(payload).messages[0];
}
const buttons = (out: OutboundMessage[]) => {
  const m = [...out].reverse().find((x) => x.kind === "interactive" || x.kind === "text");
  return m?.interactive?.type === "button" ? m.interactive.buttons.map((b) => b.title) : [];
};
async function sheetOf(doc: OutboundMessage): Promise<ExcelJS.Worksheet> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(doc.file! as unknown as ArrayBuffer);
  return wb.getWorksheet("Formato de Pedido")!;
}
const cell = (ws: ExcelJS.Worksheet, a: string) => {
  const v = ws.getCell(a).value;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (v && typeof v === "object" && "result" in v) return (v as { result: unknown }).result;
  return v;
};
/** Todo lo que leyó el vendedor tras su mensaje (un resumen largo llega en dos: el texto y la pregunta con botones). */
const lastText = (out: OutboundMessage[]) =>
  out
    .filter((m) => m.kind === "text" || m.kind === "interactive")
    .map((m) => m.body ?? "")
    .join("\n");
const docOf = (out: OutboundMessage[]) => out.find((m) => m.kind === "document" && /^Pedido ATC/.test(m.fileName ?? ""));

/** Venta de Odoo inventada con su COND VTA. */
function odooSale(fecha: string, condVenta: string, n: number): SaleInput {
  return {
    fecha,
    ruc: RUC_ROCA,
    razonSocial: "E.T. LA ROCA S.R.L.",
    medida: "295/80R22.5",
    marca: "FENIXWAY",
    diseno: "VALOR 87",
    cantidad: 4,
    precioUnitario: 250,
    total: 1000,
    origen: "odoo",
    sourceRef: "xlsx:prueba",
    detalle: { lineKey: `F003-9900${n}|P1|1`, tipoDoc: "factura", documento: `F003-9900${n}`, condVenta, descripcion: "[P0001] 295/80R22.5 FENIXWAY VALOR 87", tipoLinea: "neumatico", docCliente: "ruc", cuentaUnidades: true, excluida: false },
  };
}

async function sunatRoca(direccion: string, locales: string[] = []) {
  const nada = { tipoVia: null, nombreVia: null, tipoZona: null, nombreZona: null, numero: null, interior: null, lote: null, dpto: null, manzana: null, kilometro: null };
  await w.portal.upsertSunat([{ ruc: RUC_ROCA, encontrado: true, razonSocial: null, estado: "ACTIVO", condicion: "HABIDO", ubigeo: "150103", departamento: "LIMA", provincia: "LIMA", distrito: "ATE", direccion, piezas: nada, anexos: locales.length, fecha: "2026-11-23" }]);
  if (locales.length) await w.portal.replaceSunatLocales([RUC_ROCA], locales.map((l) => ({ ruc: RUC_ROCA, ubigeo: "150103", departamento: "LIMA", provincia: "LIMA", distrito: "ATE", direccion: l, piezas: nada, fecha: "2026-11-23" })));
}

const step = async () => (await getPending(w.portal, FRANK, new Date())) as OcStep | null;

describe("oc propuesto: el Excel es el mismo celda por celda que con las preguntas una por una", () => {
  it("mismas respuestas (cotización 032 de ANDES) -> mismo archivo, mismas celdas, fórmulas y combinadas", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-11T15:00:00Z"));
    await seedAndesQuote(w);
    let out = await w.say("oc andes 4500123");
    out = await w.say("sí");
    let t = lastText(out);
    expect(t).toContain("📋 *Pedido de la OC 4500123*");
    expect(t).toContain("🏢 Dirección fiscal: Av. Los Andes 450, Ate _(cotización)_");
    expect(t).toContain("📍 Entrega en: Av. Los Andes 450, Ate _(la fiscal)_");
    expect(t).toContain("👤 Contacto: Rosa Díaz - Cel. 987654321 _(portal)_");
    expect(t).toContain("💳 Plazo: crédito 45 días _(cotización: cotización 032)_");
    expect(t).toContain("📅 Fecha de entrega: 12/11/2026 _(por defecto: siguiente día hábil)_");
    expect(t).toContain("🏭 LLANTAS DEL SUR: ❓ *falta*");
    expect(t).toContain("❓ *Falta:* pago y recojo de *LLANTAS DEL SUR*.");
    expect(buttons(out)).toEqual([]); // falta algo: no se puede generar todavía
    // las mismas respuestas que en el flujo anterior, en un solo mensaje
    out = await w.say(
      "entrega: Jr. Las Palmeras 120, Ate; agencia: Andeskar, Luis Pérez 987 654 321; fecha: 48 h post OC; con marcado; flete: 360, 20 soles x llanta; crédito 60 días; proveedor: letras 90, recoge en almacén Lurín; obs: entregar en horario de oficina; despacho: despachar en agencia",
    );
    t = lastText(out);
    expect(t).toContain("✏️ Cambié:");
    expect(t).not.toContain("❓ *Falta:*");
    expect(t).not.toContain("No entendí");
    expect(buttons(out)).toEqual(["Generar así", "Cambiar algo"]);
    out = await w.say(press("Generar así"));
    const doc = docOf(out)!;
    const before = JSON.parse(fs.readFileSync(path.join(__dirname, "../order/__fixtures__/pedido-antes.json"), "utf8"));
    expect(doc.fileName).toBe(before.fileName);
    const now = await dumpPedido(doc.file!);
    expect(now.merges).toEqual(before.merges);
    expect(now.cells).toEqual(before.cells);
    // memoria y plazo como antes
    expect((await w.portal.getOrderProfile(w.andes.id))!.data).toMatchObject({ direccionFiscal: "Av. Los Andes 450, Ate", direccionEntrega: "Jr. Las Palmeras 120, Ate", agencia: "Andeskar", last: { fechaEntrega: "48 h post OC", enllante: "NO", marcado: "SI", flete: "360TYRES", pagoProveedor: "LETRAS 90" } });
    expect((await w.portal.getCompany(w.andes.id))!.creditTermsDays).toBe(60);
    expect(lastText(out)).toContain(PATRICIA_REMINDER);
  });
});

describe("oc propuesto: cliente nuevo, recurrente y sin datos", () => {
  it("cliente nuevo: fiscal de SUNAT, entrega = fiscal con los locales anexos, plazo de la COND VTA más reciente de Odoo; solo pregunta el contacto", async () => {
    await sunatRoca("Av. Inventada 100, Ate, Lima", ["Jr. Taller 45, Lurín, Lima", "Calle Base 7, Chilca, Lima"]);
    await w.portal.insertSales([odooSale("2026-08-01", "30 días", 1), odooSale("2026-10-15", "60 DIAS", 2), odooSale("2026-09-01", "Pago inmediato", 3)]);
    let out = await w.say("oc roca 7788");
    out = await w.say("4 x Fenixway Valor 87 295/80R22.5");
    const t = lastText(out);
    expect(t).toContain("Entendí:"); // los ítems, y en el mismo mensaje el pedido propuesto
    expect(t).toContain("🏢 Dirección fiscal: Av. Inventada 100, Ate, Lima _(SUNAT: al 23/11/2026)_");
    expect(t).toContain("📍 Entrega en: Av. Inventada 100, Ate, Lima _(la fiscal)_");
    expect(t).toContain("Locales anexos (SUNAT): *local 1*: Calle Base 7, Chilca, Lima · *local 2*: Jr. Taller 45, Lurín, Lima");
    expect(t).toContain("💳 Plazo: crédito 60 días _(Odoo: venta del 15/10/2026, «60 DIAS»)_");
    expect(t).toContain("🛞 Enllante: no _(por defecto)_ · 🏷️ Marcado: no _(por defecto)_");
    expect(t).toContain("🚛 Agencia: ninguna _(por defecto)_");
    expect(t).toContain("❓ *Falta:* contacto (nombre y celular).");
    // una línea con lo que falta y un cambio: el local anexo 1 para la entrega
    out = await w.say("Carlos Soto 999 888 777, entrega en el local 2");
    expect(lastText(out)).toContain("📍 Entrega en: Jr. Taller 45, Lurín, Lima _(cambiado)_");
    expect(lastText(out)).toContain("👤 Contacto: Carlos Soto 999 888 777 _(cambiado)_");
    out = await w.say(press("Generar así"));
    const ws = await sheetOf(docOf(out)!);
    expect([cell(ws, "G8"), cell(ws, "G9"), cell(ws, "G11"), cell(ws, "G12"), cell(ws, "G13"), cell(ws, "G14"), cell(ws, "G15")]).toEqual([
      "Av. Inventada 100, Ate, Lima",
      "Jr. Taller 45, Lurín, Lima",
      "CREDITO 60 DÍAS",
      "NO",
      "NO",
      "Carlos Soto 999 888 777",
      "NO",
    ]);
    expect((await w.portal.getCompany(w.roca.id))!.creditTermsDays).toBeNull(); // el plazo de Odoo no se escribió: no cambia la empresa
  });

  it("cliente recurrente: todo de su último pedido y una sola confirmación (oc, ítems, Generar así)", async () => {
    await w.portal.setOrderProfile(w.roca.id, {
      direccionFiscal: "Av. Industrial 300, Lurín",
      direccionEntrega: "Almacén Chilca km 62",
      contacto: "Pedro Soto 999888777",
      agencia: "",
      last: { fechaEntrega: "48 h post OC", enllante: "SI", marcado: "NO", flete: "AGENCIA", valorFlete: "15 SOLES X LLANTA", observaciones: "llamar antes", observacionesTerceros: "" },
    });
    await w.portal.updateCompany(w.roca.id, { creditTermsDays: 30 });
    const sent: OutboundMessage[][] = [];
    sent.push(await w.say("oc roca 5500"));
    sent.push(await w.say("4 x Fenixway Valor 87 295/80R22.5"));
    const t = lastText(sent[1]);
    expect(t).toContain("📍 Entrega en: Almacén Chilca km 62 _(último pedido)_");
    expect(t).toContain("📅 Fecha de entrega: 48 h post OC _(último pedido)_");
    expect(t).toContain("🚚 Flete: agencia, 15 SOLES X LLANTA _(último pedido)_");
    expect(t).toContain("💳 Plazo: crédito 30 días _(portal: plazo de E.T. LA ROCA)_");
    expect(t).toContain("📝 Observaciones: llamar antes _(último pedido)_");
    expect(t).not.toContain("❓");
    expect(buttons(sent[1])).toEqual(["Generar así", "Cambiar algo"]);
    sent.push(await w.say(press("Generar así")));
    expect(sent).toHaveLength(3); // tres mensajes del vendedor
    const ws = await sheetOf(docOf(sent[2])!);
    expect([cell(ws, "G8"), cell(ws, "G9"), cell(ws, "G10"), cell(ws, "G11"), cell(ws, "G12"), cell(ws, "G15"), cell(ws, "J15"), cell(ws, "C27")]).toEqual([
      "Av. Industrial 300, Lurín",
      "Almacén Chilca km 62",
      "48 h post OC",
      "CREDITO 30 DÍAS",
      "SI",
      "AGENCIA",
      "VALOR FLETE: 15 SOLES X LLANTA",
      "Observaciones: llamar antes",
    ]);
  });

  it("cliente sin ningún dato: lo que falta va junto en un mensaje y se responde en una línea", async () => {
    await w.say("oc roca 7788");
    let out = await w.say("4 x Fenixway Valor 87 295/80R22.5");
    expect(lastText(out)).toContain("❓ *Falta:* dirección fiscal, dirección de entrega, contacto (nombre y celular), plazo de crédito (días o contado).");
    expect(buttons(out)).toEqual([]);
    expect((await step())!.phase).toBe("questions");
    out = await w.say("fiscal: Av. Industrial 300, Lurín; contacto: Pedro Soto 999888777; crédito a 30 días");
    let t = lastText(out);
    expect(t).toContain("📍 Entrega en: Av. Industrial 300, Lurín _(la fiscal)_");
    expect(t).not.toContain("❓ *Falta:*");
    // *Generar así* con algo que falta no genera: repite lo que falta (aquí ya no falta nada)
    out = await w.say("generar así");
    const ws = await sheetOf(docOf(out)!);
    expect([cell(ws, "G8"), cell(ws, "G9"), cell(ws, "G11"), cell(ws, "G14")]).toEqual(["Av. Industrial 300, Lurín", "Av. Industrial 300, Lurín", "CREDITO 30 DÍAS", "Pedro Soto 999888777"]);
    expect((await w.portal.getCompany(w.roca.id))!.creditTermsDays).toBe(30); // el vendedor lo dijo y la empresa no tenía: queda
    // el pedido se guardó como memoria: el siguiente ya no pregunta nada
    await w.say("oc roca 7789");
    out = await w.say("2 x Fenixway Valor 87 295/80R22.5");
    t = lastText(out);
    expect(t).toContain("🏢 Dirección fiscal: Av. Industrial 300, Lurín _(último pedido)_");
    expect(t).not.toContain("❓");
  });

  it("*Generar así* (o *sí*) con algo que falta no genera: vuelve a pedir lo que falta", async () => {
    await w.say("oc roca 7788");
    await w.say("4 x Fenixway Valor 87 295/80R22.5");
    const out = await w.say("sí");
    expect(docOf(out)).toBeUndefined();
    expect(lastText(out)).toContain("❓ *Falta:* dirección fiscal");
  });

  it("cliente sin datos por voz: una nota con todo lo que falta y los cambios", async () => {
    process.env.DEEPGRAM_API_KEY = "dg-test-key";
    const transcript = "la dirección fiscal es Av. Industrial 300 Lurín, contacto Pedro Soto 999 888 777, a crédito 45 días, entrega el viernes en su taller con enllante sin flete";
    const deepgramFetch = (async () =>
      new Response(JSON.stringify({ metadata: { duration: 6 }, results: { channels: [{ alternatives: [{ transcript, confidence: 0.9 }] }] } }), { status: 200, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;
    configureReportBot({ llm: null, deepgramFetch, downloadMedia: async () => ({ data: Buffer.from("ogg"), mimeType: "audio/ogg" }), logMessage: async () => undefined });
    await w.portal.updateCompany(w.roca.id, { direccion: "Av. Los Talleres 900, Lurín" }); // dirección de operación del portal = "su taller"
    await w.say("oc roca 7788");
    await w.say("4 x Fenixway Valor 87 295/80R22.5");
    let out = await w.say({ id: `wamid.ocp${++seq}`, from: FRANK, timestamp: "1", type: "audio", forwarded: false, media: { id: "aud-oc-1", mimeType: "audio/ogg" } });
    const t = lastText(out);
    expect(t).toContain("🏢 Dirección fiscal: Av. Industrial 300 Lurín _(cambiado)_");
    expect(t).toContain("📍 Entrega en: Av. Los Talleres 900, Lurín _(cambiado)_");
    expect(t).toContain("👤 Contacto: Pedro Soto 999 888 777 _(cambiado)_");
    expect(t).toContain("💳 Plazo: crédito 45 días _(cambiado)_");
    expect(t).toContain("🛞 Enllante: sí _(cambiado)_");
    expect(t).toContain("🚚 Flete: no _(cambiado)_");
    expect(t).not.toContain("❓");
    out = await w.say(press("Generar así"));
    const ws = await sheetOf(docOf(out)!);
    expect(cell(ws, "G12")).toBe("SI");
    expect(typeof cell(ws, "G10")).toBe("string"); // el viernes como fecha
    expect(String(cell(ws, "G10"))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("oc propuesto: proveedores externos", () => {
  beforeEach(async () => {
    await w.prices.upsertRows([
      { id: "jch-wl", provider: "JCH", kind: "provider", brand: "Westlake", model: "CR960", size: "11R22.5", description: "11R22.5 WESTLAKE CR960", sizeDisplay: "11R22.5", sizeRaw: "11R22.5", isTyre: true, ply: 18, cost: 200, priceIncludesTax: false, currency: "USD", stock: 30, priceDate: "2026-11-11", source: "excel", sourceRef: "test.xlsx" },
    ]);
    await w.prices.upsertSuppliers([{ key: "jchllantas", name: "JCH LLANTAS", contact: "ANA PRUEBA", phone: "900 000 010", brands: ["WEST LAKE"], provider: "JCH" }]);
    await w.prices.setSupplierTerms("jchllantas", { payment: "LETRAS 120", delivery: "TRASLADO DE ALMACÉN LURÍN" });
    await w.portal.setOrderProfile(w.roca.id, { direccionFiscal: "Av. Industrial 300, Lurín", direccionEntrega: "Av. Industrial 300, Lurín", contacto: "Pedro Soto 999888777", agencia: "" });
    await w.portal.updateCompany(w.roca.id, { creditTermsDays: 30 });
  });

  it("con pago recordado (de cualquier vendedor) se propone; sin él se pregunta y la respuesta va a ese proveedor", async () => {
    await w.say("oc roca 7790");
    let out = await w.say("4 x Westlake CR960 11R22.5 a 230\n4 x Fenixway Flama 77 315/80R22.5 a 254");
    let t = lastText(out);
    expect(t).toContain("🏭 JCH LLANTAS: pago LETRAS 120 · recojo TRASLADO DE ALMACÉN LURÍN _(proveedor: último con este proveedor)_");
    expect(t).toContain("🏭 LLANTAS DEL SUR: ❓ *falta*");
    expect(t).toContain("❓ *Falta:* pago y recojo de *LLANTAS DEL SUR*.");
    out = await w.say("contado, recoge en su almacén");
    t = lastText(out);
    expect(t).toContain("🏭 LLANTAS DEL SUR: pago CONTADO · recojo SU ALMACÉN _(cambiado)_");
    out = await w.say(press("Generar así"));
    const ws = await sheetOf(docOf(out)!);
    // bloque de JCH (contacto y teléfono de la lista, condiciones recordadas) y el de Llantas del Sur con lo dicho
    expect([cell(ws, "G29"), cell(ws, "G30"), cell(ws, "G31"), cell(ws, "G37"), cell(ws, "G38")]).toEqual(["JCH LLANTAS", "ANA PRUEBA", "900 000 010", "LETRAS 120", "TRASLADO DE ALMACÉN LURÍN"]);
    expect([cell(ws, "G42"), cell(ws, "G50"), cell(ws, "G51")]).toEqual(["LLANTAS DEL SUR", "CONTADO", "SU ALMACÉN"]);
    expect((await w.prices.listSuppliers()).find((x) => x.name === "JCH LLANTAS")).toMatchObject({ lastPayment: "LETRAS 120", lastDelivery: "TRASLADO DE ALMACÉN LURÍN" });
  });

  it("cambiar las condiciones de un proveedor por su nombre: queda recordado para el siguiente pedido", async () => {
    await w.say("oc roca 7791");
    await w.say("4 x Westlake CR960 11R22.5 a 230");
    let out = await w.say("JCH: letras 60, almacén Arriola");
    expect(lastText(out)).toContain("🏭 JCH LLANTAS: pago LETRAS 60 · recojo ALMACÉN ARRIOLA _(cambiado)_");
    out = await w.say(press("Generar así"));
    expect(docOf(out)).toBeDefined();
    expect((await w.prices.listSuppliers()).find((x) => x.name === "JCH LLANTAS")).toMatchObject({ lastPayment: "LETRAS 60", lastDelivery: "ALMACÉN ARRIOLA" });
  });
});

describe("oc propuesto: corrección en lenguaje libre", () => {
  beforeEach(async () => {
    await w.portal.setOrderProfile(w.roca.id, { direccionFiscal: "Av. Industrial 300, Lurín", direccionEntrega: "Almacén Chilca km 62", contacto: "Pedro Soto 999888777", agencia: "", last: { enllante: "SI", marcado: "NO", flete: "CLIENTE" } });
    await w.portal.updateCompany(w.roca.id, { creditTermsDays: 30 });
    await w.say("oc roca 7792");
    await w.say("4 x Fenixway Valor 87 295/80R22.5");
  });

  it("*Cambiar algo* pide qué cambia; «la entrega es en Lurín», «crédito a 45 días», «sin enllante» cambian solo eso", async () => {
    let out = await w.say(press("Cambiar algo"));
    expect(lastText(out)).toBe(PROPOSAL_CHANGE_PROMPT);
    out = await w.say("la entrega es en Lurín");
    expect(lastText(out)).toContain("✏️ Cambié: dirección de entrega → Lurín.");
    expect(lastText(out)).toContain("📍 Entrega en: Lurín _(cambiado)_");
    out = await w.say("crédito a 45 días");
    expect(lastText(out)).toContain("✏️ Cambié: plazo de crédito → 45 días.");
    out = await w.say("sin enllante");
    expect(lastText(out)).toContain("✏️ Cambié: enllante → no.");
    expect(lastText(out)).toContain("🏢 Dirección fiscal: Av. Industrial 300, Lurín _(último pedido)_"); // lo demás no cambia
    out = await w.say(press("Generar así"));
    const ws = await sheetOf(docOf(out)!);
    expect([cell(ws, "G9"), cell(ws, "G11"), cell(ws, "G12")]).toEqual(["Lurín", "CREDITO 45 DÍAS", "NO"]);
    expect(lastText(out)).toContain("El plazo habitual sigue en 30 días"); // como antes: el plazo escrito no cambia el de la empresa
  });

  it("varios cambios en una línea; lo que no se entiende se dice (sin modelo: LLM_DISABLED)", async () => {
    let out = await w.say("entrega el viernes, con marcado, flete 360 20 soles por llanta");
    let t = lastText(out);
    expect(t).toContain("✏️ Cambié: fecha de entrega →");
    expect(t).toContain("marcado → sí");
    expect(t).toContain("flete → 360, 20 SOLES POR LLANTA");
    out = await w.say("que quede bonito");
    t = lastText(out);
    expect(t).toContain("No entendí qué cambiar en «que quede bonito»");
    expect(((await step())!.answers.cliente.direccionEntrega)).toBe("Almacén Chilca km 62");
  });

  it("con modelo: solo si las reglas no entienden, y validado (lo que no está en el mensaje se descarta)", async () => {
    process.env.ANTHROPIC_API_KEY = "test-key";
    delete process.env.LLM_DISABLED;
    process.env.QUOTE_LLM_MODE = "off";
    let calls = 0;
    __setAnthropicForTests({
      messages: {
        create: async () => {
          calls++;
          return {
            content: [{ type: "tool_use", id: "t1", name: "cambios_pedido", input: { es_cambio: true, direccion_entrega: "la planta de Chilca", contacto: "Juan Inventado 999111222", plazo_dias: 90 } }],
            usage: { input_tokens: 1, output_tokens: 1 },
          };
        },
      },
    } as unknown as Anthropic);
    let out = await w.say("sin enllante"); // reglas: sin modelo
    expect(calls).toBe(0);
    out = await w.say("mejor mándalo a la planta de Chilca");
    expect(calls).toBe(1);
    const t = lastText(out);
    expect(t).toContain("📍 Entrega en: la planta de Chilca _(cambiado)_");
    expect(t).toContain("👤 Contacto: Pedro Soto 999888777 _(último pedido)_"); // inventado por el modelo: no
    expect(t).toContain("💳 Plazo: crédito 30 días"); // 90 no está en el mensaje: no
  });
});

describe("oc propuesto: piezas puras", () => {
  const base = (over: Partial<ProposalInput> = {}): ProposalInput => ({
    cliente: "ROCA",
    profile: {},
    proveedores: [],
    defaults: { agencia: "", enllante: "NO", marcado: "NO", flete: "NO", observaciones: "", observacionesDespacho: "", fechaEntregaDiasHabiles: 1 },
    holidays: [],
    now: new Date("2026-12-04T15:00:00Z"), // viernes
    ...over,
  });

  it("siguiente día hábil (fin de semana y feriados) y COND VTA en días", () => {
    expect(nextBusinessDay(new Date("2026-12-04T15:00:00Z"))).toBe("2026-12-07");
    expect(nextBusinessDay(new Date("2026-12-07T15:00:00Z"), ["2026-12-08"])).toBe("2026-12-09");
    expect(nextBusinessDay(new Date("2026-12-07T15:00:00Z"), [], 2)).toBe("2026-12-09");
    expect([condVentaDias("30 días"), condVentaDias("60 DIAS"), condVentaDias("Pago inmediato"), condVentaDias("Canje por letra"), condVentaDias("")]).toEqual([30, 60, 0, null, null]);
  });

  it("prioridad por campo: último pedido > portal > por defecto; sin fuente queda vacío", () => {
    const r = proposeOrder(base({ sunat: { direccion: "Av. SUNAT 1", fecha: "2026-11-23" }, quoteAddress: "Av. Cotización 2", direccionOperacion: "Av. Operación 3", condVenta: { dias: 60, texto: "60 DIAS", fecha: "2026-10-15" }, quotePlazo: { dias: 45, numero: "032" }, companyPlazo: 30 }));
    expect(r.answers.cliente).toMatchObject({ direccionFiscal: "Av. SUNAT 1", direccionEntrega: "Av. Operación 3", agencia: "" });
    expect(r.answers.cliente.contacto).toBeUndefined();
    expect(r.proposal.sources).toMatchObject({ direccionFiscal: "SUNAT", direccionEntrega: "portal", plazoCredito: "Odoo", fechaEntrega: "por defecto", enllante: "por defecto", agencia: "por defecto" });
    expect(r.answers.plazoCreditoDias).toBe(60);
    expect(r.answers.fechaEntrega).toBe("2026-12-07");
    const mem = proposeOrder(base({ profile: { direccionFiscal: "Av. Antes 9", contacto: "Ana 900000000", last: { enllante: "SI", fechaEntrega: "2026-11-20" } }, sunat: { direccion: "Av. SUNAT 1", fecha: "2026-11-23" } }));
    expect(mem.answers.cliente.direccionFiscal).toBe("Av. Antes 9");
    expect(mem.answers.enllante).toBe("SI");
    expect(mem.answers.fechaEntrega).toBe("2026-12-07"); // una fecha exacta pasada no se repite
    // plazo: COND VTA de Odoo > cotización > el del último pedido > el de la empresa en el portal
    const plazo = (over: Partial<ProposalInput>) => {
      const x = proposeOrder(base({ profile: { last: { plazoCreditoDias: 45 } }, companyPlazo: 30, ...over }));
      return [x.answers.plazoCreditoDias, x.proposal.sources.plazoCredito];
    };
    expect(plazo({})).toEqual([45, "último pedido"]);
    expect(plazo({ quotePlazo: { dias: 60, numero: "032" } })).toEqual([60, "cotización"]);
    expect(plazo({ quotePlazo: { dias: 60, numero: "032" }, condVenta: { dias: 0, texto: "Pago inmediato", fecha: "2026-10-01" } })).toEqual([0, "Odoo"]);
    expect(plazo({ profile: {} })).toEqual([30, "portal"]);
    const noDefaults = proposeOrder(base({ defaults: { agencia: null, enllante: null, marcado: null, flete: null, observaciones: null, observacionesDespacho: null, fechaEntregaDiasHabiles: 0 } }));
    expect([noDefaults.answers.enllante, noDefaults.answers.flete, noDefaults.answers.fechaEntrega, noDefaults.answers.cliente.agencia]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("partes del mensaje y cambios por reglas", () => {
    expect(changeSegments("entrega el viernes en su taller, con enllante, sin flete")).toEqual(["entrega el viernes en su taller", "con enllante", "sin flete"]);
    expect(changeSegments("entrega: Jr. Las Palmeras 120, Ate; flete: 360, 20 soles")).toEqual(["entrega: Jr. Las Palmeras 120, Ate", "flete: 360, 20 soles"]);
    const r = proposeOrder(base({ profile: { direccionFiscal: "Av. Antes 9" }, locales: ["Jr. Local 1", "Jr. Local 2"] }));
    const ctx: ChangeContext = { answers: r.answers, proposal: r.proposal, missing: ["contacto"], now: new Date("2026-12-04T15:00:00Z") };
    expect(parseOrderChanges("la entrega es en Lurín", ctx).patch).toEqual({ direccionEntrega: "Lurín" });
    expect(parseOrderChanges("crédito a 45 días", ctx).patch).toEqual({ plazoCreditoDias: 45 });
    expect(parseOrderChanges("al contado", ctx).patch).toEqual({ plazoCreditoDias: 0 });
    expect(parseOrderChanges("sin enllante y con marcado", ctx).patch).toEqual({ enllante: "NO", marcado: "SI" });
    expect(parseOrderChanges("entrega en el local 2", ctx).patch).toEqual({ direccionEntrega: "Jr. Local 2" });
    expect(parseOrderChanges("entrega el lunes", ctx).patch).toEqual({ fechaEntrega: "2026-12-07" });
    expect(parseOrderChanges("Ana Ruiz 987 654 321", ctx).patch).toEqual({ contacto: "Ana Ruiz 987 654 321" });
    expect(parseOrderChanges("sin agencia", ctx).patch).toEqual({ agencia: { agencia: "" } });
    expect(parseOrderChanges("que quede bonito", ctx)).toEqual({ patch: {}, unparsed: ["que quede bonito"] });
  });

  it("lo del modelo se valida contra el mensaje", () => {
    const r = proposeOrder(base({ profile: { direccionFiscal: "Av. Antes 9" } }));
    const ctx: ChangeContext = { answers: r.answers, proposal: r.proposal, missing: [], now: new Date("2026-12-04T15:00:00Z") };
    const msg = "llévalo a la planta de Chilca y que el flete lo pague el cliente";
    expect(validateModelChanges({ es_cambio: true, direccion_entrega: "planta de Chilca", flete: "cliente", plazo_dias: 60, contacto: "Juan 999111222" }, msg, ctx)).toEqual({ direccionEntrega: "planta de Chilca", flete: { flete: "CLIENTE" } });
    expect(validateModelChanges({ es_cambio: false, direccion_entrega: "planta de Chilca" }, msg, ctx)).toEqual({});
    expect(validateModelChanges({ es_cambio: true, enllante: "si" }, msg, ctx)).toEqual({}); // no habló del enllante
  });
});
