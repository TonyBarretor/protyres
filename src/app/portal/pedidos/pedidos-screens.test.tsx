/**
 * Corrida T (parte A) — pantalla Pedidos contra el store JSON en memoria: el campo de OC ("Por regularizar — …" o el n°),
 * el filtro "OC por regularizar" con los días transcurridos (el más antiguo primero), el vendedor ve solo los suyos y el
 * supervisor los de todos (con el vendedor); el técnico no la tiene. Empresas y personas inventadas.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import type { PortalUser } from "@/lib/portal/store/types";
import { addDays } from "@/lib/portal/ui/time";
import { navLinks } from "../_components/Nav";

const store = JsonPortalStore.memory();
let user: PortalUser;
let frank: PortalUser;
let juan: PortalUser;
let sara: PortalUser;
let tito: PortalUser;

vi.mock("@/lib/portal/auth/session", async (orig) => ({ ...(await orig<object>()), requireUser: async () => user }));
vi.mock("@/lib/portal/store", () => ({ getPortalStore: async () => store }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
}));

const { default: PedidosPage } = await import("./page");
const sp = (v: Record<string, string> = {}) => Promise.resolve(v);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ");
const render = async (v: Record<string, string> = {}) => text(renderToStaticMarkup(await PedidosPage({ searchParams: sp(v) })));
const pedido = (cantidad: number) => ({ files: [{ fileName: "Pedido.xlsx", data: { fecha: "2026-12-01", atc: "x", moneda: "USD", cliente: { razonSocial: "x", ruc: "1" }, items: [{ cantidad, medida: "295/80R22.5", marca: "Fenixway", modelo: "Valor 87", precioUnitarioConIgv: 472 }] } }] });

beforeAll(async () => {
  frank = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000801", rol: "vendedor" });
  juan = await store.upsertUser({ nombre: "Juan Prueba", whatsapp: "51900000802", rol: "vendedor" });
  sara = await store.upsertUser({ nombre: "Sara Supervisora", whatsapp: "51900000803", rol: "supervisor" });
  tito = await store.upsertUser({ nombre: "Tito Técnico", whatsapp: "51900000804", rol: "tecnico" });
  const r = await store.upsertCompanies([
    { ruc: "20999300001", razonSocial: "TRANSPORTES PEDIDO UNO S.A.C.", sector: "carga" },
    { ruc: "20999300002", razonSocial: "BUSES PEDIDO DOS S.A.C.", sector: "pasajeros" },
  ]);
  const uno = r.ids["20999300001"];
  const dos = r.ids["20999300002"];
  await store.updateCompany(uno, { ownerUserId: frank.id });
  await store.updateCompany(dos, { ownerUserId: juan.id });
  const now = new Date();
  const mk = async (companyId: number, userId: number, dias: number, patch: Record<string, unknown>) => {
    const o = await store.addPurchaseOrder({ companyId, userId, status: "pedido_generado", createdAt: addDays(now, -dias) });
    await store.updatePurchaseOrder(o.id, patch);
  };
  await mk(uno, frank.id, 5, { porRegularizar: true, aprobadoPor: "Ana Torres", aprobadoEl: "2026-12-01", pedido: pedido(4) });
  await mk(uno, frank.id, 1, { numero: "4500123", pedido: pedido(2) });
  await mk(uno, frank.id, 9, { porRegularizar: true, numero: "4500999", regularizadaAt: addDays(now, -2), pedido: pedido(6) });
  await mk(dos, juan.id, 2, { porRegularizar: true, pedido: pedido(8) });
});

describe("Pedidos", () => {
  it("vendedor: los suyos con el campo de OC; el filtro OC por regularizar con los días", async () => {
    user = frank;
    let t = await render();
    expect(t).toContain("Todos (3)");
    expect(t).toContain("OC por regularizar (1)");
    expect(t).toContain("OC 4500123");
    expect(t).toContain("aprobado por correo el 01/12 por Ana Torres");
    expect(t).toContain("regularizada el");
    expect(t).not.toContain("BUSES PEDIDO DOS");
    expect(t).not.toContain("Vendedor");
    t = await render({ filtro: "por_regularizar" });
    expect(t).toContain("Días sin OC");
    expect(t).toContain("hace 5 días");
    expect(t).toContain("4 × 295/80R22.5 FENIXWAY VALOR 87");
    expect(t).not.toContain("OC 4500123");
    expect(t).not.toContain("4500999");
  });

  it("supervisor: los de todos con el vendedor, el más antiguo primero", async () => {
    user = sara;
    const t = await render({ filtro: "por_regularizar" });
    expect(t).toContain("OC por regularizar (2)");
    expect(t.indexOf("TRANSPORTES PEDIDO UNO")).toBeLessThan(t.indexOf("BUSES PEDIDO DOS"));
    expect(t).toContain("Juan Prueba");
    expect(t).toContain("hace 2 días");
  });

  it("técnico: no la tiene (ni en el menú)", async () => {
    user = tito;
    await expect(PedidosPage({ searchParams: sp() })).rejects.toThrow("notFound");
    expect(navLinks({ pedidos: true }).map((l) => l.label)).toContain("Pedidos");
    expect(navLinks({}).map((l) => l.label)).not.toContain("Pedidos");
  });
});
