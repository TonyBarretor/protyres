/**
 * Corrida O — subidas desde /portal/datos con vista previa y confirmación: stock propio en PDF (mismo lector y misma
 * escritura que el bot por WhatsApp), proveedores en Excel y contactos en Excel/CSV; y el registro de quién cargó (también
 * por WhatsApp). Archivos inventados: el PDF con make-pdf.ts, los Excel con exceljs.
 */
import ExcelJS from "exceljs";
import { beforeAll, describe, expect, it } from "vitest";
import { makePdf, makeStockPdf } from "../../ingest/__fixtures__/make-pdf";
import { JsonStore } from "../../store/json-store";
import { FakeWhatsAppClient } from "../../whatsapp/client";
import { BotHandler } from "../../whatsapp/handler";
import { JsonPortalStore } from "../store/json-portal-store";
import { partialStores, SETTINGS } from "./__fixtures__/data";
import { commitUpload, previewUpload, sha256 } from "./uploads";

beforeAll(() => {
  process.env.LLM_DISABLED = "1";
});

const STOCK = makeStockPdf([
  { codigo: "T9003", medida: "295/80R22.5 18PR RUTA 10", marca: "FENIXWAY", modelo: "RUTA 10", sanLuis: 12, callao: 30 },
  { codigo: "T9004", medida: "12R22.5 18PR BLOQUE 20", marca: "FENIXWAY", modelo: "BLOQUE 20", sanLuis: 40 },
  { codigo: "T9005", medida: "215/75R17.5 18PR URBANA 30", marca: "FENIXWAY", modelo: "URBANA 30", callao: 9 },
]);
const STOCK_NAME = "STOCK_PROTYRES_01122026.pdf";

async function suppliersXlsx(rows: (string | null)[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Proveedores");
  ws.addRow(["EMPRESA", "CONTACTO", "TELEFONO", "CORREO", "MARCAS"]);
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function setup() {
  const s = await partialStores();
  const user = (await s.portal.getUserByWhatsapp("51900000009"))!;
  return { ...s, user, deps: { prices: s.prices, portal: s.portal, user } };
}

const stockOf = async (store: JsonStore) =>
  (await store.allRows())
    .filter((r) => r.kind === "stock")
    .map(({ id, provider, code, stock, stockByWarehouse, priceDate, sourceRef, size }) => ({ id, provider, code, stock, stockByWarehouse, priceDate, sourceRef, size }))
    .sort((a, b) => a.id.localeCompare(b.id));

describe("stock propio en PDF", () => {
  // decisión del 04/12: un PDF de stock reemplaza todo el stock propio (antes solo las filas de su mismo archivo); el de
  // estas pruebas no trae ninguno de los 3 productos que hoy tienen stock, así que es parcial y hay que elegir
  it("vista previa: qué trae, qué hay hoy y, si es parcial, cuántos quedarían en 0 y las dos opciones; no guarda nada", async () => {
    const { prices, portal, deps } = await setup();
    await portal.seedMatchProducts([
      { code: "T9003", aplicacion: null, prioridad: true },
      { code: "X0001", aplicacion: null, prioridad: true },
    ]);
    const before = await stockOf(prices);
    const p = await previewUpload("stock", deps, { name: STOCK_NAME, bytes: STOCK });
    if (!p.ok) throw new Error(p.error);
    expect(p.titulo).toBe("Stock propio de Protyres");
    expect(p.resumen[0]).toBe("3 productos · 91 unidades · stock del 01/12/2026");
    expect(p.resumen).toContain("Prioritarios: 1 de 2 en el archivo, 42 unidades");
    expect(p.resumen).toContain("Hoy hay 3 productos de stock (el más reciente, del 23/11/2026)");
    expect(p.resumen).toContain("Con «Reemplazar todo»: 0 actualizados, 3 nuevos, 3 quedan en 0. Con «Solo actualizar»: 0 actualizados, 3 nuevos, 0 quedan en 0.");
    expect(p.avisos[0]).toBe("Este archivo trae 0 de los 3 productos que hoy tienen stock (0%, menos del 70%). ¿Está completo? No se reemplaza solo: elige.");
    expect(p.avisos[1]).toBe("Si reemplazas todo, quedan en 0: 295/80R22.5 Fenixway PRUEBA p1 (P1): tenía 30 · 295/80R22.5 Fenixway PRUEBA p2 (P2): tenía 6 · 295/80R22.5 Fenixway PRUEBA p9 (P9): tenía 2");
    expect(p.opciones).toEqual([
      { modo: "todo", label: "Reemplazar todo" },
      { modo: "solo", label: "Solo actualizar los que trae" },
    ]);
    expect(p.columnas).toEqual(["Código", "Producto", "Unidades", "Almacenes"]);
    // de más a menos unidades, con sus almacenes
    expect(p.filas[0]).toEqual(["T9003", "295/80R22.5 18PR Fenixway RUTA 10", "42", "San Luis 12 · Callao 30"]);
    expect(p.hash).toBe(sha256(STOCK));
    expect(await stockOf(prices)).toEqual(before);
    expect(await portal.lastDataLoads()).toEqual([]);
  });

  it("confirmar guarda lo mismo que el bot cuando le mandan el PDF, y registra quién lo subió", async () => {
    const { prices, portal, deps } = await setup();
    const p = await previewUpload("stock", deps, { name: STOCK_NAME, bytes: STOCK });
    if (!p.ok) throw new Error(p.error);
    // parcial: sin elegir no se guarda
    expect(await commitUpload("stock", deps, { name: STOCK_NAME, bytes: STOCK }, p.hash)).toEqual({ ok: false, error: "Este archivo trae pocos de los productos que hoy tienen stock: elige «Reemplazar todo» o «Solo actualizar los que trae»." });
    const r = await commitUpload("stock", deps, { name: STOCK_NAME, bytes: STOCK }, p.hash, { modo: "todo" });
    expect(r).toEqual({ ok: true, mensaje: "Guardé 3 productos de stock (91 unidades) de Protyres: 0 actualizados, 3 nuevos, 3 quedaron en 0. Match Venta quedó recalculado." });
    const viaPortal = await stockOf(prices);

    // el mismo PDF por WhatsApp a un bot con la misma base de partida
    const s2 = await partialStores();
    const client = new FakeWhatsAppClient();
    const bot = new BotHandler({ client, store: s2.prices, settings: SETTINGS, portalStore: s2.portal });
    client.media.set("m-stock", { data: STOCK, mimeType: "application/pdf", fileName: STOCK_NAME });
    await bot.handle({ id: "wamid.stock1", from: "51900000009", timestamp: "1", type: "document", forwarded: false, media: { id: "m-stock", mimeType: "application/pdf", fileName: STOCK_NAME } });
    await bot.handle({ id: "wamid.stock2", from: "51900000009", timestamp: "2", type: "text", forwarded: false, text: "Reemplazar todo" });
    expect(client.sent.map((m) => m.body ?? "").join("\n")).toContain("Guardé *3 stock* de *Protyres*");
    expect(await stockOf(s2.prices)).toEqual(viaPortal);

    // quién: por el portal y por WhatsApp (el usuario del portal de ese número)
    expect((await portal.lastDataLoads()).map((l) => [l.fuente, l.archivo, l.filas, l.usuario, l.canal])).toEqual([["stock", STOCK_NAME, 3, "Ana Admin", "portal"]]);
    expect((await s2.portal.lastDataLoads()).map((l) => [l.fuente, l.archivo, l.filas, l.usuario, l.canal])).toEqual([["stock", STOCK_NAME, 3, "Ana Admin", "whatsapp"]]);
    // Match Venta se recalculó con el stock nuevo
    expect((await portal.latestMatchRun())?.motivo).toContain("stock");
  });

  // antes: "reemplaza sus filas y no toca los otros archivos"; ahora los productos de otros archivos quedan en 0 (sin borrarse)
  it("volver a subir el mismo archivo no duplica; los productos que no trae quedan en 0 sin borrarse", async () => {
    const { prices, deps } = await setup();
    for (let i = 0; i < 2; i++) {
      const p = await previewUpload("stock", deps, { name: STOCK_NAME, bytes: STOCK });
      if (!p.ok) throw new Error(p.error);
      // la segunda vez trae los 3 que tienen stock: no es parcial, se confirma sin elegir
      if (i === 1) {
        expect(p.opciones).toBeUndefined();
        expect(p.resumen).toContain("Al confirmar: 3 actualizados, 0 nuevos, 0 quedan en 0 (este archivo reemplaza todo el stock propio).");
      }
      const r = await commitUpload("stock", deps, { name: STOCK_NAME, bytes: STOCK }, p.hash, i === 0 ? { modo: "todo" } : {});
      expect(r.ok).toBe(true);
    }
    const all = await stockOf(prices);
    expect(all).toHaveLength(6);
    expect(all.filter((r) => (r.stock ?? 0) > 0).map((r) => r.code).sort()).toEqual(["T9003", "T9004", "T9005"]);
    expect(all.filter((r) => r.stock === 0).map((r) => r.code).sort()).toEqual(["P1", "P2", "P9"]);
  });

  it("«Solo actualizar los que trae» no toca el resto del stock", async () => {
    const { prices, deps } = await setup();
    const before = await stockOf(prices);
    const p = await previewUpload("stock", deps, { name: STOCK_NAME, bytes: STOCK });
    if (!p.ok) throw new Error(p.error);
    const r = await commitUpload("stock", deps, { name: STOCK_NAME, bytes: STOCK }, p.hash, { modo: "solo" });
    expect(r).toEqual({ ok: true, mensaje: "Guardé 3 productos de stock (91 unidades) de Protyres: 0 actualizados, 3 nuevos, 0 quedaron en 0. Solo se actualizaron los que trae el archivo. Match Venta quedó recalculado." });
    const after = await stockOf(prices);
    for (const b of before) expect(after.find((a) => a.id === b.id)).toEqual(b);
  });

  it("rechaza un archivo cambiado desde la vista previa, un PDF que no es el reporte de stock y lo que no es PDF", async () => {
    const { prices, deps } = await setup();
    const before = await stockOf(prices);
    const p = await previewUpload("stock", deps, { name: STOCK_NAME, bytes: STOCK });
    if (!p.ok) throw new Error(p.error);
    const other = makeStockPdf([{ codigo: "T1", medida: "295/80R22.5 18PR X", marca: "FENIXWAY", modelo: "X", sanLuis: 1 }]);
    expect(await commitUpload("stock", deps, { name: STOCK_NAME, bytes: other }, p.hash)).toEqual({ ok: false, error: "El archivo cambió desde la vista previa. Vuelve a previsualizarlo." });
    const notStock = makePdf([{ x: 50, y: 780, text: "Cotización 451 para Transportes Demo: 295/80R22.5 x4 a US$ 300. Gracias por su preferencia, saludos cordiales." }]);
    const r = await previewUpload("stock", deps, { name: "cotizacion.pdf", bytes: notStock });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain("no parece el reporte de stock de Odoo");
    expect(await previewUpload("stock", deps, { name: "stock.xlsx", bytes: STOCK })).toEqual({ ok: false, error: "El stock se sube en PDF (el reporte de stock de Odoo)." });
    expect(await previewUpload("stock", deps, { name: "stock.pdf", bytes: Buffer.from("hola") })).toEqual({ ok: false, error: "Ese archivo no es un PDF." });
    expect(await stockOf(prices)).toEqual(before);
  });
});

describe("proveedores en Excel", () => {
  it("vista previa (nuevos y actualizados, sin guardar) y confirmar conserva las condiciones recordadas", async () => {
    const { prices, portal, deps } = await setup();
    const xlsx = await suppliersXlsx([
      ["PROV DEMO", "ANA DEMO 2", "900000010", null, "CHINAS - AROS"],
      ["OTRO PROV DEMO", "LUIS DEMO", "900000011", null, "MICHELLIN"],
    ]);
    const p = await previewUpload("proveedores", deps, { name: "Contactos_de_Proveedores.xlsx", bytes: xlsx });
    if (!p.ok) throw new Error(p.error);
    expect(p.resumen[0]).toBe("2 proveedores: 1 nuevos, 1 se actualizan");
    expect(p.filas.map((f) => f[0])).toEqual(["PROV DEMO", "OTRO PROV DEMO"]);
    expect((await prices.listSuppliers()).map((x) => x.contact)).toEqual(["ANA DEMO"]);
    const r = await commitUpload("proveedores", deps, { name: "Contactos_de_Proveedores.xlsx", bytes: xlsx }, p.hash);
    expect(r).toEqual({ ok: true, mensaje: "Proveedores: 1 nuevos, 1 actualizados." });
    const list = await prices.listSuppliers();
    expect(list.map((x) => [x.name, x.contact, x.lastPayment ?? null])).toEqual([
      ["OTRO PROV DEMO", "LUIS DEMO", null],
      ["PROV DEMO", "ANA DEMO 2", "LETRAS 90"],
    ]);
    expect((await portal.lastDataLoads()).map((l) => [l.fuente, l.filas, l.usuario])).toEqual([["proveedores", 2, "Ana Admin"]]);
  });

  it("un Excel sin la lista de proveedores no se puede confirmar", async () => {
    const { deps } = await setup();
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("Hoja").addRow(["Nada", "que", "ver"]);
    const r = await previewUpload("proveedores", deps, { name: "otra.xlsx", bytes: Buffer.from(await wb.xlsx.writeBuffer()) });
    expect(r.ok).toBe(false);
  });
});

describe("contactos de clientes", () => {
  const CSV = "RUC,Nombre,Cargo,Correo,Celular\n20100000001,Juan Demo,Jefe de flota,juan@demo.pe,900000001\n20999999999,Nadie,,,900000002\n";

  it("vista previa sin guardar, confirmar crea los contactos con su autor y registra la carga", async () => {
    const { portal, deps, user } = await setup();
    const bytes = Buffer.from(CSV, "utf8");
    const p = await previewUpload("contactos", deps, { name: "contactos.csv", bytes });
    if (!p.ok) throw new Error(p.error);
    expect(p.resumen[0]).toBe("Se crearían: 1 · se actualizarían: 0 · sin cambios: 0 · empresa desconocida: 1 · filas inválidas: 0 (de 2 filas).");
    expect(p.avisos).toEqual(["1 filas con una empresa que no está en el portal (no se importan)."]);
    expect(p.filas[0]).toEqual(["2", "20100000001", "Juan Demo", "Jefe de flota", "sí", "sí"]);
    const co = (await portal.getCompanyByRuc("20100000001"))!;
    expect(await portal.listContacts(co.id)).toEqual([]);
    const r = await commitUpload("contactos", deps, { name: "contactos.csv", bytes }, p.hash);
    expect(r.ok && r.mensaje).toContain("Creados: 1");
    expect((await portal.listContacts(co.id)).map((c) => [c.nombre, c.createdBy])).toEqual([["Juan Demo", user.id]]);
    expect((await portal.lastDataLoads()).map((l) => [l.fuente, l.archivo, l.filas, l.usuario])).toEqual([["contactos", "contactos.csv", 1, "Ana Admin"]]);
  });

  it("solo Excel o CSV", async () => {
    const { deps } = await setup();
    expect(await previewUpload("contactos", deps, { name: "c.pdf", bytes: STOCK })).toEqual({ ok: false, error: "Los contactos se suben en Excel (.xlsx) o CSV." });
  });
});

describe("listas de precios por WhatsApp: también queda quién las cargó", () => {
  it("un número que no es del portal queda con su número", async () => {
    const prices = JsonStore.memory();
    const portal = JsonPortalStore.memory();
    const client = new FakeWhatsAppClient();
    process.env.ADMIN_NUMBERS = "51911111111";
    const bot = new BotHandler({ client, store: prices, settings: SETTINGS, portalStore: portal });
    await bot.handle({ id: "wamid.p1", from: "51911111111", timestamp: "1", type: "text", forwarded: false, text: "proveedor nuevo: Prov Demo\n295/80R22.5 Fenixway Valor 87 a 250\n11R22.5 Fenixway Flama 77 a 230" });
    expect(client.sent.map((m) => m.body ?? "").join("\n")).toContain("Guardé");
    expect((await portal.lastDataLoads()).map((l) => [l.fuente, l.usuario, l.canal])).toEqual([["precios:provdemo", "51911111111", "whatsapp"]]);
    delete process.env.ADMIN_NUMBERS;
  });
});
