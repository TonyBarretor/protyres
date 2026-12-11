/**
 * Corrida M (sección 12) — modelo del vehículo: agrupación y muestreo, aplicar al grupo, la lista de flota del cliente,
 * una reimportación del padrón que conserva el modelo, la tabla modelo -> medida y su efecto en la ficha, Match Venta y el
 * puntaje, y "Modelos sin medida" / acierto de la inferencia. Empresas, placas y modelos inventados.
 */
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadPortalConfig } from "../config";
import { recalcMatchEmpresa } from "../match/recalc";
import { BANK, cfg as matchCfg, load as loadMatch, NOW, world as matchWorld } from "../match/__fixtures__/world";
import { importMtc } from "../mtc/import";
import { loadTyreRules } from "../mtc/inference";
import { catalogSizesFromRows, scoreCompany } from "../scoring/score";
import { ensureSondeoPreguntas } from "../sondeo/estado";
import { JsonPortalStore } from "../store/json-portal-store";
import type { FleetVehicleInput, PortalStore } from "../store/types";
import { placaKey } from "./keys";
import { importarListaFlota, parseListaMatrix, readListaFile } from "./lista-flota";
import { marcaDeFlota } from "./marcas";
import { modelStats } from "./model-stats";
import { agruparFlota, fleetGroupsFromView, modelosPorFila, planMuestreo, planTexto } from "./muestreo";
import { guardarModeloMarca, guardarModeloMedida, guardarModeloPlaca, quitarMarca } from "./service";

const RUC = "20999000111";
const OTRA = "20999000222";

function veh(companyId: number, placa: string, marca: string, clase: string, anio: number, ejes: number, medida: string | null): FleetVehicleInput {
  return { companyId, placa, marca, clase, anio, ejes, llantas: ejes * 4 - 2, llantasFuente: null, pesoBruto: null, chasis: null, departamento: "LIMA", origen: "pasajeros", medidaProbable: medida, confianza: medida ? "media" : null };
}

async function mundo(store: PortalStore = JsonPortalStore.memory()) {
  const frank = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
  const otro = await store.upsertUser({ nombre: "Otro Vendedor", whatsapp: "51900000002", rol: "vendedor" });
  const sup = await store.upsertUser({ nombre: "Sara Supervisora", whatsapp: "51900000003", rol: "supervisor" });
  const r = await store.upsertCompanies([
    { ruc: RUC, razonSocial: "TRANSPORTES PRUEBA BUS S.A.C.", sector: "pasajeros", departamento: "LIMA", unidades: 10 },
    { ruc: OTRA, razonSocial: "OTRA EMPRESA DEMO S.A.C.", sector: "carga", departamento: "LIMA", unidades: 1 },
  ]);
  const id = r.ids[RUC];
  await store.upsertFleet([
    ...["PBA101", "PBA102", "PBA103", "PBA104", "PBA105", "PBA106"].map((p) => veh(id, p, "MERCEDES BENZ", "OMNIBUS", 2018, 2, "295/80R22.5")),
    ...["PBB201", "PBB202", "PBB203"].map((p) => veh(id, p, "VOLVO", "OMNIBUS", 2019, 3, "295/80R22.5")),
    veh(id, "PBC301", "HINO", "CAMION", 2015, 2, "215/75R17.5"),
    veh(r.ids[OTRA], "OTR001", "SCANIA", "REMOLCADOR", 2020, 3, "295/80R22.5"),
  ]);
  await store.setOwner(id, frank.id);
  const company = (await store.getCompany(id))!;
  return { store, frank, otro, sup, company, otraId: r.ids[OTRA] };
}

describe("claves y marcas", () => {
  it("placa sin guion; marca dicha contra la del padrón (alias y prefijo); la marca delante del modelo se quita", () => {
    expect(placaKey("abc-123")).toBe("ABC123");
    expect(marcaDeFlota("Mercedes", ["MERCEDES BENZ", "VOLVO"])).toBe("MERCEDES BENZ");
    expect(marcaDeFlota("mercedes-benz", ["MERCEDES BENZ"])).toBe("MERCEDES BENZ");
    expect(marcaDeFlota("VW", ["VOLKSWAGEN"])).toBe("VOLKSWAGEN");
    expect(marcaDeFlota("Scania", ["MERCEDES BENZ", "VOLVO"])).toBeNull();
    expect(quitarMarca("Volkswagen 17.230", "VOLKSWAGEN")).toBe("17.230");
    expect(quitarMarca("Mercedes-Benz O 500 U", "MERCEDES BENZ")).toBe("O 500 U");
    expect(quitarMarca("O500", "MERCEDES BENZ")).toBe("O500");
  });
});

describe("agrupación y muestreo", () => {
  it("agrupa por marca + clase + año + ejes, del grupo más grande al más chico, y dice cuántas consultas bastan", async () => {
    const { store, company } = await mundo();
    const grupos = agruparFlota(await store.fleetModelView(company.id));
    expect(grupos.map((g) => [g.marca, g.clase, g.anio, g.ejes, g.unidades])).toEqual([
      ["MERCEDES BENZ", "OMNIBUS", 2018, 2, 6],
      ["VOLVO", "OMNIBUS", 2019, 3, 3],
      ["HINO", "CAMION", 2015, 2, 1],
    ]);
    expect(grupos[0].placaSugerida).toBe("PBA101");
    const plan = planMuestreo(grupos);
    expect(plan.consultas.map((g) => g.marca)).toEqual(["MERCEDES BENZ", "VOLVO"]);
    expect(planTexto(plan, "PRUEBA BUS")).toBe("Con 2 consultas cubres el 90% de la flota de PRUEBA BUS.");
    expect(plan.coberturaActual).toBe(0);
  });

  it("lo ya conocido cuenta: con el grupo grande consultado, basta una consulta más", async () => {
    const { store, frank, company } = await mundo();
    await guardarModeloPlaca(store, frank, company, { placa: "PBA-101", modelo: "O500U", origen: "sunarp_usuario", aplicarGrupo: true, canal: "portal" });
    const plan = planMuestreo(agruparFlota(await store.fleetModelView(company.id)));
    expect(plan.coberturaActual).toBe(0.6);
    expect(plan.consultas.map((g) => g.marca)).toEqual(["VOLVO"]);
    expect(planTexto(plan, "PRUEBA BUS")).toBe("Con 1 consulta cubres el 90% de la flota de PRUEBA BUS.");
  });
});

describe("aplicar al grupo", () => {
  it("la placa consultada queda confirmada y su grupo como probable; otra placa confirmada no se pisa", async () => {
    const { store, frank, company } = await mundo();
    const r = await guardarModeloPlaca(store, frank, company, { placa: "pba-101", modelo: "Mercedes-Benz O 500 U", origen: "sunarp_usuario", aplicarGrupo: true, canal: "portal" });
    expect(r).toMatchObject({ ok: true, modelo: "O 500 U", aplicadas: 5, sinMedida: true });
    const models = await store.listVehicleModels(["PBA101", "PBA102", "PBB201"]);
    expect(models.map((m) => [m.placa, m.modelo, m.probable, m.origen])).toEqual([
      ["PBA101", "O 500 U", false, "sunarp_usuario"],
      ["PBA102", "O 500 U", true, "sunarp_usuario"],
    ]);
    // otra placa del grupo con otro modelo: la confirmada de antes queda
    await guardarModeloPlaca(store, frank, company, { placa: "PBA102", modelo: "O 500 RS", origen: "inspeccion", aplicarGrupo: true, canal: "portal" });
    const after = await store.fleetModelView(company.id);
    const of = (p: string) => after.find((v) => v.placa === p)!.modelo;
    expect(of("PBA101")).toMatchObject({ modelo: "O 500 U", probable: false });
    expect(of("PBA102")).toMatchObject({ modelo: "O 500 RS", probable: false, origen: "inspeccion" });
    expect(of("PBA106")).toMatchObject({ modelo: "O 500 RS", probable: true });
    // la columna Modelo de la ficha: "varios" en Mercedes; el indicador cuenta los 6
    const filas = modelosPorFila(after);
    expect(filas.get("MERCEDES BENZ|OMNIBUS")).toBe("varios");
    expect(filas.get("VOLVO|OMNIBUS")).toBeNull();
    expect(planMuestreo(agruparFlota(after)).conocidos).toBe(6);
    const acts = await store.listActivities({ companyId: company.id });
    expect(acts.some((a) => /registró el modelo MERCEDES BENZ O 500 U de la placa PBA-101 \(consulta SUNARP\) y como probable a 5 unidades más/.test(a.texto ?? ""))).toBe(true);
  });

  it("sin la casilla, solo esa placa; una placa de otra empresa o un vendedor ajeno no guardan nada", async () => {
    const { store, frank, otro, company } = await mundo();
    expect(await guardarModeloPlaca(store, frank, company, { placa: "PBB201", modelo: "B7R", origen: "sunarp_usuario", aplicarGrupo: false, canal: "portal" })).toMatchObject({ ok: true, aplicadas: 0 });
    expect((await store.listVehicleModels(["PBB202"])).length).toBe(0);
    expect(await guardarModeloPlaca(store, frank, company, { placa: "OTR001", modelo: "R450", origen: "sunarp_usuario", aplicarGrupo: true, canal: "portal" })).toMatchObject({ ok: false, error: expect.stringContaining("no está en la flota") });
    expect(await guardarModeloPlaca(store, otro, company, { placa: "PBB202", modelo: "B7R", origen: "sunarp_usuario", aplicarGrupo: true, canal: "portal" })).toMatchObject({ ok: false });
    expect((await store.listVehicleModels(["OTR001", "PBB202"])).length).toBe(0);
  });

  it("«los buses Mercedes son O500»: probable en todos los Mercedes de la empresa, sin pisar los confirmados", async () => {
    const { store, frank, company } = await mundo();
    await guardarModeloPlaca(store, frank, company, { placa: "PBA101", modelo: "O 500 U", origen: "sunarp_usuario", aplicarGrupo: false, canal: "portal" });
    const r = await guardarModeloMarca(store, frank, company, { marca: "Mercedes", clases: ["OMNIBUS"], modelo: "O500", origen: "dictado", canal: "voz" });
    expect(r).toMatchObject({ ok: true, marca: "MERCEDES BENZ", aplicadas: 5, confirmadas: 1 });
    expect((await store.listVehicleModels(["PBA101"]))[0].modelo).toBe("O 500 U");
    expect(await guardarModeloMarca(store, frank, company, { marca: "Scania", clases: null, modelo: "R450", origen: "dictado", canal: "voz" })).toMatchObject({ ok: false });
  });
});

describe("lista de flota del cliente", () => {
  it("el sondeo trae sembrada la pregunta «¿Nos puede compartir su relación de flota?»", async () => {
    const preguntas = await ensureSondeoPreguntas(JsonPortalStore.memory());
    expect(preguntas.find((p) => p.clave === "relacion_flota")).toMatchObject({ juego: "principal", texto: "¿Nos puede compartir su relación de flota?", tipo: "si_no", activa: true });
  });

  const MATRIZ = [
    ["Relación de unidades — Transportes Prueba Bus", "", "", "", "", ""],
    ["N°", "Placa de rodaje", "Marca del vehículo", "Modelo", "Año de fabricación", "Medida de llanta", "Posición"],
    ["1", "PBA-101", "Mercedes Benz", "O 500 U", "2018", "275/80 R22.5", "Direccional"],
    ["2", "pbb201", "Volvo", "B7R", "2019", "", ""],
    ["3", "NUE-777", "Hino", "FC9J", "2021", "215/75R17,5", ""],
    ["4", "OTR001", "Scania", "R450", "2020", "", ""],
    ["5", "PBC301", "Hino", "", "2015", "medida rara", ""],
    ["6", "", "Volvo", "B7R", "", "", ""],
  ];

  it("columnas tolerantes: encuentra la fila de encabezados y lee placa, marca, modelo, año, medida y posición", () => {
    const { rows, error } = parseListaMatrix(MATRIZ, NOW);
    expect(error).toBeNull();
    expect(rows[0]).toMatchObject({ fila: 3, placa: "PBA101", marca: "Mercedes Benz", modelo: "O 500 U", anio: 2018, medida: "275/80R22.5", posicion: "Direccional" });
    expect(rows[2]).toMatchObject({ placa: "NUE777", medida: "215/75R17.5" });
    expect(rows[4]).toMatchObject({ placa: "PBC301", medida: null, aviso: "medida no reconocida (medida rara)" });
    expect(rows[5]).toMatchObject({ invalida: "sin placa" });
    expect(parseListaMatrix([["Nombre", "Teléfono"]]).error).toContain("placa");
  });

  it("vista previa sin guardar; al importar cruza por placa, agrega las que faltan, no toca las de otra empresa y no duplica al repetir", async () => {
    const { store, frank, company } = await mundo();
    const { rows } = parseListaMatrix(MATRIZ, NOW);
    const prev = await importarListaFlota(store, frank, company, rows, { dryRun: true });
    expect(prev).toMatchObject({ ok: true, result: { actualizadas: ["PBA-101", "PBB-201"], nuevas: ["NUE-777"], otraEmpresa: [{ placa: "OTR-001", razonSocial: "OTRA EMPRESA DEMO S.A.C." }], sinDatos: ["PBC-301"], conModelo: 3 } });
    expect((await store.listVehicleModels(["PBA101"])).length).toBe(0);
    expect(await store.listManualVehicles(company.id)).toEqual([]);

    const done = await importarListaFlota(store, frank, company, rows, { dryRun: false });
    expect(done.ok).toBe(true);
    const [m] = await store.listVehicleModels(["PBA-101"]);
    expect(m).toMatchObject({ modelo: "O 500 U", origen: "lista_cliente", probable: false, medida: "275/80R22.5", posicion: "Direccional" });
    expect((await store.listManualVehicles(company.id)).map((v) => [v.placa, v.marca, v.anio, v.medidaProbable])).toEqual([["NUE777", "Hino", 2021, "215/75R17.5"]]);
    expect((await store.listVehicleModels(["NUE777", "OTR001"])).map((x) => x.placa)).toEqual(["NUE777"]);
    // la medida declarada manda en la ficha (confianza alta)
    const merc = (await store.fleetByBrand(company.id)).find((g) => g.marca === "MERCEDES BENZ")!;
    expect(merc.medidaProbable).toBe("295/80R22.5"); // 5 de 6 siguen con la inferida
    expect((await store.scoringInputs({ companyIds: [company.id], marcas: [], since12m: "2025-01-01", lostSince: NOW }))[0].medidas).toEqual({ "295/80R22.5": 8, "275/80R22.5": 1, "215/75R17.5": 2 });

    await importarListaFlota(store, frank, company, rows, { dryRun: false });
    expect((await store.listManualVehicles(company.id)).length).toBe(1);
  });

  it("lee un .xlsx de verdad (exceljs) y un CSV con punto y coma", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Flota");
    ws.addRow(["PLACA", "MARCA", "MODELO", "AÑO"]);
    ws.addRow(["ABC-123", "VOLKSWAGEN", "17.230", 2016]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    expect((await readListaFile(buf, "flota.xlsx", NOW)).rows[0]).toMatchObject({ placa: "ABC123", modelo: "17.230", anio: 2016 });
    const csv = Buffer.from("Placa;Marca;Modelo\nABC-123;Volkswagen;17.230\n", "utf8");
    expect((await readListaFile(csv, "flota.csv", NOW)).rows[0]).toMatchObject({ placa: "ABC123", marca: "Volkswagen", modelo: "17.230" });
  });
});

describe("reimportar el padrón no borra el modelo", () => {
  const FIX = path.join(__dirname, "..", "mtc", "__fixtures__");
  const files = ["carga2224.csv", "carga25.csv", "pasajeros.csv"].map((f) => path.join(FIX, f));
  const rules = loadTyreRules(path.join(__dirname, "..", "..", "..", "..", "config", "tyre-inference.json"));
  const config = { minUnits: 3, currentCut: "20251231", tyreCuts: ["20241231", "20231231", "20221231"], dir: "unused", sectorMajority: 0.9 };

  it("importMtc otra vez (upsertFleet + poda) deja el modelo, su origen y la medida que da", async () => {
    const store = JsonPortalStore.memory();
    await importMtc({ files, config, rules, store });
    const andinos = (await store.getCompanyByRuc("20111111111"))!;
    const sup = await store.upsertUser({ nombre: "Sara Supervisora", whatsapp: "51900000003", rol: "supervisor" });
    const v = (await store.listFleet(andinos.id)).find((x) => x.placa === "AAA113")!;
    expect(v.medidaProbable).toBe("295/80R22.5");
    await guardarModeloMedida(store, sup, { marca: v.marca ?? "X", modelo: "PRUEBA 1", medidaOe: "315/80R22.5", alternativas: [], fuente: null });
    await guardarModeloPlaca(store, sup, andinos, { placa: "AAA113", modelo: "PRUEBA 1", origen: "sunarp_usuario", aplicarGrupo: false, canal: "portal" });
    const second = await importMtc({ files, config, rules, store });
    expect(second.written?.fleetUpdated).toBeGreaterThan(0);
    expect((await store.listVehicleModels(["AAA113"]))[0]).toMatchObject({ modelo: "PRUEBA 1", origen: "sunarp_usuario", probable: false });
    // el padrón volvió a escribir la inferida en fleet_vehicles, pero la que vale es la del modelo
    expect((await store.listFleet(andinos.id)).find((x) => x.placa === "AAA113")!.medidaProbable).toBe("295/80R22.5");
    expect((await store.fleetModelView(andinos.id)).find((x) => x.placa === "AAA113")!.medidaModelo).toBe("315/80R22.5");
  });
});

describe("tabla modelo -> medida", () => {
  it("solo supervisor y admin; medida y alternativas canónicas; una medida que no es medida se rechaza", async () => {
    const { store, frank, sup } = await mundo();
    expect(await guardarModeloMedida(store, frank, { marca: "Mercedes Benz", modelo: "O500U", medidaOe: "275/80R22.5", alternativas: [], fuente: null })).toMatchObject({ ok: false });
    expect(await guardarModeloMedida(store, sup, { marca: "Mercedes Benz", modelo: "O500U", medidaOe: "nada", alternativas: [], fuente: null })).toMatchObject({ ok: false, error: expect.stringContaining("no es una medida") });
    const r = await guardarModeloMedida(store, sup, { marca: "Mercedes-Benz", modelo: "O 500 U", medidaOe: "275/80 R22.5", alternativas: ["295/80R22.5", "275/80R22.5", "11R22.5"], fuente: "ficha técnica" });
    expect(r).toMatchObject({ ok: true, row: { marca: "MERCEDES-BENZ", marcaKey: "MERCEDESBENZ", modeloKey: "O500U", medidaOe: "275/80R22.5", alternativas: ["295/80R22.5", "11R22.5"] } });
    // misma marca y modelo escritos de otra forma: actualiza, no duplica
    await guardarModeloMedida(store, sup, { marca: "MERCEDES BENZ", modelo: "o-500u", medidaOe: "275/80R22.5", alternativas: [], fuente: null });
    expect((await store.listModeloMedidas()).length).toBe(1);
  });

  it("con modelo y medida en la tabla: medida de confianza alta en la ficha (probable del grupo: media) y en el puntaje", async () => {
    const { store, frank, sup, company } = await mundo();
    await guardarModeloPlaca(store, frank, company, { placa: "PBB201", modelo: "B7R", origen: "sunarp_usuario", aplicarGrupo: true, canal: "portal" });
    let volvo = (await store.fleetByBrand(company.id)).find((g) => g.marca === "VOLVO")!;
    expect(volvo).toMatchObject({ medidaProbable: "295/80R22.5", confianza: "media" });
    await guardarModeloMedida(store, sup, { marca: "Volvo", modelo: "B7R", medidaOe: "11R22.5", alternativas: [], fuente: null });
    const groups = await store.fleetByBrand(company.id);
    volvo = groups.find((g) => g.marca === "VOLVO")!;
    expect(volvo.medidaProbable).toBe("11R22.5");
    expect(volvo.confianza).toBe("media"); // 2 de las 3 son el modelo probable del grupo
    const inputs = (await store.scoringInputs({ companyIds: [company.id], marcas: [], since12m: "2025-01-01", lostSince: NOW }))[0];
    expect(inputs.medidas).toEqual({ "295/80R22.5": 6, "11R22.5": 3, "215/75R17.5": 1 });
    // el puntaje cambia: con un catálogo que solo tiene 11R22.5, ahora encaja
    const catalog = catalogSizesFromRows([{ size: "11R22.5", kind: "stock", stock: 50, isTyre: true }], 1);
    const before = scoreCompany({ ...inputs, medidas: { "295/80R22.5": 9, "215/75R17.5": 1 } }, loadPortalConfig().scoring, catalog, NOW).score;
    expect(scoreCompany(inputs, loadPortalConfig().scoring, catalog, NOW).score).toBeGreaterThan(before);
    const view = (await store.fleetModelView(company.id)).find((v) => v.placa === "PBB201")!;
    expect(view.medidaModelo).toBe("11R22.5");
    // la ficha arma los grupos desde la vista con modelos: lo mismo que fleetByBrand
    expect(fleetGroupsFromView(await store.fleetModelView(company.id))).toEqual(groups);
  });

  it("en Match Venta: la empresa pasa de la medida inferida a la del modelo al recalcularla", async () => {
    const w = await matchWorld(JsonPortalStore.memory());
    await loadMatch(w);
    const minera = (await w.store.getCompanyByRuc("20000000002"))!;
    const codes = async () => [...new Set((await w.store.listMatchResults({ companyIds: [minera.id] })).map((r) => r.productCode))].sort();
    const before = await w.store.listMatchResults({ companyIds: [minera.id] });
    expect(before.find((x) => x.productCode === "T0949")).toMatchObject({ medida: "12R22.5", unidadesMedida: 20 }); // 12R22.5 inferida
    await guardarModeloMedida(w.store, { ...w.sup, activo: true }, { marca: "Volvo", modelo: "FH 440", medidaOe: "315/80R22.5", alternativas: [], fuente: null });
    const placa = (await w.store.listFleet(minera.id))[0].placa;
    const r = await guardarModeloPlaca(w.store, { ...w.sup, activo: true }, minera, { placa, modelo: "FH 440", origen: "sunarp_usuario", aplicarGrupo: true, canal: "portal" });
    expect(r).toMatchObject({ ok: true, aplicadas: 19, medidaOe: "315/80R22.5" });
    expect((await w.store.matchInputs([minera.id]))[0].medidas).toEqual({ "315/80R22.5": { unidades: 20, llantas: 200, sinLlantas: {} } });
    await recalcMatchEmpresa({ store: w.store, companyId: minera.id, cfg: matchCfg(), leasingRucs: [BANK], now: NOW });
    expect(await codes()).toEqual(["T0428"]); // 315/80R22.5
    expect((await w.store.listMatchResults({ companyIds: [minera.id] }))[0]).toMatchObject({ medida: "315/80R22.5", unidadesMedida: 20 });
  });

  it("«Modelos sin medida» y el acierto de la inferencia", async () => {
    const { store, frank, sup, company } = await mundo();
    await guardarModeloPlaca(store, frank, company, { placa: "PBA101", modelo: "O500U", origen: "sunarp_usuario", aplicarGrupo: true, canal: "portal" });
    await guardarModeloPlaca(store, frank, company, { placa: "PBB201", modelo: "B7R", origen: "sunarp_usuario", aplicarGrupo: true, canal: "portal" });
    await guardarModeloPlaca(store, frank, company, { placa: "PBC301", modelo: "FC9J", origen: "sunarp_usuario", aplicarGrupo: true, canal: "portal" });
    await guardarModeloMedida(store, sup, { marca: "Volvo", modelo: "B7R", medidaOe: "295/80R22.5", alternativas: [], fuente: null });
    await guardarModeloMedida(store, sup, { marca: "Hino", modelo: "FC9J", medidaOe: "225/70R19.5", alternativas: ["215/75R17.5"], fuente: null });
    const s = modelStats(await store.modelStatsData());
    expect(s).toMatchObject({ totalVehiculos: 11, vehiculosConModelo: 10, comparados: 4, aciertos: 3, alternativas: 1 });
    expect(s.sinMedida).toEqual([{ marca: "MERCEDES BENZ", marcaKey: "MERCEDESBENZ", modelo: "O500U", modeloKey: "O500U", vehiculos: 6, empresas: 1 }]);
    expect(s.diferencias).toEqual([{ inferida: "215/75R17.5", porModelo: "225/70R19.5", vehiculos: 1 }]);
    expect(s.flotas).toEqual([{ companyId: company.id, razonSocial: "TRANSPORTES PRUEBA BUS S.A.C.", vehiculos: 10, conModelo: 10 }]);
  });
});
