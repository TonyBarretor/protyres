/**
 * Corrida O — inventario de datos (/portal/datos y `datos`): agregados de los dos stores, registro de cargas y semáforo,
 * con base vacía, parcial y completa (datos inventados: __fixtures__/data.ts).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { JsonStore } from "../../store/json-store";
import { JsonPortalStore } from "../store/json-portal-store";
import { DatosSchema } from "./config";
import { CUSTOMERS, NOW, partialStores, row } from "./__fixtures__/data";
import { buildInventory, countByEstado, desactualizadoTexto, loadInventory, semaforo, type FuenteDatos } from "./inventory";
import { FUENTE, fuenteDePrecios, recordLoadSafely, TERMINAL_USER } from "./loads";
import { inventoryBotText } from "./summary";

const UMBRALES = DatosSchema.parse({}).umbralesDias;
const opts = { customers: CUSTOMERS, umbrales: UMBRALES, mtcCut: "20251231", now: NOW };
const byId = (list: FuenteDatos[], id: string) => {
  const f = list.find((x) => x.id === id);
  if (!f) throw new Error(`sin fuente ${id}: ${list.map((x) => x.id).join(", ")}`);
  return f;
};
const PIEZAS = { tipoVia: "AV.", nombreVia: "DEMO", tipoZona: null, nombreZona: null, numero: "100", interior: null, lote: null, dpto: null, manzana: null, kilometro: null };

describe("semáforo y umbrales", () => {
  it("sin registros: Falta cargar; dentro del umbral: Al día; pasado: Desactualizado hace N días", () => {
    expect(semaforo(0, "2026-12-01", 7, NOW)).toMatchObject({ estado: "falta", texto: "Falta cargar" });
    expect(semaforo(36, "2026-11-27", 7, NOW)).toMatchObject({ estado: "al_dia", texto: "Al día", dias: 7 });
    expect(semaforo(36, "2026-11-23", 7, NOW)).toMatchObject({ estado: "desactualizado", texto: "Desactualizado hace 11 días", dias: 11 });
    expect(desactualizadoTexto(1)).toBe("Desactualizado hace 1 día");
    // sin umbral (contactos, usuarios): con registros siempre al día
    expect(semaforo(3, "2020-01-01", null, NOW)).toMatchObject({ estado: "al_dia" });
  });

  it("los umbrales salen de config/portal.json (datos.umbralesDias) con los valores pedidos por defecto", () => {
    expect(UMBRALES.stock).toBe(7);
    expect(UMBRALES.ventas).toBe(35);
    const custom = DatosSchema.parse({ umbralesDias: { stock: 15 } }).umbralesDias;
    expect(custom.stock).toBe(15);
    expect(custom.ventas).toBe(35);
    expect(() => DatosSchema.parse({ umbralesDias: { stock: 0 } })).toThrow();
  });

  it("el día se cuenta en hora de Lima (a las 22:00 de Lima ya es el día siguiente en UTC)", () => {
    const late = new Date("2026-12-04T03:30:00Z"); // 03/12 22:30 en Lima
    expect(semaforo(1, "2026-11-26", 7, late)).toMatchObject({ estado: "al_dia", dias: 7 });
  });
});

describe("agregados de los stores", () => {
  it("dataSummary del cotizador: filas, unidades y fecha por archivo; cargas, proveedores y ajustes de contrato", async () => {
    const empty = await JsonStore.memory().dataSummary();
    expect(empty).toEqual({ sources: [], stockLoads: [], suppliers: { count: 0, withTerms: 0, lastUpdated: null }, contractItems: [] });
    const { prices } = await partialStores();
    await prices.setContractItem("seguridaddemo", { id: "v99", price: 101 });
    const s = await prices.dataSummary();
    const stock = s.sources.filter((x) => x.kind === "stock").sort((a, b) => b.lastPriceDate.localeCompare(a.lastPriceDate));
    expect(stock.map((x) => [x.sourceRef, x.rows, x.units, x.lastPriceDate])).toEqual([
      ["STOCK PROTYRES 23112026.pdf", 2, 36, "2026-11-23"],
      ["STOCK PROTYRES 05102026 From Odoo.pdf", 1, 2, "2026-10-05"],
    ]);
    expect(s.stockLoads.map((l) => l.origin).sort()).toEqual(["protyres|stock", "provdemo|provider"]);
    expect(s.suppliers).toMatchObject({ count: 1, withTerms: 1 });
    expect(s.contractItems).toMatchObject([{ customer: "seguridaddemo", count: 1 }]);
  });

  it("dataCounts del portal y registro de cargas (la última por fuente), también después de guardar y volver a abrir", async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "datos-")), "portal.json");
    const portal = new JsonPortalStore(file);
    expect((await portal.dataCounts()).sales).toEqual({ reales: 0, demo: 0, desde: null, hasta: null });
    const ana = await portal.upsertUser({ nombre: "Ana Admin", whatsapp: "51900000009", rol: "admin" });
    await portal.recordDataLoad({ fuente: FUENTE.stock, archivo: "viejo.pdf", filas: 10, canal: "whatsapp", usuario: "Ana Admin", userId: ana.id, at: new Date("2026-11-20T15:00:00Z") });
    await portal.recordDataLoad({ fuente: FUENTE.stock, archivo: "STOCK PROTYRES 23112026.pdf", filas: 36, canal: "portal", usuario: "Ana Admin", userId: ana.id, at: new Date("2026-11-25T15:00:00Z") });
    await portal.recordDataLoad({ fuente: FUENTE.sunat, archivo: "padron_reducido_ruc.zip", filas: 5, canal: "terminal", usuario: TERMINAL_USER, at: new Date("2026-11-23T15:00:00Z") });
    await portal.flush();
    const again = new JsonPortalStore(file);
    const last = await again.lastDataLoads();
    expect(last.map((l) => [l.fuente, l.archivo, l.filas, l.canal])).toEqual([
      ["stock", "STOCK PROTYRES 23112026.pdf", 36, "portal"],
      ["sunat", "padron_reducido_ruc.zip", 5, "terminal"],
    ]);
    expect(last[0].createdAt).toBeInstanceOf(Date);
  });

  it("recordLoadSafely busca al usuario por su número y nunca hace fallar la carga", async () => {
    const { portal } = await partialStores();
    expect(await recordLoadSafely(portal, { fuente: fuenteDePrecios("Protyres", "stock"), archivo: "a.pdf", filas: 3, canal: "whatsapp", phone: "+51 900 000 009" })).toBe(true);
    expect((await portal.lastDataLoads())[0]).toMatchObject({ fuente: "stock", usuario: "Ana Admin", canal: "whatsapp" });
    await recordLoadSafely(portal, { fuente: fuenteDePrecios("Prov Demo", "provider"), canal: "whatsapp", phone: "51911111111" });
    expect((await portal.lastDataLoads()).find((l) => l.fuente === "precios:provdemo")?.usuario).toBe("51911111111");
    const broken = Object.assign(Object.create(portal), { recordDataLoad: async () => Promise.reject(new Error("tabla data_loads no existe")) });
    const logs: string[] = [];
    expect(await recordLoadSafely(broken, { fuente: "stock", canal: "portal" }, (m) => logs.push(m))).toBe(false);
    expect(logs[0]).toContain("no pude registrar");
  });
});

describe("inventario con base vacía, parcial y completa", () => {
  it("vacía: todo lo que se carga con un archivo dice Falta cargar; lo que crece con el uso no", async () => {
    const list = await loadInventory(JsonStore.memory(), JsonPortalStore.memory(), { ...opts, customers: [] });
    for (const id of ["stock", "lista_propia", "precios", "proveedores", "ventas", "mtc", "sunat", "contactos", "contratos", "prioritarios", "usuarios"]) {
      expect(byId(list, id).estadoTexto, id).toBe("Falta cargar");
    }
    // lo que se calcula solo (al cargar stock, ventas o el padrón) no se "carga"
    for (const id of ["match", "puntajes"]) expect(byId(list, id)).toMatchObject({ estado: "falta", estadoTexto: "Falta calcular" });
    expect(byId(list, "empresas_manuales").estadoTexto).toBe("Se llena con el uso");
    expect(byId(list, "perfiles_pedido").estadoTexto).toBe("Se llena con el uso");
    expect(byId(list, "ventas").detalle).toBe("Nunca se cargó el reporte de Odoo");
    expect(list.find((f) => f.id === "ventas_demo")).toBeUndefined();
    expect(countByEstado(list).al_dia).toBe(0);
  });

  it("parcial (stock del 23/11 al 04/12): stock desactualizado hace 11 días, la lista del proveedor al día, ventas por cargar", async () => {
    const { prices, portal } = await partialStores();
    const list = await loadInventory(prices, portal, opts);
    const stock = byId(list, "stock");
    expect(stock).toMatchObject({ estado: "desactualizado", estadoTexto: "Desactualizado hace 11 días", fecha: "2026-11-23", detalle: "2 productos · 36 unidades", archivo: "STOCK PROTYRES 23112026.pdf", subida: "stock" });
    // la fila del archivo de octubre sigue contando como stock: se dice
    expect(stock.registros).toBe(3);
    expect(stock.nota).toContain("1 fila de 1 archivo anterior (05/10)");
    // cargado antes del registro de cargas: hora del store, quién desconocido
    expect(stock.cargadoAt).toBeInstanceOf(Date);
    expect(stock.cargadoPor).toBeNull();
    expect(byId(list, "precios:provdemo")).toMatchObject({ nombre: "Precios Prov Demo", estado: "al_dia", fecha: "2026-11-25", registros: 1 });
    expect(byId(list, "proveedores")).toMatchObject({ estado: "al_dia", detalle: "1 proveedor · 1 con pago o entrega recordados", subida: "proveedores" });
    expect(byId(list, "ventas")).toMatchObject({ estado: "falta", subida: "ventas" });
    expect(byId(list, "mtc")).toMatchObject({ estado: "al_dia", registros: 2, fecha: "2025-12-31", fechaEtiqueta: "corte", soloAdministrador: true });
    expect(byId(list, "sunat")).toMatchObject({ estado: "falta", soloAdministrador: true });
    expect(byId(list, "usuarios").detalle).toBe("1 administrador, 1 vendedor · sin supervisor");
    expect(byId(list, "contratos").detalle).toBe("Seguridad Demo: contrato de 1 ítem · Cliente Simple: sin contrato");
  });

  it("completa: todo al día, con quién cargó cada cosa (registro, subida de ventas o creador del contacto)", async () => {
    const { prices, portal } = await partialStores();
    // stock nuevo (01/12) cargado por el portal; quedó el archivo viejo
    await prices.upsertRows([row("p1", { stock: 40, priceDate: "2026-12-01", sourceRef: "STOCK_PROTYRES_01122026.pdf" })]);
    await portal.recordDataLoad({ fuente: FUENTE.stock, archivo: "STOCK_PROTYRES_01122026.pdf", filas: 1, canal: "portal", usuario: "Ana Admin" });
    await prices.upsertRows([row("o1", { kind: "own", cost: 200, stock: null, priceDate: "2026-11-30", sourceRef: "LISTA DE PRECIOS.pdf" })]);
    const ana = (await portal.getUserByWhatsapp("51900000009"))!;
    await portal.upsertUser({ nombre: "Sofi Supervisora", whatsapp: "51900000003", rol: "supervisor" });
    await portal.insertSales([
      { fecha: "2025-01-02", ruc: "20100000001", cantidad: 4 },
      { fecha: "2026-11-30", ruc: "20100000001", cantidad: 8 },
      { fecha: "2026-11-15", ruc: "20100000001", cantidad: 2, isDemo: true },
    ]);
    await portal.recordSalesUpload({ fileName: "Reporte_Ventas.xlsx", hash: "x", formato: "odoo", userId: ana.id, userName: "Ana Admin", userRol: "admin", inserted: 2, updated: 0, stats: {} });
    await portal.upsertSunat([{ ruc: "20100000001", encontrado: true, razonSocial: null, estado: "ACTIVO", condicion: "HABIDO", ubigeo: "150101", departamento: "LIMA", provincia: "LIMA", distrito: "LIMA", direccion: "Av. Demo 100", piezas: PIEZAS, anexos: 1, fecha: "2026-11-23" }]);
    await portal.replaceSunatLocales(["20100000001"], [{ ruc: "20100000001", ubigeo: "150101", departamento: "LIMA", provincia: "LIMA", distrito: "LIMA", direccion: "Jr. Demo 2", piezas: PIEZAS, fecha: "2026-11-23" }]);
    await portal.recordDataLoad({ fuente: FUENTE.sunat, archivo: "padron_reducido_ruc.zip", filas: 1, canal: "terminal", usuario: TERMINAL_USER });
    const co = (await portal.getCompanyByRuc("20100000002"))!;
    await portal.addContact({ companyId: co.id, nombre: "Juan Demo", cargo: "Jefe de flota", telefono: "900000001", createdBy: ana.id });
    await portal.setOrderProfile(co.id, { direccionFiscal: "Av. Demo", sucursales: { lima: {}, arequipa: {}, cusco: {} } });
    await portal.seedMatchProducts([{ code: "P1", aplicacion: null, prioridad: true }]);
    await portal.saveMatchRun({ motivo: "prueba", productos: 1, empresas: 2, filas: 2, duracionMs: 1, data: {}, runAt: new Date("2026-12-02T15:00:00Z") }, []);
    await portal.saveScoreRun({ empresas: 2, cutA: 1, cutB: 0, conteo: { A: 1, B: 1, C: 0 }, duracionMs: 1, runAt: new Date("2026-12-02T15:00:00Z") });
    const list = await loadInventory(prices, portal, opts);
    const off = list.filter((f) => f.estado !== "al_dia" && f.estado !== "uso").map((f) => `${f.id}: ${f.estadoTexto}`);
    expect(off).toEqual([]);
    expect(byId(list, "stock")).toMatchObject({ fecha: "2026-12-01", cargadoPor: "Ana Admin", archivo: "STOCK_PROTYRES_01122026.pdf" });
    expect(byId(list, "ventas")).toMatchObject({ registros: 2, detalle: "2 líneas · del 02/01/2025 al 30/11/2026", cargadoPor: "Ana Admin", archivo: "Reporte_Ventas.xlsx" });
    expect(byId(list, "ventas_demo")).toMatchObject({ registros: 1, estadoTexto: "Datos de prueba" });
    expect(byId(list, "sunat")).toMatchObject({ detalle: "1 RUC · 1 local anexo de 1 RUC", cargadoPor: TERMINAL_USER, fecha: "2026-11-23" });
    expect(byId(list, "contactos")).toMatchObject({ registros: 1, cargadoPor: "Ana Admin", subida: "contactos" });
    expect(byId(list, "perfiles_pedido").detalle).toBe("1 cliente · SEGURIDAD DEMO SA: 3 sucursales");
    expect(byId(list, "contratos").detalle).toContain("Seguridad Demo: contrato de 1 ítem, 3 sucursales recordadas");
    expect(byId(list, "usuarios").detalle).toBe("1 administrador, 1 supervisor, 1 vendedor");
    expect(byId(list, "prioritarios").detalle).toBe("1 de 1 producto del stock");
  });

  it("el mismo inventario con otro umbral: stock de 15 días deja al día el del 23/11", async () => {
    const { prices, portal } = await partialStores();
    const list = await loadInventory(prices, portal, { ...opts, umbrales: { ...UMBRALES, stock: 15 } });
    expect(byId(list, "stock").estado).toBe("al_dia");
  });

  it("una carga registrada vieja no se atribuye a una carga posterior hecha sin registro", () => {
    const base = { prices: { sources: [{ provider: "Protyres", kind: "stock", sourceRef: "b.pdf", rows: 1, units: 1, lastPriceDate: "2026-12-01" }], stockLoads: [{ origin: "protyres|stock", loadedAt: "2026-12-02T15:00:00.000Z" }], suppliers: { count: 0, withTerms: 0, lastUpdated: null }, contractItems: [] } };
    const raw = {
      ...base,
      portal: { companies: { mtc: 0, manual: 0, clientes: 0, lastManualAt: null }, fleet: 0, sales: { reales: 0, demo: 0, desde: null, hasta: null }, sunat: { padron: 0, fecha: null, locales: 0, localesRucs: 0, localesFecha: null }, users: [], contacts: { total: 0, empresas: 0, lastAt: null, lastBy: null }, orderProfiles: { total: 0, lastAt: null, sucursales: [] }, matchProducts: { total: 0, prioritarios: 0, lastPrioridadAt: null } },
      loads: [{ id: 1, fuente: "stock", archivo: "a.pdf", filas: 1, userId: 1, usuario: "Ana Admin", canal: "portal" as const, createdAt: new Date("2026-11-20T15:00:00Z") }],
      salesUpload: null,
      matchRun: null,
      scoreRun: null,
      customers: [],
      userNames: new Map<number, string>(),
      mtcCut: "20251231",
    };
    const stock = byId(buildInventory(raw, UMBRALES, NOW), "stock");
    expect(stock.cargadoPor).toBeNull();
    expect(stock.cargadoAt?.toISOString()).toBe("2026-12-02T15:00:00.000Z");
    expect(stock.archivo).toBe("b.pdf");
  });
});

describe("resumen para el bot", () => {
  it("pocas líneas: lo que falta y lo desactualizado primero, siempre stock y ventas, lo demás en una línea, y el enlace", async () => {
    const { prices, portal } = await partialStores();
    const text = inventoryBotText(await loadInventory(prices, portal, opts), NOW, "https://portal.demo/portal/datos");
    const lines = text.split("\n");
    expect(lines[0]).toBe("🗂️ *Datos del sistema* (04/12)");
    expect(text).toContain("🟡 *Stock propio*: 2 productos · 36 unidades, del 23/11 — desactualizado hace 11 días");
    expect(text).toContain("🔴 *Ventas reales*: Nunca se cargó el reporte de Odoo — falta cargar");
    expect(text).toMatch(/🟢 Al día: .*Precios Prov Demo.*Proveedores/);
    expect(lines.at(-1)).toBe("Detalle y subir archivos: https://portal.demo/portal/datos");
    expect(text.indexOf("🔴")).toBeLessThan(text.indexOf("🟡 *Stock"));
    expect(lines.length).toBeLessThanOrEqual(16);
  });
});
