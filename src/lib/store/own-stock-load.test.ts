/**
 * Decisión del 04/12 (tras la corrida O): un PDF de stock propio nuevo reemplaza todo el stock propio (lo que no trae
 * queda en 0, sin borrar el producto); si trae menos del 70% de lo que hoy tiene stock, el bot pregunta con botones
 * «Reemplazar todo» / «Solo actualizar». La respuesta resume actualizados, nuevos y los que quedaron en 0; Match Venta apaga
 * la prioridad de lo que quedó en 0. Datos inventados (PDF con make-pdf.ts).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { makeStockPdf } from "../ingest/__fixtures__/make-pdf";
import type { PriceRow } from "../ingest/types";
import { rowId } from "../ingest/util";
import { noticesOf } from "../portal/bot/state";
import { JsonPortalStore } from "../portal/store/json-portal-store";
import { SETTINGS } from "../portal/datos/__fixtures__/data";
import { FakeWhatsAppClient } from "../whatsapp/client";
import { BotHandler } from "../whatsapp/handler";
import { JsonStore } from "./json-store";
import { applyOwnStockLoad, planOwnStockLoad, zeroStockRow } from "./own-stock-load";
import { stockOriginKey } from "./types";

beforeAll(() => {
  process.env.LLM_DISABLED = "1";
});

const ADMIN = "51900000009";
const SELLER = "51900000001";
const NOW = new Date("2026-12-04T15:00:00.000Z");

/** Una fila de stock propio como la deja el lector del PDF (id estable por código). */
function stock(code: string, units: number, o: Partial<PriceRow> = {}): PriceRow {
  return {
    id: rowId({ provider: "Protyres", kind: "stock", code, size: "295/80R22.5", brand: "Fenixway", model: `M ${code}` }),
    provider: "Protyres",
    kind: "stock",
    code,
    description: `295/80R22.5 18PR M ${code}`,
    brand: "Fenixway",
    model: `M ${code}`,
    size: "295/80R22.5",
    sizeDisplay: "295/80R22.5",
    sizeRaw: "295/80R22.5",
    isTyre: true,
    cost: null,
    priceIncludesTax: false,
    currency: "USD",
    stock: units,
    stockByWarehouse: { "San Luis": units },
    priceDate: "2026-11-23",
    source: "pdf",
    sourceRef: "STOCK PROTYRES 23112026.pdf",
    ...o,
  };
}

const provider: PriceRow = { ...stock("J1", 4), id: "prov-j1", provider: "Prov Demo", kind: "provider", cost: 100, sourceRef: "lista.xlsx", source: "excel" };

/** Hoy: 10 productos con stock (T01..T10, 10..100 unidades) y uno ya en 0; más una lista de proveedor. */
async function base(): Promise<JsonStore> {
  const s = JsonStore.memory();
  const rows = Array.from({ length: 10 }, (_, i) => stock(`T${String(i + 1).padStart(2, "0")}`, (i + 1) * 10, i === 9 ? { notes: "reserva: 4" } : {}));
  await s.upsertRows([...rows, stock("T11", 0, { stockByWarehouse: undefined })]);
  await s.upsertRows([stock("T20", 7, { priceDate: "2026-10-05", sourceRef: "STOCK PROTYRES 05102026 From Odoo.pdf" })]);
  await s.upsertRows([provider]);
  return s;
}

const stockOf = async (s: JsonStore) => new Map((await s.allRows()).filter((r) => r.kind === "stock").map((r) => [r.code!, r]));

/** PDF del 05/12 con estos códigos (las medidas como las del lector: "295/80R22.5 18PR M Txx"). */
function pdf(items: [string, number][]): Buffer {
  return makeStockPdf(items.map(([codigo, sanLuis]) => ({ codigo, medida: `295/80R22.5 18PR M ${codigo}`, marca: "FENIXWAY", modelo: `M ${codigo}`, sanLuis })));
}
const PDF_NAME = "STOCK_PROTYRES_05122026.pdf";

async function users(portal: JsonPortalStore): Promise<JsonPortalStore> {
  await portal.upsertUser({ nombre: "Ana Admin", whatsapp: ADMIN, rol: "admin" });
  await portal.upsertUser({ nombre: "Vico Vendedor", whatsapp: SELLER, rol: "vendedor" });
  return portal;
}

async function bot(store: JsonStore, portal?: JsonPortalStore) {
  const client = new FakeWhatsAppClient();
  const p = portal ?? (await users(JsonPortalStore.memory()));
  return { client, portal: p, bot: new BotHandler({ client, store, settings: SETTINGS, portalStore: p }) };
}
let seq = 0;
const doc = (mediaId: string) => ({ id: `wamid.st${++seq}`, from: ADMIN, timestamp: "1", type: "document" as const, forwarded: false, media: { id: mediaId, mimeType: "application/pdf", fileName: PDF_NAME } });
const txt = (text: string) => ({ id: `wamid.st${++seq}`, from: ADMIN, timestamp: "1", type: "text" as const, forwarded: false, text });

describe("plan de la carga de stock propio", () => {
  it("cuenta actualizados, nuevos, los que quedan en 0 y si el PDF es parcial (umbral 70%)", async () => {
    const s = await base();
    const current = (await s.allRows()).filter((r) => r.kind === "stock");
    // trae 8 de los 11 con stock (T01..T08) y uno nuevo: 72,7% -> no es parcial
    const full = planOwnStockLoad(current, [...["T01", "T02", "T03", "T04", "T05", "T06", "T07", "T08"].map((c) => stock(c, 5)), stock("T30", 3)]);
    expect(full).toMatchObject({ conStockHoy: 11, trae: 8, pct: 72.7, parcial: false, actualizados: 8, nuevos: 1 });
    expect(full.enCeroTodo.map((r) => r.code)).toEqual(["T10", "T09", "T20"]);
    // trae 7 de 11: 63,6% -> parcial
    const part = planOwnStockLoad(current, ["T01", "T02", "T03", "T04", "T05", "T06", "T07"].map((c) => stock(c, 5)));
    expect(part).toMatchObject({ trae: 7, pct: 63.6, parcial: true });
    // el umbral es configurable
    expect(planOwnStockLoad(current, ["T01", "T02", "T03", "T04", "T05", "T06", "T07"].map((c) => stock(c, 5)), { minPct: 60 }).parcial).toBe(false);
    // sin stock hoy, nunca es parcial
    expect(planOwnStockLoad([], [stock("T01", 1)]).parcial).toBe(false);
  });

  it("«todo» deja en 0 lo que no trae (sin borrar la fila ni tocar las listas de proveedores); «solo» no toca el resto", async () => {
    const s = await base();
    const before = await stockOf(s);
    const plan = planOwnStockLoad((await s.allRows()).filter((r) => r.kind === "stock"), [stock("T01", 1, { priceDate: "2026-12-05", sourceRef: PDF_NAME })]);
    const r = await applyOwnStockLoad(s, plan, "todo");
    expect(r).toMatchObject({ modo: "todo", actualizados: 1, nuevos: 0 });
    expect(r.enCero.map((x) => x.code)).toEqual(["T10", "T09", "T08", "T07", "T06", "T05", "T04", "T03", "T02", "T20"]);
    const after = await stockOf(s);
    expect(after.size).toBe(before.size); // no se borró ningún producto
    expect(after.get("T01")).toMatchObject({ stock: 1 });
    // en 0, con la misma fila (id, código, descripción), sin almacenes ni reserva y con la fecha del PDF nuevo
    expect(after.get("T10")).toMatchObject({ id: before.get("T10")!.id, stock: 0, description: before.get("T10")!.description, priceDate: "2026-12-05", sourceRef: PDF_NAME });
    expect(after.get("T10")!.stockByWarehouse).toBeUndefined();
    expect(after.get("T10")!.notes).toBeUndefined();
    expect(after.get("T20")).toMatchObject({ stock: 0 });
    // la que ya estaba en 0 no se toca
    expect(after.get("T11")).toEqual(before.get("T11"));
    // la lista del proveedor sigue igual
    expect((await s.getRows(["prov-j1"]))[0]).toEqual(provider);

    const s2 = await base();
    const plan2 = planOwnStockLoad((await s2.allRows()).filter((r) => r.kind === "stock"), [stock("T01", 1), stock("T02", 0, { stockByWarehouse: undefined })]);
    const r2 = await applyOwnStockLoad(s2, plan2, "solo");
    expect(r2.enCero.map((x) => x.code)).toEqual(["T02"]);
    const after2 = await stockOf(s2);
    expect(after2.get("T10")).toEqual((await stockOf(await base())).get("T10"));
    expect(after2.get("T02")).toMatchObject({ stock: 0 });
  });

  it("poner en 0 sin carga nueva (markLoad: false) no reinicia el contador de pedidos", async () => {
    const s = await base();
    const t01 = (await stockOf(s)).get("T01")!;
    await s.setStockDeductions("oc:1", "OC 1", [{ rowId: t01.id, origin: stockOriginKey("Protyres", "stock"), warehouse: "San Luis", quantity: 3, description: "T01" }]);
    await s.upsertRows([zeroStockRow((await stockOf(s)).get("T20")!, "2026-12-04")], { markLoad: false });
    expect((await s.listStockDeductions()).map((d) => d.quantity)).toEqual([3]);
    // una carga de verdad sí lo reinicia (como siempre)
    await s.upsertRows([stock("T01", 9)]);
    expect(await s.listStockDeductions()).toEqual([]);
  });
});

describe("el PDF de stock por WhatsApp", () => {
  it("un PDF completo reemplaza todo sin preguntar y resume actualizados, nuevos y los que quedaron en 0", async () => {
    const s = await base();
    const { client, bot: b } = await bot(s);
    client.media.set("m1", { data: pdf([["T01", 5], ["T02", 5], ["T03", 5], ["T04", 5], ["T05", 5], ["T06", 5], ["T07", 5], ["T08", 5], ["T30", 2]]), mimeType: "application/pdf", fileName: PDF_NAME });
    await b.handle(doc("m1"));
    const body = client.last()?.body ?? "";
    expect(body).toContain("Guardé *9 stock* de *Protyres*");
    expect(body).toContain("Stock propio: *8 actualizados, 1 nuevo, 3 quedaron en 0*.");
    expect(body).toContain("• 295/80R22.5 Fenixway M T10 (T10): tenía 100");
    const after = await stockOf(s);
    expect([...after.values()].filter((r) => (r.stock ?? 0) > 0).map((r) => r.code).sort()).toEqual(["T01", "T02", "T03", "T04", "T05", "T06", "T07", "T08", "T30"]);
    expect(await s.getConversation(ADMIN)).toBeNull();
  });

  it("un PDF parcial no se guarda solo: pregunta con botones, y «Reemplazar todo» deja el resto en 0", async () => {
    const s = await base();
    const before = await stockOf(s);
    const { client, bot: b } = await bot(s);
    client.media.set("m2", { data: pdf([["T01", 5], ["T10", 50]]), mimeType: "application/pdf", fileName: PDF_NAME });
    await b.handle(doc("m2"));
    const ask = client.last()!;
    expect(ask.kind).toBe("interactive");
    expect(ask.interactive).toMatchObject({ type: "button", buttons: [{ title: "Reemplazar todo" }, { title: "Solo actualizar" }] });
    expect(ask.body).toContain("trae *2 de los 11* productos que hoy tienen stock (18,2%, menos del 70%)");
    expect(ask.body).toContain("Si *reemplazo todo*, 9 productos quedan en 0. Los principales:");
    expect(ask.body).toContain("• 295/80R22.5 Fenixway M T09 (T09): tenía 90");
    expect(ask.body).toContain("… y 4 más");
    expect(await stockOf(s)).toEqual(before); // nada guardado todavía
    // el botón llega como su título
    await b.handle(txt("Reemplazar todo"));
    expect(client.last()?.body).toContain("Stock propio: *2 actualizados, 0 nuevos, 9 quedaron en 0*.");
    const after = await stockOf(s);
    expect(after.get("T09")).toMatchObject({ stock: 0 });
    expect(after.get("T10")).toMatchObject({ stock: 50 });
    expect(await s.getConversation(ADMIN)).toBeNull();
  });

  it("«Solo actualizar» guarda solo los que trae; *cancelar* no guarda nada", async () => {
    const s = await base();
    const before = await stockOf(s);
    const { client, bot: b } = await bot(s);
    client.media.set("m3", { data: pdf([["T01", 5]]), mimeType: "application/pdf", fileName: PDF_NAME });
    await b.handle(doc("m3"));
    await b.handle(txt("cancelar"));
    expect(client.last()?.body).toBe("Cancelado. No guardé ese stock.");
    expect(await stockOf(s)).toEqual(before);

    await b.handle(doc("m3"));
    await b.handle(txt("no sé"));
    expect(client.last()?.body).toContain("Responde *reemplazar todo* o *solo actualizar*");
    await b.handle(txt("solo actualizar"));
    const body = client.last()?.body ?? "";
    expect(body).toContain("Stock propio: *1 actualizado, 0 nuevos, 0 quedaron en 0*.");
    expect(body).toContain("Solo actualicé los que trae el PDF: el resto del stock quedó como estaba.");
    const after = await stockOf(s);
    expect(after.get("T01")).toMatchObject({ stock: 5 });
    expect(after.get("T09")).toEqual(before.get("T09"));
  });

  it("sin botones (falla el envío interactivo) pregunta en texto", async () => {
    const s = await base();
    const { client, bot: b } = await bot(s);
    client.failInteractive = new Error("sin canal");
    client.media.set("m4", { data: pdf([["T01", 5]]), mimeType: "application/pdf", fileName: PDF_NAME });
    await b.handle(doc("m4"));
    expect(client.last()?.body).toContain("Responde *reemplazar todo* o *solo actualizar*.");
  });

  it("una prioridad de Match Venta cuyo producto queda en 0 se apaga con aviso", async () => {
    const s = await base();
    const portal = await users(JsonPortalStore.memory());
    await portal.seedMatchProducts([
      { code: "T09", aplicacion: null, prioridad: true },
      { code: "T01", aplicacion: null, prioridad: true },
    ], NOW);
    const { client, bot: b } = await bot(s, portal);
    client.media.set("m5", { data: pdf([["T01", 5], ["T02", 5], ["T03", 5], ["T04", 5], ["T05", 5], ["T06", 5], ["T07", 5], ["T08", 5]]), mimeType: "application/pdf", fileName: PDF_NAME });
    await b.handle(doc("m5"));
    const prods = await portal.listMatchProducts();
    expect(prods.find((p) => p.code === "T09")?.prioridad).toBe(false);
    expect(prods.find((p) => p.code === "T01")?.prioridad).toBe(true);
    const notices = noticesOf(await portal.getPortalConversation(SELLER)).filter((n) => n.kind === "match_sin_stock");
    expect(notices.filter((n) => n.text.includes("T09"))).toHaveLength(1);
    expect(notices.filter((n) => n.text.includes("T01"))).toEqual([]);
  });
});
