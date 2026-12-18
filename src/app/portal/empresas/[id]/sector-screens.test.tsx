/**
 * Corrida U (4) — el sector del cliente en la ficha real (server component) con el store JSON en memoria: el sugerido dice
 * "sugerido" y su motivo, se confirma o cambia con un toque (botones de 44 px), vuelve al sugerido, "Sin clasificar" sin
 * evidencia, y un vendedor no toca el de otro. Solo se reemplazan la sesión, el store, el stock propio, la navegación y
 * los bloques asíncronos de crédito y encuesta.
 */
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import type { PortalUser } from "@/lib/portal/store/types";

const store = JsonPortalStore.memory();
let user: PortalUser;

vi.mock("@/lib/portal/auth/session", async (orig) => ({ ...(await orig<object>()), requireUser: async () => user }));
vi.mock("@/lib/portal/store", () => ({ getPortalStore: async () => store }));
vi.mock("@/lib/portal/auth/access", async (orig) => ({ ...(await orig<object>()), botWhatsapp: () => "51999000111" }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
vi.mock("@/lib/store/own-stock", () => ({ ownStockSource: () => ({ allRows: async () => [], listStockDeductions: async () => [] }) }));
vi.mock("./SurveyBlock", () => ({ SurveyBlock: () => null }));
vi.mock("../../_components/CreditBlock", () => ({ CreditBlock: () => null }));

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");

let frank: PortalUser;
let otro: PortalUser;
let sup: PortalUser;
let A: number; // de Frank, con sugerido
let B: number; // de otro vendedor
let D: number; // de Frank, sin evidencia

async function ficha(id: number): Promise<{ html: string; t: string }> {
  const { default: Page } = await import("./page");
  const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ id: String(id) }), searchParams: Promise.resolve({}) }));
  return { html, t: text(html) };
}

async function act(fn: (f: FormData) => Promise<void>, fields: Record<string, string | number>): Promise<string> {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, String(v));
  try {
    await fn(f);
  } catch (e) {
    const m = /^redirect:(.*)$/.exec((e as Error).message);
    if (m) return decodeURIComponent(m[1].replace(/\+/g, " "));
    throw e;
  }
  throw new Error("la acción no redirigió");
}

beforeAll(async () => {
  frank = await store.upsertUser({ nombre: "Frank Rodríguez", whatsapp: "51900000201", rol: "vendedor" });
  otro = await store.upsertUser({ nombre: "Otra Vendedora", whatsapp: "51900000202", rol: "vendedor" });
  sup = await store.upsertUser({ nombre: "Sara Supervisora", whatsapp: "51900000203", rol: "supervisor" });
  const up = await store.upsertCompanies([
    { ruc: "20700000101", razonSocial: "MINERA FICHA PRUEBA S.A.C.", sector: "carga", departamento: "LIMA", unidades: 12 },
    { ruc: "20700000102", razonSocial: "AJENA SECTOR PRUEBA S.A.C.", sector: "carga", departamento: "LIMA", unidades: 8 },
    { ruc: "20700000103", razonSocial: "INVERSIONES SIN PISTA S.A.C.", sector: "carga", departamento: "LIMA", unidades: 5 },
  ]);
  A = up.ids["20700000101"]!;
  B = up.ids["20700000102"]!;
  D = up.ids["20700000103"]!;
  await store.setOwner(A, frank.id);
  await store.setOwner(B, otro.id);
  await store.setOwner(D, frank.id);
  await store.setSectoresSugeridos([
    { companyId: A, sector: "mineria", motivo: "la razón social dice «MINERA»" },
    { companyId: B, sector: "carga_general", motivo: "la razón social dice «CARGO»" },
  ]);
});

describe("sector en la ficha", () => {
  it("el sugerido dice «sugerido» y su motivo, con «Confirmar» y los demás sectores a un toque", async () => {
    user = frank;
    const { html, t } = await ficha(A);
    expect(t).toContain("Sector: Minería sugerido (la razón social dice «MINERA»)");
    expect(t).toContain("Confirmar: Minería");
    expect(t).toContain("Elegir otro");
    for (const s of ["Construcción", "Cisterna / combustibles", "Courier y distribución", "Otro"]) expect(t).toContain(s);
    expect(html).toContain('id="sector"');
    expect(html).toContain('class="pt-btn ps-btn"');
  });

  it("confirmar con un toque deja el sector confirmado (sin «sugerido») y se puede volver al sugerido", async () => {
    user = frank;
    const { sectorAction } = await import("./sector-actions");
    expect(await act(sectorAction, { companyId: A, sector: "construccion" })).toContain("aviso=Sector guardado: Construcción.");
    let { t } = await ficha(A);
    expect(t).toContain("Sector: Construcción");
    expect(t).not.toContain("Sector: Construcción sugerido");
    expect(t).toContain("Volver al sugerido");
    expect(await act(sectorAction, { companyId: A, sector: "sin_clasificar" })).toContain("aviso=Sector sin confirmar");
    ({ t } = await ficha(A));
    expect(t).toContain("Sector: Minería sugerido");
    expect(await act(sectorAction, { companyId: A, sector: "pesca" })).toContain("error=Elige un sector de la lista.");
  });

  it("sin evidencia: Sin clasificar, sin «sugerido», y la lista para elegir", async () => {
    user = frank;
    const { t } = await ficha(D);
    expect(t).toContain("Sector: Sin clasificar");
    expect(t).not.toContain("Sin clasificar sugerido");
    expect(t).toContain("Elegir el sector");
    expect(t).not.toContain("Confirmar: Sin clasificar");
  });

  it("un vendedor ve el sector de una empresa de otro pero no lo cambia; el supervisor sí", async () => {
    user = frank;
    const { sectorAction } = await import("./sector-actions");
    expect(await act(sectorAction, { companyId: B, sector: "mineria" })).toContain("error=Solo el dueño de la empresa (o el supervisor) puede cambiar su sector.");
    user = sup;
    expect(await act(sectorAction, { companyId: B, sector: "mineria" })).toContain("aviso=Sector guardado: Minería.");
    expect((await store.getCompany(B))?.sectorConfirmado).toBe("mineria");
  });

  it("los botones del sector miden al menos 44 px de alto", () => {
    const css = fs.readFileSync(path.join(process.cwd(), "src/app/portal/empresas/[id]/sector.css"), "utf8");
    expect(css).toMatch(/\.ps-sector \.ps-btn \{[^}]*min-height: 44px/);
    expect(css).toMatch(/\.ps-summary \{[^}]*min-height: 44px/);
  });
});
