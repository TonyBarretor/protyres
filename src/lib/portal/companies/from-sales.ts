/**
 * Empresas con ventas reales que no están en el portal (npm run portal:import-ruc -- --desde-ventas / --ventas <xlsx>):
 * los RUC de cliente de las ventas reales (sin demo ni anuladas; solo RUC de 11 dígitos: las boletas con DNI quedan fuera),
 * con la razón social más usada en sus líneas. Las que el padrón del MTC no trae se crean a mano (`createSalesClients`):
 * origen "manual", sin flota, sin sector ni departamento, y sin dueño (son clientes existentes: el vendedor se asigna en
 * el portal). El cliente final de leasing no entra: en las ventas solo está su RUC, sin razón social.
 */
import { saleActive } from "../store/shared";
import type { Company, PortalStore } from "../store/types";
import { rucProblem } from "./manual";

export interface SalesClient {
  ruc: string;
  razonSocial: string;
  lineas: number;
}

type SaleRow = { ruc: string; razonSocial?: string | null; isDemo?: boolean; detalle?: { excluida?: boolean } | null };

export function salesClients(sales: readonly SaleRow[]): SalesClient[] {
  const by = new Map<string, { lineas: number; names: Map<string, number> }>();
  for (const s of sales) {
    if (s.isDemo || !saleActive(s as Parameters<typeof saleActive>[0])) continue;
    const ruc = (s.ruc ?? "").replace(/\D/g, "");
    if (ruc.length !== 11) continue;
    const e = by.get(ruc) ?? { lineas: 0, names: new Map<string, number>() };
    e.lineas++;
    const name = (s.razonSocial ?? "").replace(/\s+/g, " ").trim();
    if (name) e.names.set(name, (e.names.get(name) ?? 0) + 1);
    by.set(ruc, e);
  }
  return [...by.entries()]
    .map(([ruc, e]) => ({ ruc, lineas: e.lineas, razonSocial: [...e.names.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? "" }))
    .sort((a, b) => a.ruc.localeCompare(b.ruc));
}

export interface SalesClientsPlan {
  clientes: SalesClient[];
  /** Ya están en el portal (padrón o manuales). */
  enPortal: SalesClient[];
  /** RUC inválidos (dígito verificador o prefijo): no se importan. */
  invalidos: { cliente: SalesClient; problema: string }[];
  /** Los que se buscan en el padrón del MTC. */
  aImportar: SalesClient[];
}

export async function planSalesClients(store: Pick<PortalStore, "getCompaniesByRucs">, clientes: SalesClient[]): Promise<SalesClientsPlan> {
  const existing = new Set((await store.getCompaniesByRucs(clientes.map((c) => c.ruc))).map((c) => c.ruc));
  const enPortal = clientes.filter((c) => existing.has(c.ruc));
  const rest = clientes.filter((c) => !existing.has(c.ruc));
  const invalidos = rest.flatMap((c) => {
    const p = rucProblem(c.ruc);
    return p ? [{ cliente: c, problema: p }] : [];
  });
  const bad = new Set(invalidos.map((i) => i.cliente.ruc));
  return { clientes, enPortal, invalidos, aImportar: rest.filter((c) => !bad.has(c.ruc)) };
}

/** Crea a mano las que el MTC no trae (sin dueño). Una que ya exista no se toca. */
export async function createSalesClients(store: Pick<PortalStore, "createManualCompany" | "updateCompany">, clientes: SalesClient[], createdBy: number): Promise<{ creadas: Company[]; yaExistian: number; sinNombre: SalesClient[] }> {
  const creadas: Company[] = [];
  const sinNombre: SalesClient[] = [];
  let yaExistian = 0;
  for (const c of clientes) {
    if (!/\p{L}{2}/u.test(c.razonSocial)) {
      sinNombre.push(c);
      continue;
    }
    const r = await store.createManualCompany({ ruc: c.ruc, razonSocial: c.razonSocial, sector: null, departamento: null, unidades: null, createdBy });
    if (!r.created) {
      yaExistian++;
      continue;
    }
    creadas.push((await store.updateCompany(r.company.id, { ownerUserId: null })) ?? r.company);
  }
  return { creadas, yaExistian, sinNombre };
}
