/**
 * Limpieza única del stock propio (npm run portal:limpiar-stock): la forma de producción con datos inventados —el último
 * PDF (23/11), restos de dos PDF anteriores (05/10 y 17/11) y una cotización cargada como lista de un "proveedor".
 */
import { describe, expect, it } from "vitest";
import type { PriceRow } from "../ingest/types";
import { JsonStore } from "./json-store";
import { applyStockCleanup, planStockCleanup } from "./stock-cleanup";
import { stockOriginKey } from "./types";

function row(id: string, o: Partial<PriceRow> = {}): PriceRow {
  return {
    id,
    provider: "Protyres",
    kind: "stock",
    code: id.toUpperCase(),
    description: `295/80R22.5 PRUEBA ${id}`,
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
    stockByWarehouse: { "San Luis": 10 },
    priceDate: "2026-11-23",
    source: "pdf",
    sourceRef: "STOCK PROTYRES 23112026.pdf",
    ...o,
  };
}

const OLD_OCT = "STOCK PROTYRES 05102026 From Odoo.pdf";
const OLD_NOV = "STOCK PROTYRES 17112026.pdf";

async function world(): Promise<JsonStore> {
  const s = JsonStore.memory();
  await s.upsertRows([row("n1", { stock: 40 }), row("n2", { stock: 12 }), row("n3", { stock: 0, stockByWarehouse: undefined })]);
  await s.upsertRows([row("o1", { stock: 300, priceDate: "2026-10-05", sourceRef: OLD_OCT, notes: "reserva: 2" }), row("o2", { stock: 71, priceDate: "2026-10-05", sourceRef: OLD_OCT })], { markLoad: false });
  await s.upsertRows([row("o3", { stock: 2, priceDate: "2026-11-17", sourceRef: OLD_NOV })], { markLoad: false });
  await s.upsertRows([row("j1", { provider: "JCH", kind: "provider", cost: 300, sourceRef: "jch.xlsx", source: "excel" })]);
  const junk = (id: string): PriceRow => row(id, { provider: "es un formato de cotización", kind: "provider", cost: 99, sourceRef: "Cotizacion 443.xlsx", source: "excel", priceDate: "2026-10-15" });
  await s.upsertRows([junk("x1"), junk("x2"), junk("x3")]);
  await s.setStockDeductions("oc:1", "OC 1", [{ rowId: "n1", origin: stockOriginKey("Protyres", "stock"), warehouse: "San Luis", quantity: 4, description: "n1" }]);
  return s;
}

describe("limpieza única del stock propio", () => {
  it("lista los restos de PDF anteriores y la cotización cargada como lista, sin cambiar nada", async () => {
    const s = await world();
    const before = await s.allRows();
    const plan = planStockCleanup(before);
    expect(plan.latest).toEqual({ provider: "Protyres", sourceRef: "STOCK PROTYRES 23112026.pdf", fecha: "2026-11-23", filas: 3 });
    expect(plan.viejas.map((f) => [f.sourceRef, f.filas.map((r) => r.code)])).toEqual([
      [OLD_NOV, ["O3"]],
      [OLD_OCT, ["O1", "O2"]],
    ]);
    expect(plan.aCero.map((r) => r.code)).toEqual(["O3", "O1", "O2"]);
    expect(plan.basura.map((r) => r.id)).toEqual(["x1", "x2", "x3"]);
    expect(await s.allRows()).toEqual(before);
  });

  it("aplicar: los restos quedan en 0 sin borrarse, la basura se borra; el último PDF, las listas y el contador de pedidos no cambian", async () => {
    const s = await world();
    const before = new Map((await s.allRows()).map((r) => [r.id, r]));
    const r = await applyStockCleanup(s, planStockCleanup(await s.allRows()));
    expect(r).toEqual({ enCero: 3, borradas: 3 });
    const after = new Map((await s.allRows()).map((x) => [x.id, x]));
    for (const id of ["o1", "o2", "o3"]) {
      expect(after.get(id)).toMatchObject({ code: id.toUpperCase(), description: before.get(id)!.description, stock: 0, priceDate: "2026-11-23", sourceRef: "STOCK PROTYRES 23112026.pdf" });
      expect(after.get(id)!.stockByWarehouse).toBeUndefined();
    }
    expect(after.get("o1")!.notes).toBeUndefined(); // sin la reserva
    for (const id of ["n1", "n2", "n3", "j1"]) expect(after.get(id)).toEqual(before.get(id));
    for (const id of ["x1", "x2", "x3"]) expect(after.has(id)).toBe(false);
    expect((await s.listStockDeductions()).map((d) => [d.rowId, d.quantity])).toEqual([["n1", 4]]);
    // una segunda vez no encuentra nada que hacer
    const again = planStockCleanup(await s.allRows());
    expect(again.aCero).toEqual([]);
    expect(again.basura).toEqual([]);
  });
});
