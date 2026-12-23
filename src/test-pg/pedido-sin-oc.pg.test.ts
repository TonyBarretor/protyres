/**
 * Corrida T (parte A) — pedido aprobado por correo (OC por regularizar) contra Postgres real (JSON = Postgres): columnas
 * nuevas de purchase_orders (por_regularizar, quién aprobó y cuándo, respaldo, regularizada_at, pedido jsonb), el filtro
 * porRegularizar, los listados sin archivos, y la tarea "Pedir OC" de la Agenda (agendar, repetir, cerrar).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agendarPedirOc, cerrarPedirOc, repetirPedirOc } from "../lib/portal/order/sin-oc";
import { JsonPortalStore } from "../lib/portal/store/json-portal-store";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { PortalStore } from "../lib/portal/store/types";
import { testDbUrl, truncateAll } from "./harness";
import { bothTraces, diffTraces } from "./parity";

let pg: PgPortalStore;

beforeAll(async () => {
  await truncateAll(testDbUrl());
  pg = PgPortalStore.connect(testDbUrl());
});
afterAll(async () => {
  await pg?.close();
});

const T = (d: number) => new Date(Date.UTC(2026, 11, 10 + d, 15, 0, 0));
const ids = (xs: { id: number }[]) => xs.map((x) => x.id);

async function scenario(s: PortalStore, trace: (label: string, v: unknown) => void): Promise<void> {
  const u = await s.upsertUser({ nombre: "Frank Pg", whatsapp: "51900000911", rol: "vendedor" });
  const r = await s.upsertCompanies([{ ruc: "20999500001", razonSocial: "TRANSPORTES SIN OC PG S.A.C.", sector: "carga" }]);
  const cid = r.ids["20999500001"];
  const a = await s.addPurchaseOrder({ companyId: cid, userId: u.id, status: "recibida", createdAt: T(0) });
  trace("nueva", a);
  const pedido = { files: [{ fileName: "Pedido ATC - X.xlsx", data: { fecha: "2026-12-10", atc: "Frank", items: [{ cantidad: 4, medida: "295/80R22.5", marca: "Fenixway", modelo: "Valor 87", precioUnitarioConIgv: 472 }] } }] };
  trace(
    "sinOc",
    await s.updatePurchaseOrder(a.id, { porRegularizar: true, aprobadoPor: "Ana Torres", aprobadoEl: "2026-12-09", respaldoFileName: "correo.jpg", respaldoMimeType: "image/jpeg", respaldoData: "anBn" }),
  );
  trace("generado", await s.updatePurchaseOrder(a.id, { status: "pedido_generado", pedido }));
  const b = await s.addPurchaseOrder({ companyId: cid, userId: u.id, numero: "4500111", status: "pedido_generado", createdAt: T(1) });
  trace("lista", await s.listPurchaseOrders({ companyId: cid }));
  trace("porRegularizar", ids(await s.listPurchaseOrders({ porRegularizar: true })));
  trace("noPorRegularizar", ids(await s.listPurchaseOrders({ porRegularizar: false })));
  trace("get", await s.getPurchaseOrder(a.id));

  const t1 = await agendarPedirOc(s, { orderId: a.id, companyId: cid, userId: u.id, nota: "Pedir OC a X", now: T(0) });
  trace("tarea", { tipo: t1.tipo, esPaso: t1.esPaso, origenRef: t1.origenRef, dueAt: t1.dueAt, intento: t1.intento });
  trace("tareaOtraVez", (await agendarPedirOc(s, { orderId: a.id, companyId: cid, userId: u.id, nota: "otra", now: T(0) })).id === t1.id);
  const done = await s.updateNextAction(t1.id, { estado: "hecha", doneAt: T(4), doneBy: u.id });
  const t2 = await repetirPedirOc(s, done!, T(4));
  trace("repetida", { intento: t2?.intento, dueAt: t2?.dueAt, nota: t2?.nota });

  trace("regularizada", await s.updatePurchaseOrder(a.id, { numero: "4500222", regularizadaAt: T(5) }));
  trace("cerradas", await cerrarPedirOc(s, { id: a.id, companyId: cid }, u.id, T(5)));
  trace("pendientes", (await s.listNextActions({ companyId: cid, estado: "pendiente" })).length);
  trace("porRegularizarDespues", ids(await s.listPurchaseOrders({ porRegularizar: true })));
  trace("sinRepetir", await repetirPedirOc(s, (await s.getNextAction(t2!.id))!, T(6)));
  trace("b", (await s.getPurchaseOrder(b.id))?.porRegularizar);
}

describe("pedido sin OC (Postgres = JSON)", () => {
  it("mismas salidas observables", async () => {
    const { json, pg: p } = await bothTraces<PortalStore>(JsonPortalStore.memory(), pg, scenario);
    expect(diffTraces(json, p)).toEqual([]);
    expect(json["porRegularizar"]).toHaveLength(1);
    expect(json["porRegularizarDespues"]).toEqual([]);
    expect(json["cerradas"]).toBe(1);
    expect(json["tareaOtraVez"]).toBe(true);
    expect(json["sinRepetir"]).toBeNull();
    expect(JSON.stringify(json["lista"])).not.toContain("anBn");
  });
});
