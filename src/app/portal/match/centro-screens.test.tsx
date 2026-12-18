/**
 * Corrida P — las pantallas reales (server components) con el store JSON en memoria: Match Venta dice CONFIRMADO y lleva
 * el avance y los filtros de tipo y avance; Prospectos, las etiquetas y las medidas confirmadas; Pipeline, el avance; Agenda
 * (antes Hoy, corrida M), "Para avanzar" / "Te falta para avanzar" y el guion de oficina en la cita de una empresa sin ubicar. Ningún dato de personas de empresas
 * de otro vendedor.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import { renderServer } from "../_test/render";
import type { PortalUser } from "@/lib/portal/store/types";
import { guardarRespuestas } from "@/lib/portal/sondeo/service";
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

let ids: Record<string, number>;

describe("pantallas con centro de compra, sondeo y tipo de cliente", () => {
  beforeAll(async () => {
    const w = await world(store);
    ids = w.ids;
    await load(w);
    user = (await store.getUser(w.frank.id))!;
    const mixta = ids["20000000003"];
    const buses = ids["20000000001"];
    const r = await guardarRespuestas(store, user, mixta, [{ clave: "medidas", valor: { tipo: "medida", medidas: [{ medida: "12R22.5", unidades: 30 }] } }], "portal", { at: NOW });
    if (!r.ok) throw new Error(r.error);
    const { recalcMatch } = await import("@/lib/portal/match/recalc");
    const { source, STOCK } = await import("@/lib/portal/match/__fixtures__/world");
    await recalcMatch({ store, prices: source(STOCK), cfg: cfg(), leasingRucs: [BANK], now: NOW }, "sondeo");
    await store.addPlace({ companyId: buses, tipo: "patio", direccion: "Km 38", distrito: "Lurín", lat: -12.27, lng: -76.87, origen: "ubicacion", esCentro: true });
    for (const id of [buses, mixta]) await store.setOwner(id, user.id);
    await store.openOrCreateOpportunity({ companyId: buses, ownerUserId: user.id, etapa: "prospecto", createdBy: user.id, at: NOW });
    await store.addAppointment({ companyId: mixta, userId: user.id, startsAt: new Date(Date.now() + 3600_000) });
    // persona de una empresa de otro vendedor: nunca sale en estas listas
    await store.addContact({ companyId: ids["20000000004"], nombre: "Persona Secreta De Juan", telefono: "987000111", papeles: ["decide"] });
  });

  it("Match Venta: CONFIRMADO, avance y filtros de tipo y avance", async () => {
    const { default: MatchPage } = await import("./page");
    // la página devuelve un componente asíncrono (la vista): se resuelve antes de renderizar
    const page = async (sp: Record<string, string>) => {
      const el = (await MatchPage({ searchParams: Promise.resolve(sp) })) as { type: (p: unknown) => Promise<React.ReactElement>; props: unknown };
      return renderToStaticMarkup(await el.type(el.props));
    };
    const html = await page({ p: "T0949" });
    expect(html).toContain("CARGA MIXTA DEMO SAC");
    expect(html).toContain('mv-badge mv-badge-conf">confirmado');
    expect(html).toContain("estimado · flota");
    // corrida U: el comportamiento pedido cambia la etiqueta: el centro de compra va con su nombre delante y en color neutro
    expect(html).toContain("Centro de compra: por ubicar");
    expect(html).not.toContain("Sin ubicar");
    expect(html).toContain('name="tc"');
    expect(html).toContain('name="av"');
    expect(html).not.toContain("Persona Secreta");
    const porEmpresa = await page({ vista: "empresas", av: "centro_ubicado" });
    expect(porEmpresa).toContain("BUSES DEL SUR DEMO SAC");
    expect(porEmpresa).not.toContain("CARGA MIXTA DEMO SAC");
    // Cómo llegar al punto exacto del centro de compra
    expect(porEmpresa).toContain("query=-12.270000%2C-76.870000");
  });

  it("Match Venta: el panel Cotizar avisa en una línea si falta el decisor o las preguntas clave (no bloquea)", async () => {
    const { default: MatchPage } = await import("./page");
    const el = (await MatchPage({ searchParams: Promise.resolve({ p: "T0949" }) })) as { type: (p: unknown) => Promise<React.ReactElement>; props: unknown };
    const html = renderToStaticMarkup(await el.type(el.props));
    // CARGA MIXTA confirmó medidas pero no tiene decisor ni proveedor ni volumen
    expect(html).toContain("Ojo: vas a cotizar sin saber quién decide y sin 2 preguntas clave del sondeo.");
    expect(html).toContain("Copiar texto");
  });

  it("Prospectos: etiquetas, filtro por avance y medidas confirmadas", async () => {
    const { default: ProspectosPage } = await import("../page");
    const html = renderToStaticMarkup(await ProspectosPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('name="av"');
    expect(html).toContain('name="tc"');
    expect(html).toContain("pv-tag pv-conf");
    // corrida U: el comportamiento pedido cambia la etiqueta: el centro de compra va con su nombre delante y en color neutro
    expect(html).toContain("Centro de compra: ubicado");
    expect(html).toContain("Leasing · sugerido");
    const centro = renderToStaticMarkup(await ProspectosPage({ searchParams: Promise.resolve({ av: "centro_ubicado" }) }));
    expect(centro).toContain("BUSES DEL SUR DEMO SAC");
    expect(centro).not.toContain("CARGA MIXTA DEMO SAC");
  });

  // corrida U: la etapa (principal, junto al nombre) y el centro de compra como etiqueta secundaria neutra
  it("Corrida U: cada empresa con su etapa (Sin asignar gris, Asignada · sin agendar ámbar, Agendada) en Prospectos, Match Venta y Pipeline", async () => {
    const { default: ProspectosPage } = await import("../page");
    const pros = renderToStaticMarkup(await ProspectosPage({ searchParams: Promise.resolve({}) }));
    expect(pros).toContain('<span class="pt-etapa pt-etapa-gris" data-etapa="sin_asignar"');
    expect(pros).toContain('<span class="pt-etapa pt-etapa-ambar" data-etapa="asignada_sin_agendar"');
    expect(pros).toContain('data-etapa="agendada"');
    expect(pros).toContain("Asignada · sin agendar");
    // el filtro se llama Centro de compra; ningún "Sin ubicar" ni rojo
    expect(pros).toContain("Centro de compra<select");
    expect(pros).toContain(">Por ubicar</option>");
    expect(pros).not.toContain("Sin ubicar");
    expect(pros).not.toContain("Avance del paso 1");
    const { default: MatchPage } = await import("./page");
    const el = (await MatchPage({ searchParams: Promise.resolve({ vista: "empresas" }) })) as { type: (p: unknown) => Promise<React.ReactElement>; props: unknown };
    const match = renderToStaticMarkup(await el.type(el.props));
    expect(match).toContain('data-etapa="asignada_sin_agendar"');
    expect(match).toContain('data-etapa="agendada"');
    // "Sin dueño" ya dice que no está asignada: no se repite "Sin asignar"
    expect(match).not.toContain('data-etapa="sin_asignar"');
    expect(match).toContain("Centro de compra: todos");
    const { default: PipelinePage } = await import("../pipeline/page");
    const pipe = renderToStaticMarkup(await PipelinePage({ searchParams: Promise.resolve({}) }));
    expect(pipe).toContain('data-etapa="asignada_sin_agendar"');
  });

  it("Pipeline: el avance de cada empresa", async () => {
    const { default: PipelinePage } = await import("../pipeline/page");
    const html = renderToStaticMarkup(await PipelinePage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("BUSES DEL SUR DEMO SAC");
    // corrida U: el comportamiento pedido cambia la etiqueta: el centro de compra va con su nombre delante y en color neutro
    expect(html).toContain("Centro de compra: ubicado");
  });

  // corrida M: Hoy pasó a ser la Agenda; "Te falta para avanzar" queda como tareas "Para avanzar" en la pestaña Hoy y
  // completo en Sugerencias; el guion de oficina va en la tarjeta de la visita
  it("Agenda: para avanzar y guion de oficina en la cita de una empresa sin ubicar", async () => {
    const { default: AgendaPage } = await import("../agenda/page");
    const html = await renderServer(await AgendaPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("Para avanzar");
    expect(html).toContain("Ubica el centro de compra");
    expect(html).toContain(`/portal/empresas/${ids["20000000003"]}#lugares`);
    expect(html).toContain(`/portal/empresas/${ids["20000000001"]}#personas`);
    expect(html).toContain("Pregunta en recepción");
    expect(html).not.toContain("Persona Secreta");
    const sug = await renderServer(await AgendaPage({ searchParams: Promise.resolve({ tab: "sugerencias" }) }));
    expect(sug).toContain("Te falta para avanzar");
    expect(sug).not.toContain("Persona Secreta");
  });
});
