/**
 * Corrida O — datos inventados para las pruebas del inventario (nada real: proveedores, RUC y nombres de prueba).
 * Tres bases: vacía, parcial (stock viejo del 23/11, una lista de proveedor, proveedores; sin ventas ni SUNAT) y completa.
 */
import type { PriceRow } from "../../../ingest/types";
import { SettingsSchema, type CustomerProfile, type Settings } from "../../../settings";
import { JsonStore } from "../../../store/json-store";
import type { PriceStore } from "../../../store/types";
import type { PortalStore } from "../../store/types";
import { JsonPortalStore } from "../../store/json-portal-store";

/** Jueves 04/12/2026, 10:00 en Lima. */
export const NOW = new Date("2026-12-04T15:00:00.000Z");

export function row(id: string, o: Partial<PriceRow> = {}): PriceRow {
  return {
    id,
    provider: "Protyres",
    kind: "stock",
    code: id.toUpperCase(),
    description: `295/80R22.5 18PR PRUEBA ${id}`,
    brand: "Fenixway",
    model: `PRUEBA ${id}`,
    size: "295/80R22.5",
    sizeDisplay: "295/80R22.5",
    sizeRaw: "295/80R22.5",
    isTyre: true,
    cost: null,
    priceIncludesTax: false,
    currency: "USD",
    stock: 10,
    priceDate: "2026-11-23",
    source: "pdf",
    sourceRef: "STOCK PROTYRES 23112026.pdf",
    ...o,
  };
}

export const CUSTOMERS: CustomerProfile[] = [
  {
    name: "Seguridad Demo",
    aliases: ["segdemo"],
    company: "SEGURIDAD DEMO SA",
    email: "",
    format: "",
    defaults: {},
    required: [],
    contract: { note: "", size: "215/75R17.5", currency: "USD", items: [{ id: "v99", aliases: [], brand: "Fenixway", model: "Valor 99", application: "MIXT", price: 100 }] },
  },
  { name: "Cliente Simple", aliases: [], company: "CLIENTE SIMPLE SRL", email: "", format: "", defaults: {}, required: [] },
];

export async function partialStores(): Promise<{ prices: JsonStore; portal: JsonPortalStore }> {
  const prices = JsonStore.memory();
  const portal = JsonPortalStore.memory();
  await seedPartial(prices, portal);
  return { prices, portal };
}

/** La base parcial sobre cualquier par de stores (JSON o Postgres: prueba de paridad en src/test-pg/datos.pg.test.ts). */
export async function seedPartial(prices: PriceStore, portal: PortalStore): Promise<void> {
  // stock del 23/11 (dos productos) y una fila de un archivo de stock anterior
  await prices.upsertRows([row("p1", { stock: 30 }), row("p2", { stock: 6 })]);
  await prices.upsertRows([row("p9", { stock: 2, priceDate: "2026-10-05", sourceRef: "STOCK PROTYRES 05102026 From Odoo.pdf" })]);
  // lista de un proveedor del 25/11
  await prices.upsertRows([row("j1", { provider: "Prov Demo", kind: "provider", cost: 100, stock: 4, priceDate: "2026-11-25", sourceRef: "lista-prov-demo.xlsx", source: "excel" })]);
  await prices.upsertSuppliers([{ key: "provdemo", name: "PROV DEMO", contact: "ANA DEMO", brands: ["CHINAS"], provider: "Prov Demo" }]);
  await prices.setSupplierTerms("provdemo", { payment: "LETRAS 90" });
  await portal.upsertUser({ nombre: "Ana Admin", whatsapp: "51900000009", rol: "admin" });
  await portal.upsertUser({ nombre: "Vico Vendedor", whatsapp: "51900000001", rol: "vendedor" });
  await portal.upsertCompanies([
    { ruc: "20100000001", razonSocial: "TRANSPORTES DEMO SAC", sector: "carga", departamento: "LIMA", unidades: 20, llantasPiso: 200, antiguedadMedia: 5 },
    { ruc: "20100000002", razonSocial: "SEGURIDAD DEMO SA", sector: "carga", departamento: "LIMA", unidades: 12, llantasPiso: 90, antiguedadMedia: 4 },
  ]);
}

/** Configuración mínima del cotizador (como la de las pruebas golden). */
export const SETTINGS: Settings = SettingsSchema.parse({
  company: { name: "Professional Tyres", tradeName: "360° Tyres", signatureName: "360 by Professional Tyres", taxId: "RUC: 20565716396" },
  pricing: { currency: "USD", taxPct: 18, own: { pricesIncludeTax: true, maxDiscountPct: 20, defaultDiscountPct: 0 }, provider: { marginPct: 15, pricesIncludeTax: false }, exchangeRates: { PEN: 3.75 }, stalePriceDays: 30 },
  quote: { numberFormat: "COT-{NNNN}", counterStart: 1, validityDays: 7 },
  salespeople: { default: "51900000001", "51900000001": { name: "Vico Vendedor", title: "Ventas", phone: "900 000 001", email: "vico@demo.pe" } },
});
