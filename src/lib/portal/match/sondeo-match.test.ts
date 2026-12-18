/**
 * Corrida P — Match Venta, Prospectos, "mejores" y Hoy con el centro de compra, el sondeo y el tipo de cliente:
 * lo confirmado reemplaza lo estimado (y las empresas sin sondeo quedan idénticas), recálculo de una sola empresa,
 * filtros por avance y tipo, tipo por defecto, Cómo llegar con coordenadas, planificar por el distrito del centro,
 * "Te falta para avanzar", guion de oficina e informes de solo lectura.
 */
import { SunatSchema } from "../sunat/config";
import { describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store/json-portal-store";
import type { MatchCompanyInput, MatchResult, PortalStore } from "../store/types";
import { guardarRespuestas } from "../sondeo/service";
import { bestFleets } from "../scoring/best";
import { defaultScoringConfig } from "../scoring/config";
import { direccionUi } from "../ui/direccion";
import { faltaTexto, guionOficina, teFaltaParaAvanzar } from "../ui/avanzar";
import { loadProspectos } from "../ui/prospectos";
import { parseProspectFilters } from "../ui/filters";
import { BANK, cfg, load, NOW, source, STOCK, world as baseWorld } from "./__fixtures__/world";
import { companyMatchBlock, matchesByCompany, matchesForProduct, matchFiltersQuery, parseMatchFilters } from "./read";
import { recalcMatch, recalcMatchEmpresa, recalcMatchTrasSondeo } from "./recalc";
import { computeMatches } from "./compute";
import { directionsLink } from "./company";
import { compararSondeoInferencia, contarTipos, formatComparacion } from "./informes";
import { planCompanyConCentro, planCompanyFrom } from "./schedule";
import { flotaConSondeo } from "./sondeo";
import { tipoFiltro } from "./tipo";

const world = () => baseWorld(JsonPortalStore.memory());
const strip = (rows: MatchResult[]) => rows.map(({ id: _id, ...r }) => r).sort((a, b) => a.productCode.localeCompare(b.productCode) || (a.companyId ?? 0) - (b.companyId ?? 0) || a.ruc.localeCompare(b.ruc));
const SUNAT = SunatSchema.parse({ estadosAlerta: [], condicionesAlerta: [], condicionesAviso: [] });

async function confirmar(store: PortalStore, userId: number, companyId: number, medidas: { medida: string; unidades: number | null }[], volumen?: number) {
  const user = (await store.getUser(userId))!;
  const r = await guardarRespuestas(store, user, companyId, [{ clave: "medidas", valor: { tipo: "medida", medidas } }, ...(volumen !== undefined ? [{ clave: "volumen", valor: { tipo: "numero" as const, numero: volumen, periodo: "anio" as const } }] : [])], "portal", { at: NOW });
  if (!r.ok) throw new Error(r.error);
  return r;
}

describe("lo confirmado reemplaza lo estimado", () => {
  it("la medida confirmada cambia el match y la etiqueta (CONFIRMADO); se guardan lo inferido y lo confirmado", async () => {
    const w = await world();
    await load(w);
    const mixta = w.ids["20000000003"];
    // antes: 15 unidades con 295/80R22.5 y 15 con 12R22.5 (inferidas)
    const antes = await w.store.listMatchResults({ companyIds: [mixta] });
    expect(antes.map((r) => r.productCode).sort()).toEqual(["T0428", "T0433", "T0949"]);
    expect(antes.find((r) => r.productCode === "T0949")!.detalle.fuente).toBeUndefined();

    const g = await confirmar(w.store, w.frank.id, mixta, [{ medida: "12r22.5", unidades: 30 }], 240);
    expect(g.cambioMatch).toBe(true);
    await recalcMatch({ store: w.store, prices: source(STOCK), cfg: cfg(), leasingRucs: [BANK], now: NOW }, "sondeo");
    const despues = await w.store.listMatchResults({ companyIds: [mixta] });
    // ya no usa 295/80R22.5 (dijo que solo 12R22.5): el match de T0433 desaparece; T0949 sube a encaje completo
    expect(despues.map((r) => r.productCode)).not.toContain("T0433");
    const t0949 = despues.find((r) => r.productCode === "T0949")!;
    expect(t0949.detalle.fuente).toBe("confirmado");
    expect(t0949.detalle.encaje).toBe(1);
    expect(t0949.unidadesMedida).toBe(30);
    expect(t0949.llantasMedida).toBe(240);
    expect(t0949.pct!).toBeGreaterThan(antes.find((r) => r.productCode === "T0949")!.pct!);
    expect(t0949.detalle.desglose).toBe("confirmó que usa 12R22.5 (100% de su flota) · 240 llantas al año (lo dijo) · cliente de otras medidas · minería, construcción o carga pesada");
    expect(t0949.detalle.inferido).toEqual({ medidas: [{ medida: "12R22.5", unidades: 15 }, { medida: "295/80R22.5", unidades: 15 }], llantasAnio: 300 });
    expect(t0949.detalle.confirmado).toMatchObject({ medidas: [{ medida: "12R22.5", unidades: 30, unidadesUsadas: 30 }], llantasAnio: 240, reparto: null });

    // la tarjeta de Match Venta y el bloque de la ficha dicen CONFIRMADO
    const view = await matchesForProduct(w.store, w.frank, "T0949", {}, { cfg: cfg(), now: NOW, sunat: SUNAT });
    const card = view.empresas.find((c) => c.companyId === mixta)!;
    expect(card.confirmado).toBe(true);
    expect(view.empresas.find((c) => c.companyId === w.ids["20000000002"])!.confirmado).toBe(false);
    const block = await companyMatchBlock(w.store, w.frank, mixta, { cfg: cfg(), now: NOW, sunat: SUNAT });
    expect(block.every((b) => b.confirmado)).toBe(true);
  });

  it("las empresas sin sondeo quedan idénticas", async () => {
    const w = await world();
    await load(w);
    const mixta = w.ids["20000000003"];
    const others = async () => strip((await w.store.listMatchResults()).filter((r) => r.companyId !== mixta));
    const antes = await others();
    await confirmar(w.store, w.frank.id, mixta, [{ medida: "12R22.5", unidades: null }, { medida: "315/80R22.5", unidades: null }], 500);
    await recalcMatch({ store: w.store, prices: source(STOCK), cfg: cfg(), leasingRucs: [BANK], now: NOW }, "sondeo");
    expect(await others()).toEqual(antes);
    // y el cruce puro con un mapa de sondeo vacío da exactamente lo mismo que sin él
    const companies = await w.store.matchInputs();
    const base = { companies, products: [], sales: [], cfg: cfg(), leasingRucs: [BANK], now: NOW };
    expect(computeMatches({ ...base, sondeo: new Map() })).toEqual(computeMatches(base));
  });

  it("sin cantidad: reparte las unidades del padrón entre las medidas confirmadas y lo explica", () => {
    const c: MatchCompanyInput = { companyId: 1, ruc: "20000000111", razonSocial: "X", sector: null, departamento: null, provincia: null, distrito: null, unidades: 30, ownerUserId: null, esCliente: false, credito: null, clases: {}, medidas: { "295/80R22.5": { unidades: 30, llantas: 300, sinLlantas: {} } } };
    const f = flotaConSondeo(c, { medidas: [{ medida: "12R22.5", unidades: 10 }, { medida: "315/80R22.5", unidades: null }, { medida: "11R22.5", unidades: null }], llantasAnio: null }, cfg())!;
    expect(f.confirmado).toBe(true);
    expect(f.unidades).toEqual({ "12R22.5": 10, "315/80R22.5": 10, "11R22.5": 10 });
    expect(f.parte("315/80R22.5")).toBeCloseTo(1 / 3, 5);
    // sin volumen declarado: unidades × llantas por vehículo de su flota (10)
    expect(f.llantas("12R22.5")).toBe(100);
    expect(f.detalle!.confirmado!.reparto).toBe("las 2 medidas sin cantidad se reparten por igual las 20 unidades del padrón que no cubren las dichas (~10 c/u)");
    // sin flota en el padrón ni cantidades: partes iguales
    const g = flotaConSondeo({ ...c, unidades: 0, medidas: {} }, { medidas: [{ medida: "12R22.5", unidades: null }, { medida: "11R22.5", unidades: null }], llantasAnio: 120 }, cfg())!;
    expect(g.parte("12R22.5")).toBe(0.5);
    expect(g.llantas("11R22.5")).toBe(60);
    expect(g.detalle!.confirmado!.reparto).toContain("partes iguales entre 2 medidas");
  });

  it("recálculo de una sola empresa: lo mismo que el completo para ella, sin tocar las demás", async () => {
    const w = await world();
    await load(w);
    const mixta = w.ids["20000000003"];
    const othersBefore = strip((await w.store.listMatchResults()).filter((r) => r.companyId !== mixta));
    await confirmar(w.store, w.frank.id, mixta, [{ medida: "12R22.5", unidades: 20 }, { medida: "295/80R22.5", unidades: null }], 300);
    const r = await recalcMatchEmpresa({ store: w.store, companyId: mixta, cfg: cfg(), leasingRucs: [BANK], now: NOW });
    expect(r?.filas).toBeGreaterThan(0);
    const solo = strip(await w.store.listMatchResults({ companyIds: [mixta] }));
    expect(strip((await w.store.listMatchResults()).filter((x) => x.companyId !== mixta))).toEqual(othersBefore);
    await recalcMatch({ store: w.store, prices: source(STOCK), cfg: cfg(), leasingRucs: [BANK], now: NOW }, "completo");
    expect(strip(await w.store.listMatchResults({ companyIds: [mixta] }))).toEqual(solo);
    // tras el sondeo, quien guarda llama a recalcMatchTrasSondeo (no hace nada si no cambió nada del match)
    expect(await recalcMatchTrasSondeo(w.store, mixta, { cambioMatch: false })).toBeNull();
    expect((await recalcMatchTrasSondeo(w.store, mixta, { cambioMatch: true }))?.companyId).toBe(mixta);
    // sin ningún cálculo previo no hay con qué cruzar
    expect(await recalcMatchEmpresa({ store: JsonPortalStore.memory(), companyId: 1 })).toBeNull();
  });
});

describe("tipo de cliente y avance en Match Venta", () => {
  it("por defecto solo Flota y Sin clasificar; el filtro de tipo muestra los demás; etiqueta con «sugerido»", async () => {
    const w = await world();
    const rev = await w.store.upsertCompanies([{ ruc: "20000000099", razonSocial: "LLANTAS DEL NORTE DEMO SAC", sector: "carga", departamento: "LIMA", unidades: 12 }]);
    const { vehicles } = await import("./__fixtures__/world");
    await w.store.upsertFleet(vehicles(rev.ids["20000000099"], 12, "295/80R22.5", "CAMION", 10, "R"));
    await load(w);
    const def = await matchesForProduct(w.store, w.frank, "T0433", {}, { cfg: cfg(), sunat: SUNAT });
    expect(def.empresas.map((c) => c.razonSocial)).not.toContain("LLANTAS DEL NORTE DEMO SAC");
    expect(def.ocultasPorTipo).toBe(1);
    expect(def.empresas[0].tipoInfo).toMatchObject({ tipo: "flota", sugerido: true });
    const revs = await matchesForProduct(w.store, w.frank, "T0433", { tipo: "revendedor" }, { cfg: cfg(), sunat: SUNAT });
    expect(revs.empresas.map((c) => c.razonSocial)).toEqual(["LLANTAS DEL NORTE DEMO SAC"]);
    expect(revs.empresas[0].tipoInfo).toMatchObject({ tipo: "revendedor", sugerido: true, label: "Revendedor" });
    // confirmado como flota: vuelve a la lista por defecto, sin «sugerido»
    await w.store.setTipoCliente(rev.ids["20000000099"], "flota", w.sup.id);
    const again = await matchesForProduct(w.store, w.frank, "T0433", {}, { cfg: cfg(), sunat: SUNAT });
    expect(again.empresas.find((c) => c.razonSocial === "LLANTAS DEL NORTE DEMO SAC")!.tipoInfo).toMatchObject({ tipo: "flota", sugerido: false });
    // en la dirección
    expect(parseMatchFilters(new URLSearchParams("tc=revendedor&av=centro_ubicado"))).toEqual({ tipo: "revendedor", avance: "centro_ubicado" });
    expect(matchFiltersQuery({ tipo: "todos", avance: "sin_ubicar" })).toBe("tc=todos&av=sin_ubicar");
    expect(parseMatchFilters(new URLSearchParams("tc=x&av=y"))).toEqual({});
  });

  it("filtro por avance del paso 1 (en la lista por producto y por empresa) y etiqueta en cada tarjeta", async () => {
    const w = await world();
    await load(w);
    const buses = w.ids["20000000001"];
    const mixta = w.ids["20000000003"];
    await w.store.addPlace({ companyId: buses, tipo: "patio", direccion: "Av. Separadora Industrial 100", distrito: "Ate", origen: "escrito", esCentro: true });
    await w.store.addPlace({ companyId: mixta, tipo: "oficina", direccion: "Av. Argentina 200", origen: "fiscal" }).then((p) => w.store.markPlaceVisited(p.id, NOW));
    const centro = await matchesForProduct(w.store, w.frank, "T0433", { avance: "centro_ubicado" }, { cfg: cfg(), sunat: SUNAT });
    expect(centro.empresas.map((c) => c.companyId)).toEqual([buses]);
    // corrida U: el comportamiento pedido cambia la etiqueta: el centro de compra va con su nombre delante y en color neutro
    expect(centro.empresas[0].avance).toMatchObject({ avance: "centro_ubicado", label: "Centro de compra: ubicado" });
    const ofi = await matchesByCompany(w.store, w.frank, { avance: "oficina_visitada" }, { cfg: cfg(), sunat: SUNAT });
    expect(ofi.map((g) => g.companyId)).toEqual([mixta]);
    const sin = await matchesForProduct(w.store, w.frank, "T0433", { avance: "sin_ubicar" }, { cfg: cfg(), sunat: SUNAT });
    expect(sin.empresas.map((c) => c.companyId)).not.toContain(buses);
    expect(sin.empresas.every((c) => c.avance?.avance === "sin_ubicar")).toBe(true);
  });

  it("«mejores» por defecto sin revendedores; con tipo pedido, solo ese", async () => {
    const s = JsonPortalStore.memory();
    const u = await s.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
    const up = await s.upsertCompanies([
      { ruc: "20000000201", razonSocial: "FLOTA BUENA DEMO SAC", unidades: 40 },
      { ruc: "20000000202", razonSocial: "MUNDO RADIAL DEMO SAC", unidades: 30 },
      { ruc: "20000000203", razonSocial: "SIN FLOTA DEMO SAC", unidades: 0 },
    ]);
    await s.saveScores(Object.values(up.ids).map((companyId, i) => ({ companyId, score: 90 - i, nivel: "A", detalle: null })) as never, NOW);
    const def = await bestFleets(s, u, defaultScoringConfig(), { now: NOW });
    expect(def.rows.map((r) => r.razonSocial)).toEqual(["FLOTA BUENA DEMO SAC", "SIN FLOTA DEMO SAC"]);
    expect((await bestFleets(s, u, defaultScoringConfig(), { now: NOW, tipo: "revendedor" })).rows.map((r) => r.razonSocial)).toEqual(["MUNDO RADIAL DEMO SAC"]);
    expect((await bestFleets(s, u, defaultScoringConfig(), { now: NOW, tipo: "todos" })).total).toBe(3);
  });
});

describe("Prospectos: filtros por avance y tipo, etiquetas y CONFIRMADO", () => {
  it("una consulta por página: avance, tipo y medidas confirmadas de las empresas de la página", async () => {
    const w = await world();
    await load(w);
    const buses = w.ids["20000000001"];
    const mixta = w.ids["20000000003"];
    await w.store.addPlace({ companyId: buses, tipo: "patio", direccion: "Km 5", origen: "escrito", esCentro: true });
    await w.store.addContact({ companyId: buses, nombre: "Pedro Dueño", papeles: ["decide"] });
    await confirmar(w.store, w.frank.id, mixta, [{ medida: "12R22.5", unidades: 30 }]);
    const all = await loadProspectos(w.store, parseProspectFilters({}));
    expect(all.avance.get(buses)).toMatchObject({ avance: "decisor_identificado" });
    expect(all.avance.get(mixta)).toMatchObject({ avance: "sin_ubicar" });
    expect(all.confirmado.get(mixta)?.medidas).toEqual([{ medida: "12R22.5", unidades: 30 }]);
    expect(all.confirmado.has(buses)).toBe(false);
    // el RUC del banco de prueba está en los RUC de leasing configurados: Leasing (sugerido); las demás, Flota (sugerido)
    expect(all.tipos.get(w.ids[BANK])).toMatchObject({ tipo: "leasing", sugerido: true });
    expect(all.tipos.get(buses)).toMatchObject({ tipo: "flota", sugerido: true });
    const dec = await loadProspectos(w.store, parseProspectFilters({ av: "decisor_identificado" }));
    expect(dec.result.rows.map((r) => r.id)).toEqual([buses]);
    expect(dec.result.total).toBe(1);
    // tipo de cliente (confirmado o sugerido)
    await w.store.setTipoCliente(w.ids["20000000005"], "ocasional", w.sup.id);
    const oc = await loadProspectos(w.store, parseProspectFilters({ tc: "ocasional" }));
    expect(oc.result.rows.map((r) => r.razonSocial)).toEqual(["MUNICIPALIDAD DISTRITAL DEMO"]);
    expect(oc.tipos.get(w.ids["20000000005"])).toMatchObject({ tipo: "ocasional", sugerido: false });
    // el filtro del store usa las mismas reglas del sugerido: el banco es Leasing solo si su RUC está configurado
    const leasing = await w.store.searchCompanies({ tipoCliente: { tipos: ["leasing"], reglas: { leasingRucs: [BANK], revendedorPalabras: ["llanta"], ocasionalMaxLineas: 2 } } });
    expect(leasing.rows.map((r) => r.ruc)).toEqual([BANK]);
    expect((await w.store.searchCompanies({ tipoCliente: tipoFiltro("leasing", { leasingRucs: [] }) })).total).toBe(0);
  });
});

describe("Cómo llegar con coordenadas y planificar por el centro", () => {
  it("con coordenadas del centro principal, el enlace va al punto exacto", () => {
    const c = { razonSocial: "X SAC", ruc: "20000000001", direccion: "Av. Uno 123", distrito: "ATE", departamento: "LIMA" };
    expect(directionsLink(c).fuente).toBe("operacion");
    const exacto = directionsLink({ ...c, centroLat: -12.27, centroLng: -76.87 });
    expect(exacto).toEqual({ url: "https://www.google.com/maps/search/?api=1&query=-12.270000%2C-76.870000", aproximada: false, fuente: "centro" });
    expect(directionsLink({ ...c, centroLat: 0, centroLng: 0 }).fuente).toBe("operacion");
    expect(directionsLink({ ...c, centroLat: 95, centroLng: 10 }).fuente).toBe("operacion");
    const ui = direccionUi({ ...c, centroLat: -12.27, centroLng: -76.87 }, null, SUNAT);
    expect(ui.mapa).toEqual({ url: exacto.url, aproximada: false, exacto: true });
    expect(direccionUi(c, null, SUNAT).mapa).toEqual({ url: directionsLink(c).url, aproximada: false });
  });

  it("las tarjetas de Match Venta traen las coordenadas del centro", async () => {
    const w = await world();
    await load(w);
    const buses = w.ids["20000000001"];
    const p = await w.store.addPlace({ companyId: buses, tipo: "patio", direccion: "Km 38", distrito: "Lurín", lat: -12.27, lng: -76.87, origen: "ubicacion", esCentro: true });
    expect(p.centroPrincipal).toBe(true);
    const view = await matchesForProduct(w.store, w.frank, "T0433", {}, { cfg: cfg(), sunat: SUNAT });
    const card = view.empresas.find((c) => c.companyId === buses)!;
    expect([card.centroLat, card.centroLng]).toEqual([-12.27, -76.87]);
    expect(directionsLink(card).fuente).toBe("centro");
  });

  it("la planificación agrupa por el distrito del centro de compra principal", () => {
    const c = { id: 1, razonSocial: "X", departamento: "LIMA", provincia: "LIMA", distrito: "SAN ISIDRO" };
    expect(planCompanyFrom(c, null).distrito).toBe("SAN ISIDRO");
    expect(planCompanyConCentro(c, null, "T0433", { distrito: "Lurín" })).toMatchObject({ departamento: "LIMA", provincia: "LIMA", distrito: "LURIN", productCode: "T0433" });
    expect(planCompanyConCentro(c, null, undefined, null).distrito).toBe("SAN ISIDRO");
    expect(planCompanyConCentro(c, null, undefined, { distrito: null }).distrito).toBe("SAN ISIDRO");
    // un distrito que no está en la tabla: tal cual, con el departamento de la empresa
    expect(planCompanyConCentro(c, null, undefined, { distrito: "Zona Industrial Norte" })).toMatchObject({ departamento: "LIMA", distrito: "ZONA INDUSTRIAL NORTE" });
  });
});

describe("Hoy: te falta para avanzar y guion de oficina", () => {
  it("las empresas del vendedor ordenadas por lo que les falta, con su siguiente acción; sin revendedores ni completas", async () => {
    const s = JsonPortalStore.memory();
    const frank = await s.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
    const otro = await s.upsertUser({ nombre: "Otro Vendedor", whatsapp: "51900000009", rol: "vendedor" });
    const up = await s.upsertCompanies([
      { ruc: "20000000301", razonSocial: "COMPLETA DEMO SAC", unidades: 20 },
      { ruc: "20000000302", razonSocial: "SOLO CENTRO DEMO SAC", unidades: 20 },
      { ruc: "20000000303", razonSocial: "SIN NADA DEMO SAC", unidades: 20 },
      { ruc: "20000000304", razonSocial: "CENTRO Y DECISOR DEMO SAC", unidades: 20 },
      { ruc: "20000000305", razonSocial: "LLANTERIA DEMO EIRL", unidades: 5 },
      { ruc: "20000000306", razonSocial: "DE OTRO DEMO SAC", unidades: 20 },
    ]);
    const id = (r: string) => up.ids[r]!;
    for (const r of Object.keys(up.ids)) await s.setOwner(id(r), r === "20000000306" ? otro.id : frank.id);
    for (const r of ["20000000301", "20000000302", "20000000304"]) await s.addPlace({ companyId: id(r), tipo: "patio", direccion: "Km 1", origen: "escrito", esCentro: true });
    for (const r of ["20000000301", "20000000304"]) await s.addContact({ companyId: id(r), nombre: "Decisor Demo", papeles: ["decide"] });
    const g = await guardarRespuestas(s, frank, id("20000000301"), [
      { clave: "medidas", valor: { tipo: "medida", medidas: [{ medida: "295/80R22.5", unidades: null }] } },
      { clave: "proveedor", valor: { tipo: "texto", texto: "Proveedor X" } },
      { clave: "volumen", valor: { tipo: "numero", numero: 40, periodo: "mes" } },
    ], "portal");
    expect(g.ok).toBe(true);
    await guardarRespuestas(s, frank, id("20000000304"), [{ clave: "medidas", valor: { tipo: "medida", medidas: [{ medida: "12R22.5", unidades: 10 }] } }], "portal");
    const f = await teFaltaParaAvanzar(s, frank);
    expect(f.items.map((i) => i.razonSocial)).toEqual(["SIN NADA DEMO SAC", "SOLO CENTRO DEMO SAC", "CENTRO Y DECISOR DEMO SAC"]);
    expect(f.total).toBe(3);
    expect(f.revisadas).toBe(4); // la llantería (revendedor sugerido) no entra; la de otro vendedor tampoco
    const [sinNada, soloCentro, casi] = f.items;
    expect(sinNada.faltan).toEqual(["ubicar_centro", "identificar_decisor", "claves_sondeo"]);
    expect(sinNada.siguiente).toEqual({ texto: "Ubica el centro de compra: dónde están las unidades y las llantas", href: `/portal/empresas/${id("20000000303")}#lugares` });
    expect(faltaTexto(sinNada)).toBe("Falta: centro de compra, decisor y 3 claves del sondeo");
    expect(soloCentro.siguiente.href).toBe(`/portal/empresas/${id("20000000302")}#personas`);
    expect(casi.faltan).toEqual(["claves_sondeo"]);
    expect(casi.siguiente).toEqual({ texto: "Completa el sondeo: faltan 2 preguntas clave", href: `/portal/empresas/${id("20000000304")}#sondeo` });
    expect((await teFaltaParaAvanzar(s, frank, { limit: 1 })).items).toHaveLength(1);
  });

  it("empresa «Sin ubicar» con visita agendada: su cita lleva las preguntas para la oficina", async () => {
    const s = JsonPortalStore.memory();
    const frank = await s.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
    const up = await s.upsertCompanies([
      { ruc: "20000000401", razonSocial: "SIN UBICAR DEMO SAC", unidades: 20 },
      { ruc: "20000000402", razonSocial: "UBICADA DEMO SAC", unidades: 20 },
    ]);
    const a = up.ids["20000000401"]!;
    const b = up.ids["20000000402"]!;
    await s.addPlace({ companyId: b, tipo: "patio", direccion: "Km 1", origen: "escrito", esCentro: true });
    const citas = [
      await s.addAppointment({ companyId: a, userId: frank.id, startsAt: NOW }),
      await s.addAppointment({ companyId: b, userId: frank.id, startsAt: NOW }),
    ];
    const g = await guionOficina(s, citas);
    expect([...g.porEmpresa]).toEqual([a]);
    expect(g.preguntas.map((p) => p.clave)).toEqual(["donde_unidades", "quien_llantas", "quien_aprueba", "a_que_hora"]);
    // el supervisor edita una pregunta: la tarjeta muestra la nueva
    await s.updateSondeoPregunta(g.preguntas[0].id, { texto: "¿Dónde guardan los camiones?" });
    expect((await guionOficina(s, citas)).preguntas[0].texto).toBe("¿Dónde guardan los camiones?");
    // una cita cancelada no lleva guion
    expect((await guionOficina(s, [{ ...citas[0], estado: "cancelada" }])).porEmpresa.size).toBe(0);
  });
});

describe("informes de solo lectura", () => {
  it("sondeo frente a la inferencia: coincidencias y llantas estimadas frente a declaradas", () => {
    const base = { sector: null, departamento: null, provincia: null, distrito: null, ownerUserId: null, esCliente: false, credito: null, clases: {} } as const;
    const companies: MatchCompanyInput[] = [
      { ...base, companyId: 1, ruc: "20000000501", razonSocial: "ACIERTA", unidades: 10, medidas: { "295/80R22.5": { unidades: 10, llantas: 100, sinLlantas: {} } } },
      { ...base, companyId: 2, ruc: "20000000502", razonSocial: "PARCIAL", unidades: 10, medidas: { "12R22.5": { unidades: 6, llantas: 60, sinLlantas: {} }, "11R22.5": { unidades: 4, llantas: 40, sinLlantas: {} } } },
      { ...base, companyId: 3, ruc: "20000000503", razonSocial: "FALLA", unidades: 10, medidas: { "12R22.5": { unidades: 10, llantas: 100, sinLlantas: {} } } },
    ];
    const sondeo = new Map([
      [1, { medidas: [{ medida: "295/80R22.5", unidades: 10 }], llantasAnio: 80 }],
      [2, { medidas: [{ medida: "11R22.5", unidades: null }], llantasAnio: null }],
      [3, { medidas: [{ medida: "315/80R22.5", unidades: null }], llantasAnio: 200 }],
    ]);
    const r = compararSondeoInferencia(companies, sondeo, cfg());
    expect(r.filas.map((f) => [f.razonSocial, f.coincide, f.llantasEstimadas, f.llantasDeclaradas])).toEqual([
      ["ACIERTA", "si", 100, 80],
      ["PARCIAL", "parcial", 100, null],
      ["FALLA", "no", 100, 200],
    ]);
    expect(r.resumen).toEqual({ empresas: 3, conInferencia: 3, aciertaPrincipal: 1, algunaCoincide: 2, conVolumen: 2, errorMedianoPct: 38 });
    const text = formatComparacion(r);
    expect(text).toContain("La medida principal inferida estaba confirmada: 1 de 3 (33%)");
    expect(text).toContain("Muestra insuficiente");
    expect(formatComparacion(compararSondeoInferencia(companies, new Map(), cfg()))).toContain("Ninguna empresa tiene medidas confirmadas");
  });

  it("tipos de cliente: sugerido, confirmado y lo que se muestra, con ejemplos", () => {
    const companies = [
      { ruc: "20000000601", razonSocial: "VIZACON LLANTAS DEMO", unidades: 0, tipoCliente: null },
      { ruc: BANK, razonSocial: "BANCO DEMO", unidades: 0, tipoCliente: null },
      { ruc: "20000000603", razonSocial: "MATIZADOS DEMO", unidades: 0, tipoCliente: null },
      { ruc: "20000000604", razonSocial: "COLEGIO DEMO", unidades: 0, tipoCliente: null },
      { ruc: "20000000605", razonSocial: "FLOTA DEMO", unidades: 30, tipoCliente: "revendedor" as const },
      { ruc: "20000000606", razonSocial: "NADA DEMO", unidades: 0 },
    ];
    const ventas = new Map([
      ["20000000603", { lineas: 5, neumaticos: 0 }],
      ["20000000604", { lineas: 1, neumaticos: 4 }],
    ]);
    const t = contarTipos(companies, ventas, { leasingRucs: [BANK], cfg: { revendedorPalabras: ["llanta"], ocasionalMaxLineas: 2, porDefecto: ["flota", "sin_clasificar"] } });
    expect(t.sugerido).toEqual({ flota: 1, revendedor: 1, leasing: 1, taller: 1, ocasional: 1, sin_clasificar: 1 });
    expect(t.confirmado).toMatchObject({ revendedor: 1, sin_confirmar: 5 });
    expect(t.mostrado).toMatchObject({ flota: 0, revendedor: 2 });
    expect(t.ejemplos.revendedor).toEqual(["VIZACON LLANTAS DEMO (la razón social dice «llanta»)"]);
  });
});
