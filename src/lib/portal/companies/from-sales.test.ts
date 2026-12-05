/**
 * Clientes con ventas reales que no están en el portal (npm run portal:import-ruc -- --desde-ventas): qué RUC cuentan,
 * cuáles ya están, y las manuales sin flota ni dueño. RUC y nombres inventados (con dígito verificador válido).
 */
import { describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store/json-portal-store";
import { createSalesClients, planSalesClients, salesClients } from "./from-sales";
import { rucCheckDigitOk } from "./manual";

/** RUC válido a partir de 10 dígitos (le pone el verificador). */
function ruc(base: string): string {
  for (let d = 0; d <= 9; d++) if (rucCheckDigitOk(base + d)) return base + d;
  throw new Error(base);
}
const A = ruc("2010000001");
const B = ruc("2010000002");
const C = ruc("2010000003");
const sale = (r: string, razonSocial: string, o: Record<string, unknown> = {}) => ({ ruc: r, razonSocial, isDemo: false, detalle: { excluida: false }, ...o });

describe("clientes de ventas reales", () => {
  it("solo RUC de 11 dígitos de ventas reales (sin demo ni anuladas), con la razón social más usada", () => {
    const list = salesClients([
      sale(A, "TRANSPORTES A SAC"),
      sale(A, "TRANSPORTES A S.A.C."),
      sale(A, "TRANSPORTES A S.A.C."),
      sale(B, "EMPRESA B", { isDemo: true }),
      sale(C, "EMPRESA C", { detalle: { excluida: true } }),
      sale("45678912", "PERSONA CON DNI"),
    ]);
    expect(list).toEqual([{ ruc: A, razonSocial: "TRANSPORTES A S.A.C.", lineas: 3 }]);
  });

  it("separa las que ya están en el portal y los RUC inválidos; crea a mano las que faltan, sin flota ni dueño", async () => {
    const store = JsonPortalStore.memory();
    const admin = await store.upsertUser({ nombre: "Ana Admin", whatsapp: "51900000009", rol: "admin" });
    await store.upsertCompanies([{ ruc: A, razonSocial: "TRANSPORTES A SAC", sector: "carga", departamento: "LIMA", unidades: 20, llantasPiso: 200, antiguedadMedia: 5 }]);
    const bad = A.slice(0, 10) + String((Number(A[10]) + 1) % 10);
    const plan = await planSalesClients(store, salesClients([sale(A, "A"), sale(B, "EMPRESA B SRL"), sale(bad, "MAL DIGITO")]));
    expect(plan.enPortal.map((c) => c.ruc)).toEqual([A]);
    expect(plan.invalidos.map((i) => i.cliente.ruc)).toEqual([bad]);
    expect(plan.aImportar.map((c) => c.ruc)).toEqual([B]);

    const r = await createSalesClients(store, [...plan.aImportar, { ruc: C, razonSocial: "", lineas: 1 }], admin.id);
    expect(r.creadas).toHaveLength(1);
    expect(r.sinNombre.map((c) => c.ruc)).toEqual([C]);
    const b = (await store.getCompanyByRuc(B))!;
    expect(b).toMatchObject({ razonSocial: "EMPRESA B SRL", origen: "manual", ownerUserId: null, unidades: 0, llantasPiso: 0, sector: null, departamento: null, createdBy: admin.id });
    // otra vez: no duplica
    expect(await createSalesClients(store, plan.aImportar, admin.id)).toMatchObject({ creadas: [], yaExistian: 1 });
  });
});
