/**
 * Corrida O — inventario de datos en Postgres: las consultas de agregados (PgStore.dataSummary, PgPortalStore.dataCounts) y
 * el registro de cargas (data_loads) dan lo mismo que los stores JSON con la misma base parcial, y el inventario armado es
 * el mismo. Datos inventados (src/lib/portal/datos/__fixtures__/data.ts).
 */
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CUSTOMERS, NOW, seedPartial } from "../lib/portal/datos/__fixtures__/data";
import { DatosSchema } from "../lib/portal/datos/config";
import { loadInventory } from "../lib/portal/datos/inventory";
import { FUENTE, TERMINAL_USER } from "../lib/portal/datos/loads";
import { JsonPortalStore } from "../lib/portal/store/json-portal-store";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { PortalStore } from "../lib/portal/store/types";
import { JsonStore } from "../lib/store/json-store";
import { PgStore } from "../lib/store/pg-store";
import type { PriceStore } from "../lib/store/types";
import { testDbUrl, truncateAll } from "./harness";
import { bothTraces, diffTraces } from "./parity";

let prices: PgStore;
let portal: PgPortalStore;

beforeAll(async () => {
  await truncateAll(testDbUrl());
  prices = await PgStore.connect(testDbUrl());
  portal = PgPortalStore.connect(testDbUrl());
});
afterAll(async () => {
  await prices?.close();
  await portal?.close();
});

interface Pair {
  prices: PriceStore;
  portal: PortalStore;
}

async function scenario(s: Pair, trace: (label: string, v: unknown) => void): Promise<void> {
  trace("empty.summary", await s.prices.dataSummary());
  trace("empty.counts", await s.portal.dataCounts());
  trace("empty.loads", await s.portal.lastDataLoads());
  await seedPartial(s.prices, s.portal);
  const co = (await s.portal.getCompanyByRuc("20100000002"))!;
  const ana = (await s.portal.getUserByWhatsapp("51900000009"))!;
  await s.portal.addContact({ companyId: co.id, nombre: "Juan Demo", createdBy: ana.id });
  await s.portal.setOrderProfile(co.id, { sucursales: { lima: {}, cusco: {} } });
  await s.portal.insertSales([
    { fecha: "2025-01-02", ruc: "20100000001", cantidad: 4 },
    { fecha: "2026-11-30", ruc: "20100000001", cantidad: 8 },
    { fecha: "2026-11-15", ruc: "20100000001", cantidad: 2, isDemo: true },
  ]);
  await s.prices.setContractItem("seguridaddemo", { id: "v99", price: 101 });
  await s.portal.recordDataLoad({ fuente: FUENTE.stock, archivo: "a.pdf", filas: 1, canal: "whatsapp", usuario: "Ana Admin", userId: ana.id, at: new Date("2026-11-20T15:00:00Z") });
  await s.portal.recordDataLoad({ fuente: FUENTE.stock, archivo: "b.pdf", filas: 2, canal: "portal", usuario: "Ana Admin", userId: ana.id, at: new Date("2026-11-25T15:00:00Z") });
  await s.portal.recordDataLoad({ fuente: FUENTE.mtc, archivo: "corte 20251231", filas: 2, canal: "terminal", usuario: TERMINAL_USER, at: new Date("2026-11-22T15:00:00Z") });
  const summary = await s.prices.dataSummary();
  trace("summary.sources", [...summary.sources].sort((a, b) => `${a.provider}|${a.kind}|${a.sourceRef}`.localeCompare(`${b.provider}|${b.kind}|${b.sourceRef}`)));
  trace("summary.rest", { suppliers: summary.suppliers, contractItems: summary.contractItems, stockLoads: summary.stockLoads.map((l) => l.origin).sort() });
  trace("counts", await s.portal.dataCounts());
  trace("loads", (await s.portal.lastDataLoads()).map(({ id: _i, ...l }) => l));
  const list = await loadInventory(s.prices, s.portal, { customers: CUSTOMERS, umbrales: DatosSchema.parse({}).umbralesDias, mtcCut: "20251231", now: NOW });
  trace(
    "inventory",
    list.map((f) => ({ id: f.id, registros: f.registros, detalle: f.detalle, fecha: f.fecha, estado: f.estadoTexto, cargadoPor: f.cargadoPor, archivo: f.archivo })),
  );
}

describe("inventario de datos (Postgres = JSON)", () => {
  it("mismos agregados, mismo registro de cargas y mismo inventario", async () => {
    const { json, pg } = await bothTraces<Pair>({ prices: JsonStore.memory(), portal: JsonPortalStore.memory() }, { prices, portal }, scenario);
    expect(diffTraces(json, pg)).toEqual([]);
    expect(pg["loads"]).toMatchObject([{ fuente: "mtc" }, { fuente: "stock", archivo: "b.pdf" }]);
  });

  // corrida R: el padrón, SUNAT y el resumen de precios quedan en memoria con versión (tableStatsVersion). Una carga hecha
  // por otra conexión (otra instancia, un comando en la terminal) no pasa por esta instancia: se tiene que ver igual.
  it("lo guardado en memoria se vuelve a contar cuando otra conexión carga flota, SUNAT o precios", async () => {
    const before = await portal.dataCounts();
    const sumBefore = await prices.dataSummary();
    const other = postgres(testDbUrl(), { prepare: false, max: 1, onnotice: () => undefined });
    try {
      const [co] = await other`select id from companies order by id limit 1`;
      await other`insert into fleet_vehicles (company_id, placa, marca, clase, origen) values (${co.id}, 'ZZ-999', 'VOLVO', 'BUS', 'pasajeros')`;
      await other`insert into sunat_locales (ruc, piezas, fecha) values ('20100000001', '{}'::jsonb, '2026-12-01')`;
      await other`insert into prices (id, provider, kind, size, price_date, source, source_ref) values ('zz-1', 'OTRA', 'provider', '295/80R22.5', '2026-12-01', 'excel', 'zz.xlsx')`;
    } finally {
      await other.end({ timeout: 5 });
    }
    // las estadísticas de otra conexión se publican en segundos: se espera hasta 30 s
    let after = await portal.dataCounts();
    let sumAfter = await prices.dataSummary();
    for (let i = 0; i < 60 && (after.fleet === before.fleet || after.sunat.locales === before.sunat.locales || sumAfter.sources.length === sumBefore.sources.length); i++) {
      await new Promise((r) => setTimeout(r, 500));
      after = await portal.dataCounts();
      sumAfter = await prices.dataSummary();
    }
    expect(after.fleet).toBe(before.fleet + 1);
    expect(after.sunat.locales).toBe(before.sunat.locales + 1);
    expect(sumAfter.sources.some((x) => x.provider === "OTRA")).toBe(true);
  }, 60_000);
});
