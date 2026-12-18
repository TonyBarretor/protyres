/**
 * Corrida U (4) — filtro por sector del cliente en las pantallas reales (server components, store JSON en memoria): Match
 * Venta (selector "Sector" en la barra de filtros, ?rubro=) y Prospectos (selector "Sector" con ?rubro=; el de siempre,
 * carga / pasajeros / mixto, ahora se llama "Carga o pasajeros"), y el sector en la fila de Prospectos.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import type { PortalUser } from "@/lib/portal/store/types";
import { BANK, cfg, load, NOW, world } from "@/lib/portal/match/__fixtures__/world";

const store = JsonPortalStore.memory();
let user: PortalUser;

vi.mock("@/lib/portal/auth/session", () => ({ requireUser: async () => user, canSeeAll: (u: PortalUser) => u.rol === "supervisor" || u.rol === "admin" }));
vi.mock("@/lib/portal/store", () => ({ getPortalStore: async () => store }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
}));
vi.mock("./actions", () => {
  const noop = async () => undefined;
  return { togglePriority: noop, saveAplicacion: noop, assignMatch: noop, scheduleMatch: noop, saveDireccion: noop, confirmPlan: noop };
});
vi.mock("../actions", () => {
  const noop = async () => undefined;
  return { assignCompany: noop, moveOpportunityStage: noop, saveDireccion: noop };
});

const BUSES = "BUSES DEL SUR DEMO SAC";
const MIXTA = "CARGA MIXTA DEMO SAC";

beforeAll(async () => {
  const w = await world(store);
  await load(w);
  user = (await store.getUser(w.frank.id))!;
  const { recalcMatch } = await import("@/lib/portal/match/recalc");
  const { source, STOCK } = await import("@/lib/portal/match/__fixtures__/world");
  await recalcMatch({ store, prices: source(STOCK), cfg: cfg(), leasingRucs: [BANK], now: NOW }, "sondeo");
  await store.setSectoresSugeridos([{ companyId: w.ids["20000000001"], sector: "pasajeros", motivo: "79 % de su flota en el padrón MTC es omnibus" }]);
  await store.setSectorConfirmado(w.ids["20000000003"], "construccion", user.id);
});

async function matchPage(sp: Record<string, string>): Promise<string> {
  const { default: MatchPage } = await import("./page");
  const el = (await MatchPage({ searchParams: Promise.resolve(sp) })) as { type: (p: unknown) => Promise<React.ReactElement>; props: unknown };
  return renderToStaticMarkup(await el.type(el.props));
}

describe("Match Venta: filtro por sector", () => {
  it("el selector Sector está en la barra de filtros y ?rubro= deja solo ese sector", async () => {
    const todas = await matchPage({ vista: "empresas" });
    expect(todas).toContain('name="rubro"');
    expect(todas).toContain("Sector: todos");
    expect(todas).toContain(BUSES);
    expect(todas).toContain(MIXTA);
    const pas = await matchPage({ vista: "empresas", rubro: "pasajeros" });
    expect(pas).toContain(BUSES);
    expect(pas).not.toContain(MIXTA);
    expect(pas).toMatch(/<option value="pasajeros" selected="">/);
    const cons = await matchPage({ vista: "empresas", rubro: "construccion" });
    expect(cons).toContain(MIXTA);
    expect(cons).not.toContain(BUSES);
    expect(cons).toContain("Quitar filtros");
  });
});

describe("Prospectos: filtro por sector", () => {
  it("selector Sector (?rubro=) aparte de «Carga o pasajeros» (?sector=); la fila dice el sector y si es sugerido", async () => {
    const { default: ProspectosPage } = await import("../page");
    const html = renderToStaticMarkup(await ProspectosPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('name="rubro"');
    expect(html).toMatch(/Carga o pasajeros\s*<select name="sector"/);
    expect(html).toContain("Pasajeros<span class=\"pt-muted\"> (sugerido)</span>");
    expect(html).toMatch(/pt-pros-rubro">Construcción</);
    const pas = renderToStaticMarkup(await ProspectosPage({ searchParams: Promise.resolve({ rubro: "pasajeros" }) }));
    expect(pas).toContain(BUSES);
    expect(pas).not.toContain(MIXTA);
    expect(pas).toMatch(/<option value="pasajeros" selected="">/);
  });
});
