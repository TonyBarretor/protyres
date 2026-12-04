/**
 * Corrida N — datos inventados para las pruebas de invitaciones (y el sembrado del navegador): empresas, ventas reales y
 * demo, contactos y usuarios. RUC, nombres, correos y celulares son ficticios.
 */
import { JsonPortalStore } from "../../store/json-portal-store";
import type { PortalUser } from "../../store/types";

export const FX_ENV = { PORTAL_SESSION_SECRET: "secreto-de-prueba-0123456789", PORTAL_BASE_URL: "https://portal.ejemplo.pe" };

export const FX_RUC = {
  alfa: "20999999901",
  beta: "20999999902",
  gamma: "20999999903",
  delta: "20999999904",
  soloDemo: "20999999905",
  fuera: "20999999906",
  leasing: "20100047218",
} as const;

export interface InviteFixture {
  store: JsonPortalStore;
  ids: Record<"alfa" | "beta" | "gamma" | "delta" | "soloDemo", number>;
  frank: PortalUser;
  rosa: PortalUser;
  sup: PortalUser;
  tec: PortalUser;
}

/**
 * alfa (Frank, 12 unidades, Lima, 2 contactos con correo y celular), beta (Frank, 45, Arequipa, solo teléfono fijo),
 * gamma (Rosa, 150, Lima, solo correo), delta (sin dueño, 5 unidades, Piura, sin contactos), soloDemo (solo ventas demo),
 * más ventas de un RUC fuera del portal, de un banco de leasing y de un DNI.
 */
export async function inviteFixture(file: string | null = null): Promise<InviteFixture> {
  const store = file ? new JsonPortalStore(file) : new JsonPortalStore();
  const frank = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
  const rosa = await store.upsertUser({ nombre: "Rosa Prueba", whatsapp: "51900000002", rol: "vendedor" });
  const sup = await store.upsertUser({ nombre: "Sonia Supervisora", whatsapp: "51900000003", rol: "supervisor" });
  const tec = await store.upsertUser({ nombre: "Tito Técnico", whatsapp: "51900000004", rol: "tecnico" });
  const { ids: byRuc } = await store.upsertCompanies([
    { ruc: FX_RUC.alfa, razonSocial: "TRANSPORTES ALFA S.A.C.", departamento: "LIMA", unidades: 12 },
    { ruc: FX_RUC.beta, razonSocial: "BETA CARGA E.I.R.L.", departamento: "AREQUIPA", unidades: 45 },
    { ruc: FX_RUC.gamma, razonSocial: "GAMMA LOGISTICA S.A.", departamento: "LIMA", unidades: 150 },
    { ruc: FX_RUC.delta, razonSocial: "DELTA BUSES S.R.L.", departamento: "PIURA", unidades: 5 },
    { ruc: FX_RUC.soloDemo, razonSocial: "EMPRESA SOLO DEMO S.A.C.", departamento: "LIMA", unidades: 30 },
  ]);
  const ids = { alfa: byRuc[FX_RUC.alfa], beta: byRuc[FX_RUC.beta], gamma: byRuc[FX_RUC.gamma], delta: byRuc[FX_RUC.delta], soloDemo: byRuc[FX_RUC.soloDemo] };
  await store.setOwner(ids.alfa, frank.id);
  await store.setOwner(ids.beta, frank.id);
  await store.setOwner(ids.gamma, rosa.id);
  await store.setOwner(ids.soloDemo, frank.id);
  await store.insertSales([
    { fecha: "2026-11-20", ruc: FX_RUC.alfa, razonSocial: "TRANSPORTES ALFA S.A.C.", cantidad: 8, origen: "excel" },
    { fecha: "2026-06-10", ruc: FX_RUC.beta, razonSocial: "BETA CARGA E.I.R.L.", cantidad: 4, origen: "excel" },
    { fecha: "2025-08-01", ruc: FX_RUC.gamma, razonSocial: "GAMMA LOGISTICA S.A.", cantidad: 20, origen: "excel" },
    { fecha: "2026-10-01", ruc: FX_RUC.delta, razonSocial: "DELTA BUSES S.R.L.", cantidad: 2, origen: "excel" },
    { fecha: "2026-11-01", ruc: FX_RUC.soloDemo, razonSocial: "EMPRESA SOLO DEMO S.A.C.", cantidad: 6, origen: "demo", isDemo: true },
    { fecha: "2026-09-01", ruc: FX_RUC.fuera, razonSocial: "FUERA DEL PADRON S.A.C.", cantidad: 4, origen: "excel" },
    { fecha: "2026-09-02", ruc: FX_RUC.leasing, razonSocial: "BANCO DE PRUEBA", cantidad: 10, origen: "excel" },
    { fecha: "2026-09-03", ruc: "40999999", razonSocial: "PERSONA NATURAL", cantidad: 2, origen: "excel" },
  ]);
  await store.addContact({ companyId: ids.alfa, nombre: "Ana Alfa", cargo: "Jefa de flota", email: "ana@alfa.example", telefono: "987 654 321" });
  await store.addContact({ companyId: ids.alfa, nombre: "Luis Alfa", cargo: "Gerente", email: "luis@alfa.example", telefono: "+51 912-345-678" });
  await store.addContact({ companyId: ids.beta, nombre: "Berta Beta", cargo: null, email: null, telefono: "01 444 5555" });
  await store.addContact({ companyId: ids.gamma, nombre: "Gonzalo Gamma", cargo: "Compras", email: "gonzalo@gamma.example", telefono: null });
  return { store, ids, frank, rosa, sup, tec };
}
