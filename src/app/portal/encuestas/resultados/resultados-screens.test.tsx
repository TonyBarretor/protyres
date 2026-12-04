/**
 * Corrida N — pantallas de resultados de la encuesta de valor con el store JSON en memoria sembrado con los datos de
 * ejemplo (fixture.ts): la pestaña (alcance por rol, filtros, muestra insuficiente, sin pruebas), el resumen imprimible
 * (sin nombres), la exportación (sesión, alcance, sin pruebas) y el bloque de la ficha.
 */
import ExcelJS from "exceljs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import type { PortalUser } from "@/lib/portal/store/types";
import { seedValorDemo, type ValorDemo } from "@/lib/portal/survey/valor/fixture";

let store: JsonPortalStore;
let user: PortalUser | null;
let demo: ValorDemo;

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

beforeAll(async () => {
  delete process.env.ANTHROPIC_API_KEY;
  store = JsonPortalStore.memory();
  demo = await seedValorDemo(store);
});

async function tab(u: PortalUser, sp: Record<string, string> = {}) {
  user = u;
  const { ResultadosTab } = await import("./ResultadosTab");
  return renderToStaticMarkup(await ResultadosTab({ user: u, searchParams: { tab: "resultados", ...sp } }));
}

describe("pestaña Resultados", () => {
  it("supervisor: todos los bloques, sin respuestas de prueba; los filtros conservan la pestaña", async () => {
    const html = await tab(demo.users.supervisor);
    const t = text(html);
    for (const h of ["Participación", "Qué valoran", "Importancia frente a desempeño", "Fortaleza para comunicar", "Urgente mejorar", "No invertir más", "Indiferente", "Recomendación (NPS)", "Por qué nos compró la primera vez", "Frente a la competencia", "Por segmento", "En sus palabras", "Oportunidades"]) {
      expect(t, h).toContain(h);
    }
    expect(t).not.toContain("RESPUESTA DE PRUEBA");
    expect(t).not.toContain("Muestra insuficiente");
    expect(html).toContain('<input type="hidden" name="tab" value="resultados"/>');
    expect(html).toContain('name="vendedor"');
    expect(t).toContain("Sin empresa (enlace general)");
    expect(html).toContain("/portal/encuestas/exportar");
    expect(t).toContain("Sin modelo de lenguaje");
  });

  it("filtro con pocas respuestas: «muestra insuficiente (n)» y sin porcentajes", async () => {
    const html = await tab(demo.users.supervisor, { flota: "sin_empresa" });
    const t = text(html);
    expect(t).toMatch(/Muestra insuficiente \(2\)/);
    expect(t).not.toMatch(/\d+% promotores/);
    expect(t).toContain("Tamaño de flota: Sin empresa (enlace general)");
  });

  it("vendedor: solo sus clientes, sin filtro de vendedor ni respuestas sin empresa", async () => {
    const html = await tab(demo.users.lucia, { vendedor: String(demo.users.frank.id) });
    const t = text(html);
    expect(t).toContain("Tus clientes");
    expect(html).not.toContain('name="vendedor"');
    expect(t).not.toContain("sin enlazar");
    const frankNames = (await Promise.all(demo.companyIds.map((id) => store.getCompany(id)))).filter((c) => c!.ownerUserId === demo.users.frank.id).map((c) => c!.razonSocial);
    for (const n of frankNames) expect(t).not.toContain(n);
  });
});

describe("resumen imprimible", () => {
  it("5 hallazgos sin nombres de clientes; con muestra insuficiente no hay hallazgos", async () => {
    user = demo.users.supervisor;
    const { default: Page } = await import("../resumen/page");
    const t = text(renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) })));
    expect(t).toContain("Lo que nos dijeron nuestros clientes");
    expect((renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) })).match(/<h2>/g) ?? []).length).toBe(5);
    for (const w of ["DEMO S.A.C.", "Kallpa", "Juan Quispe", "Llantas del Sur", "Siempre tienen stock"]) expect(t).not.toContain(w);
    const few = text(renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ flota: "sin_empresa" }) })));
    expect(few).toContain("Muestra insuficiente (2)");
  });
});

describe("exportación a Excel", () => {
  async function download(u: PortalUser | null, q = "") {
    user = u;
    const { GET } = await import("../exportar/route");
    return GET(new Request(`http://localhost/portal/encuestas/exportar${q}`));
  }
  it("técnico: ni el Excel ni el resumen (la encuesta es de vendedor, supervisor y administrador)", async () => {
    const tecnico: PortalUser = { ...demo.users.frank, id: 9_999, nombre: "Técnico Demo", rol: "tecnico" };
    expect((await download(tecnico)).status).toBe(403);
    user = tecnico;
    const { default: Page } = await import("../resumen/page");
    await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow("notFound");
  });
  it("sin sesión -> login", async () => {
    const res = await download(null);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/portal/login");
  });
  it("supervisor: todas las reales (parciales y sin empresa), nunca las de prueba; vendedor: solo las suyas", async () => {
    const all = await store.listValueResponses();
    const res = await download(demo.users.supervisor);
    expect(res.headers.get("content-type")).toContain("spreadsheetml");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    const ws = wb.getWorksheet("Respuestas")!;
    expect(ws.rowCount - 1).toBe(all.length);
    const ids = (ws.getColumn(1).values as unknown[]).slice(2);
    for (const p of demo.pruebaIds) expect(ids).not.toContain(p);
    expect(JSON.stringify(ws.getSheetValues())).not.toContain("RESPUESTA DE PRUEBA");

    const mine = await store.listValueResponses({ ownerUserId: demo.users.frank.id });
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.load(await (await download(demo.users.frank)).arrayBuffer());
    expect(wb2.getWorksheet("Respuestas")!.rowCount - 1).toBe(mine.length);
  });
});

describe("ficha de la empresa", () => {
  it("una por persona con lo que valora, NPS, qué le falta y otros proveedores; el otro vendedor solo ve cuántas", async () => {
    const { loadValueSurveyBlock, ValueSurveyBlock } = await import("../../empresas/[id]/ValueSurveyBlock");
    const responses = await store.listValueResponses();
    const counts = new Map<number, number>();
    for (const r of responses) if (r.companyId && r.estado === "completa") counts.set(r.companyId, (counts.get(r.companyId) ?? 0) + 1);
    const id = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    const company = (await store.getCompany(id))!;
    const owner = [demo.users.frank, demo.users.lucia].find((u) => u.id === company.ownerUserId) ?? demo.users.supervisor;
    const t = text(renderToStaticMarkup(ValueSurveyBlock({ data: await loadValueSurveyBlock(store, company, owner) })!));
    expect(t).toContain("Encuesta de valor");
    expect(t).toContain("Qué valora");
    expect(t).toContain("Recomendación");
    expect(t.match(/respondió el|a medias/g)!.length).toBe(responses.filter((r) => r.companyId === id).length);
    const other = owner.id === demo.users.frank.id ? demo.users.lucia : demo.users.frank;
    if (company.ownerUserId !== null) {
      const t2 = text(renderToStaticMarkup(ValueSurveyBlock({ data: await loadValueSurveyBlock(store, company, other) })!));
      expect(t2).toContain("El detalle lo ven");
      expect(t2).not.toContain("Qué valora");
    }
    // la empresa con solo una respuesta de prueba no muestra el bloque
    const prueba = (await store.listValueResponses({ incluirPruebas: true })).find((r) => r.esPrueba && r.companyId !== null)!;
    const real = responses.filter((r) => r.companyId === prueba.companyId);
    const block = ValueSurveyBlock({ data: await loadValueSurveyBlock(store, (await store.getCompany(prueba.companyId!))!, demo.users.supervisor) });
    if (real.length === 0) expect(block).toBeNull();
    else expect(text(renderToStaticMarkup(block!))).not.toContain("RESPUESTA DE PRUEBA");
  });
});

describe("textos con una sola respuesta (visto en el navegador: «1 respuestas escribieron»)", () => {
  it("singular y plural bien escritos", async () => {
    const { ChoiceBars, CompetitionBlock } = await import("./blocks");
    const one = text(renderToStaticMarkup(CompetitionBlock({ c: { filas: [], conTexto: 1, marcas: [], proveedores: [] }, suficiente: true })));
    expect(one).toContain("1 respuesta escribió a quién más le compra.");
    const two = text(renderToStaticMarkup(CompetitionBlock({ c: { filas: [], conTexto: 2, marcas: [], proveedores: [] }, suficiente: true })));
    expect(two).toContain("2 respuestas escribieron a quién más le compran.");
    const bars = text(renderToStaticMarkup(ChoiceBars({ title: "x", c: { n: 1, opciones: [], otros: [] } })));
    expect(bars).toContain("1 respuesta");
    expect(bars).not.toContain("1 respuestas");
  });
});
