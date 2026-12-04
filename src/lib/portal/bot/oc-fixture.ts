/**
 * Corrida O (pruebas): arranque común de las pruebas del pedido (`oc`) en el bot y volcado del Excel celda por celda
 * (valor, fórmula y formato numérico de cada celda con algo, y las celdas combinadas) para comparar el Excel de un flujo con
 * el de otro. Empresas, RUC, contactos y precios inventados.
 */
import ExcelJS from "exceljs";
import type { PriceRow } from "../../ingest/types";
import { buildQuote } from "../../quote/build";
import type { QuoteItem } from "../../quote/types";
import { SettingsSchema, type Settings } from "../../settings";
import { JsonStore } from "../../store/json-store";
import { FakeWhatsAppClient, type OutboundMessage } from "../../whatsapp/client";
import { BotHandler } from "../../whatsapp/handler";
import type { InboundMessage } from "../../whatsapp/webhook";
import { JsonPortalStore } from "../store";
import type { Company, PortalUser } from "../store/types";
import { configureOrderBot } from "./commands/oc";

export const OC_SETTINGS: Settings = SettingsSchema.parse({
  company: { name: "Professional Tyres", tradeName: "360° Tyres", signatureName: "360 by Professional Tyres", taxId: "RUC: 20565716396" },
  pricing: { currency: "USD", taxPct: 18, own: { pricesIncludeTax: true, maxDiscountPct: 20, defaultDiscountPct: 0 }, provider: { marginPct: 15, pricesIncludeTax: false }, exchangeRates: { PEN: 3.75 }, stalePriceDays: 30 },
  quote: { numberFormat: "COT-{NNNN}", counterStart: 1, validityDays: 7, paymentType: "Factura crédito", paymentTerm: "30 días" },
  salespeople: { default: "51900000001", "51900000001": { name: "Frank Rodríguez", title: "Key Account Manager", phone: "900 000 001", email: "frank@example.pe" } },
});

export const FRANK = "51900000001";
export const RUC_ANDES = "20999000011";
export const RUC_ROCA = "20999000044";
export const TODAY = "2026-11-11";

function row(p: Partial<PriceRow> & Pick<PriceRow, "id" | "provider" | "kind" | "brand" | "model" | "size" | "cost">): PriceRow {
  return {
    description: `${p.size} ${p.brand} ${p.model}`.toUpperCase(),
    sizeDisplay: p.size,
    sizeRaw: p.size,
    isTyre: true,
    ply: 18,
    priceIncludesTax: p.kind === "own",
    currency: "USD",
    stock: p.kind === "provider" ? 40 : null,
    priceDate: TODAY,
    source: "excel",
    sourceRef: "test.xlsx",
    ...p,
  };
}

export const OC_ROWS: PriceRow[] = [
  row({ id: "own-valor87", provider: "360 Tyres", kind: "own", brand: "Fenixway", model: "Valor 87", size: "295/80R22.5", cost: 472 }),
  row({ id: "prov-flama77", provider: "Llantas del Sur", kind: "provider", brand: "Fenixway", model: "Flama 77", size: "315/80R22.5", cost: 200 }),
];

export interface OcWorld {
  client: FakeWhatsAppClient;
  portal: JsonPortalStore;
  prices: JsonStore;
  bot: BotHandler;
  frank: PortalUser;
  andes: Company;
  roca: Company;
  say(msg: InboundMessage | string): Promise<OutboundMessage[]>;
}

let seq = 0;

/** Mundo de prueba: Frank (vendedor) dueño de ANDES y LA ROCA, Rosa Díaz contacto de ANDES, las dos filas de precios. */
export async function ocWorld(): Promise<OcWorld> {
  const client = new FakeWhatsAppClient();
  const portal = JsonPortalStore.memory();
  const prices = JsonStore.memory();
  await prices.upsertRows(OC_ROWS);
  const frank = await portal.upsertUser({ nombre: "Frank Rodríguez", whatsapp: FRANK, rol: "vendedor" });
  const r = await portal.upsertCompanies([
    { ruc: RUC_ANDES, razonSocial: "TRANSPORTES ANDES DEL PERU S.A.C.", sector: "pasajeros", departamento: "LIMA", unidades: 12, llantasPiso: 72 },
    { ruc: RUC_ROCA, razonSocial: "E.T. LA ROCA S.R.L.", sector: "carga", departamento: "LIMA", unidades: 15, llantasPiso: 150 },
  ]);
  const andes = (await portal.updateCompany(r.ids[RUC_ANDES], { ownerUserId: frank.id }))!;
  const roca = (await portal.updateCompany(r.ids[RUC_ROCA], { ownerUserId: frank.id }))!;
  await portal.addContact({ companyId: andes.id, nombre: "Rosa Díaz", cargo: "jefa de flota", telefono: "987654321" });
  configureOrderBot({ priceStore: prices, settings: OC_SETTINGS });
  const bot = new BotHandler({ client, store: prices, settings: OC_SETTINGS, portalStore: portal });
  const say = async (msg: InboundMessage | string) => {
    const before = client.sent.length;
    await bot.handle(typeof msg === "string" ? { id: `wamid.ocw${++seq}`, from: FRANK, timestamp: "1", type: "text", text: msg, forwarded: false } : msg);
    return client.sent.slice(before);
  };
  return { client, portal, prices, bot, frank, andes, roca, say };
}

/** Cotización 032 para ANDES enlazada a su oportunidad: 8 llantas propias a 254 + 4 del proveedor (plazo 45 días). */
export async function seedAndesQuote(w: OcWorld, items?: QuoteItem[]) {
  const base: QuoteItem[] = items ?? [
    { description: "Llanta Fenixway Valor 87 295/80R22.5 18PR", brand: "Fenixway", model: "Valor 87", size: "295/80R22.5", sizeDisplay: "295/80R22.5", ply: 18, quantity: 8, unitPrice: 254, listPrice: 400, discountPct: 36.5, total: 2032, origin: "own", manualPrice: true, provider: "360 Tyres", priceDate: TODAY, available: null },
    { description: "Llanta Fenixway Flama 77 315/80R22.5 18PR", brand: "Fenixway", model: "Flama 77", size: "315/80R22.5", sizeDisplay: "315/80R22.5", ply: 18, quantity: 4, unitPrice: 230, discountPct: 0, total: 920, origin: "provider", provider: "Llantas del Sur", unitCost: 200, priceDate: TODAY, available: 40 },
  ];
  const quote = buildQuote({
    number: "NOVIEMBRE 2026 - 032",
    request: { raw: "pedido de prueba", lines: [], parsedBy: "regex", customerCompany: "TRANSPORTES ANDES DEL PERU S.A.C.", address: "Av. Los Andes 450, Ate", paymentTerm: "45 días" },
    items: base,
    settings: OC_SETTINGS,
    today: TODAY,
    requestedBy: FRANK,
  });
  await w.prices.saveQuote(quote);
  const opp = await w.portal.createOpportunity({ companyId: w.andes.id, ownerUserId: w.frank.id, etapa: "cotizacion_enviada", quoteNumber: quote.number, createdBy: w.frank.id });
  return { quote, opp };
}

/** Lo que leyó el vendedor al final: texto o body de un interactivo. */
export const lastText = (out: OutboundMessage[]) => [...out].reverse().find((m) => m.kind === "text" || m.kind === "interactive")?.body ?? "";

export interface SheetDump {
  cells: Record<string, { v: unknown; f?: string; fmt?: string }>;
  merges: string[];
}

/** El Excel celda por celda (hoja "Formato de Pedido"). */
export async function dumpPedido(file: Buffer | Uint8Array): Promise<SheetDump> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(file as unknown as ArrayBuffer);
  const ws = wb.getWorksheet("Formato de Pedido")!;
  const cells: SheetDump["cells"] = {};
  ws.eachRow({ includeEmpty: false }, (r) => {
    r.eachCell({ includeEmpty: false }, (c) => {
      let v: unknown = c.value;
      let f: string | undefined;
      if (v instanceof Date) v = v.toISOString();
      else if (v && typeof v === "object" && "formula" in v) {
        f = (v as { formula: string }).formula;
        v = (v as { result?: unknown }).result ?? null;
      } else if (v && typeof v === "object" && "richText" in v) v = (v as { richText: { text: string }[] }).richText.map((t) => t.text).join("");
      if (v === null && !f) return;
      cells[c.address] = { v, ...(f ? { f } : {}), ...(c.numFmt ? { fmt: c.numFmt } : {}) };
    });
  });
  return { cells, merges: [...((ws.model as { merges?: string[] }).merges ?? [])].sort() };
}
