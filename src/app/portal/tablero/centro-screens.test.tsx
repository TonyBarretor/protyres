/**
 * Corrida P, gestión — la pantalla /portal/tablero/centro (server component) y su exportación a Excel con el store JSON en
 * memoria (cartera inventada de centro-fixture.ts): el vendedor ve solo lo suyo, el supervisor el equipo, "muestra
 * insuficiente", filtro por tipo, proveedores de la competencia; Excel solo para supervisor y administrador.
 */
import ExcelJS from "exceljs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { centroFixture, type CentroFixture } from "@/lib/portal/dashboard/centro-fixture";
import type { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import type { PortalUser } from "@/lib/portal/store/types";

let store: JsonPortalStore;
let user: PortalUser | null;
let fx: CentroFixture;

vi.mock("@/lib/portal/auth/session", async (orig) => ({ ...(await orig<object>()), requireUser: async () => user, getCurrentUser: async () => user }));
vi.mock("@/lib/portal/store", () => ({ getPortalStore: async () => store }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/g, " ").replace(/\s+/g, " ");
/** Nombres de variables, claves o comandos que no deben verse en pantalla. */
const TECH = /sin_clasificar|ownerUserId|companyId|esCentro|npm |portal:|tipo=|\bnull\b|undefined/;

beforeAll(async () => {
  fx = await centroFixture();
  store = fx.store;
});

async function page(u: PortalUser, sp: Record<string, string> = {}) {
  user = u;
  const { default: Page } = await import("./centro/page");
  return renderToStaticMarkup(await Page({ searchParams: Promise.resolve(sp) }));
}

describe("tablero de centro de compra y sondeo", () => {
  it("supervisor: el equipo, por vendedor, relación con el resultado y botón de Excel", async () => {
    const html = await page(fx.sup);
    const t = text(html);
    expect(t).toContain("Centro de compra y sondeo · Equipo");
    expect(t).toContain("9 empresa(s) asignada(s) de tipo flota y sin clasificar (de 10 asignadas en total)");
    expect(t).toContain("Por vendedor");
    expect(t).toContain("Frank Prueba");
    expect(t).toContain("Mia Prueba");
    expect(t).toMatch(/Con decisor identificado 6 50 % \(3 de 6\) 17 % \(1 de 6\)/);
    expect(t).toMatch(/Sin decisor 3 muestra insuficiente muestra insuficiente/);
    expect(t).toContain("A quién le compran");
    expect(t).toContain("780 llantas al año");
    expect(t).toContain("llantas al año: sin dato");
    expect(html).toContain('href="/portal/tablero/centro/exportar?tipo=defecto"');
    expect(t).not.toMatch(TECH);
  });

  it("vendedor: solo lo suyo, sin selector de vendedor ni Excel", async () => {
    const html = await page(fx.mia, { vendedor: String(fx.frank.id) });
    const t = text(html);
    expect(t).toContain("Centro de compra y sondeo · tus empresas");
    expect(t).toContain("3 empresa(s) asignada(s)");
    expect(html).not.toContain('name="vendedor"');
    expect(t).not.toContain("Por vendedor");
    expect(t).not.toContain("Frank Prueba");
    expect(t).not.toContain("TRANSPORTES UNO");
    expect(html).not.toContain("/exportar");
    // Mia: 3 empresas sin decisor -> todo con muestra insuficiente
    expect(t).not.toMatch(/\d+ % \(\d+ de \d+\)/);
    expect(t).toContain("muestra insuficiente");
  });

  it("supervisor elige un vendedor y el tipo de cliente", async () => {
    const t = text(await page(fx.sup, { vendedor: String(fx.frank.id), tipo: "revendedor" }));
    expect(t).toContain("Centro de compra y sondeo · Frank Prueba");
    expect(t).toContain("1 empresa(s) asignada(s) de tipo revendedor (de 7 asignadas en total)");
    const todos = text(await page(fx.sup, { tipo: "todos" }));
    expect(todos).toContain("10 empresa(s) asignada(s) de tipo todos los tipos.");
  });

  it("el tablero principal enlaza al de centro de compra y filtra la participación por tipo", async () => {
    user = fx.sup;
    const { default: Page } = await import("./page");
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ tipo: "revendedor" }) }));
    expect(html).toContain('href="/portal/tablero/centro"');
    expect(text(html)).toContain("Solo clientes de tipo revendedor.");
    expect(html).toMatch(/<option value="revendedor" selected="">Revendedor<\/option>/);
  });
});

describe("exportación a Excel de lugares, personas y sondeos", () => {
  async function download(u: PortalUser | null, q = "") {
    user = u;
    const { GET } = await import("./centro/exportar/route");
    return GET(new Request(`http://localhost/portal/tablero/centro/exportar${q}`));
  }

  it("vendedor y técnico: 403; sin sesión: al ingreso", async () => {
    expect((await download(fx.frank)).status).toBe(403);
    expect((await download(fx.tec)).status).toBe(403);
    const res = await download(null);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/portal/login");
  });

  it("supervisor y administrador: tres hojas, sin caché", async () => {
    for (const u of [fx.sup, fx.admin]) {
      const res = await download(u, "?tipo=todos");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("spreadsheetml");
      expect(res.headers.get("cache-control")).toContain("no-store");
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await res.arrayBuffer());
      expect(wb.worksheets.map((w) => w.name)).toEqual(["Lugares", "Personas", "Sondeos"]);
      expect(wb.getWorksheet("Personas")!.rowCount - 1).toBe(7);
    }
  });

  it("con vendedor y tipo: solo esas empresas", async () => {
    const res = await download(fx.sup, `?tipo=defecto&vendedor=${fx.mia.id}`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    expect(JSON.stringify(wb.getWorksheet("Personas")!.getSheetValues())).toContain("Carlos Llantero");
    expect(JSON.stringify(wb.getWorksheet("Personas")!.getSheetValues())).not.toContain("Decisor F1");
  });
});
