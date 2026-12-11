/**
 * Corrida M (sección 12) — modelo del vehículo en Postgres = JSON: guardar por placa y por grupo (sin pisar confirmados),
 * por marca, la lista de flota del cliente, la tabla modelo -> medida, la medida que vale en la ficha (fleetByBrand), el
 * puntaje (scoringInputs), Match Venta (matchInputs) y Prospectos (searchCompanies con medidas), las sugerencias, los datos
 * del tablero, y que reimportar o podar el padrón no borra el modelo. Datos inventados.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JsonPortalStore } from "../lib/portal/store/json-portal-store";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { FleetVehicleInput, PortalStore } from "../lib/portal/store/types";
import { parseListaMatrix, importarListaFlota } from "../lib/portal/vehiculo/lista-flota";
import { modelStats } from "../lib/portal/vehiculo/model-stats";
import { fleetGroupsFromView } from "../lib/portal/vehiculo/muestreo";
import { guardarModeloMarca, guardarModeloMedida, guardarModeloPlaca } from "../lib/portal/vehiculo/service";
import { testDbUrl, truncateAll } from "./harness";
import { bothTraces, diffTraces } from "./parity";

let pg: PgPortalStore;

beforeAll(async () => {
  await truncateAll(testDbUrl());
  pg = PgPortalStore.connect(testDbUrl());
});
afterAll(async () => {
  await pg?.close();
});

const NOW = new Date("2026-11-23T15:00:00Z");
const veh = (companyId: number, placa: string, marca: string, clase: string, anio: number, ejes: number, medida: string | null, origen: "carga" | "pasajeros" = "pasajeros"): FleetVehicleInput => ({
  companyId,
  placa,
  marca,
  clase,
  anio,
  ejes,
  llantas: 6,
  llantasFuente: null,
  pesoBruto: null,
  chasis: null,
  departamento: "LIMA",
  origen,
  medidaProbable: medida,
  confianza: medida ? "media" : null,
});

async function scenario(s: PortalStore, trace: (label: string, v: unknown) => void): Promise<void> {
  const frank = await s.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
  const sup = await s.upsertUser({ nombre: "Sara Supervisora", whatsapp: "51900000003", rol: "supervisor" });
  const r = await s.upsertCompanies([
    { ruc: "20999000111", razonSocial: "TRANSPORTES PRUEBA BUS S.A.C.", sector: "pasajeros", departamento: "LIMA", unidades: 10 },
    { ruc: "20999000222", razonSocial: "OTRA EMPRESA DEMO S.A.C.", sector: "carga", departamento: "LIMA", unidades: 1 },
  ]);
  const id = r.ids["20999000111"];
  const otra = r.ids["20999000222"];
  const padron = [
    ...["PBA101", "PBA102", "PBA103", "PBA104"].map((p) => veh(id, p, "MERCEDES BENZ", "OMNIBUS", 2018, 2, "295/80R22.5")),
    ...["PBB201", "PBB202", "PBB203"].map((p) => veh(id, p, "VOLVO", "OMNIBUS", 2019, 3, "295/80R22.5")),
    veh(id, "PBC301", "HINO", "CAMION", 2015, 2, "215/75R17.5", "carga"),
    veh(otra, "OTR001", "Mercedes-Benz", "REMOLCADOR", 2020, 3, "295/80R22.5", "carga"),
  ];
  await s.upsertFleet(padron);
  await s.setOwner(id, frank.id);
  const company = (await s.getCompany(id))!;
  const opts = { prices: null, now: NOW };

  trace("vacio.view", await s.fleetModelView(id));
  trace("vacio.sugerencias", await s.modelSuggestions(id));
  trace("vacio.stats", await s.modelStatsData());

  trace("placa", await guardarModeloPlaca(s, frank, company, { placa: "pba-101", modelo: "Mercedes-Benz O 500 U", origen: "sunarp_usuario", aplicarGrupo: true, canal: "portal" }, opts));
  trace("placa2", await guardarModeloPlaca(s, frank, company, { placa: "PBA102", modelo: "O 500 RS", origen: "inspeccion", aplicarGrupo: true, canal: "portal" }, opts));
  trace("marca", await guardarModeloMarca(s, frank, company, { marca: "Volvo", clases: ["OMNIBUS"], modelo: "B7R", origen: "dictado", canal: "voz" }, opts));
  trace("otra", await guardarModeloPlaca(s, sup, (await s.getCompany(otra))!, { placa: "OTR001", modelo: "Actros 2646", origen: "sunarp_usuario", aplicarGrupo: false, canal: "portal" }, opts));
  trace("keepConfirmed", await s.saveVehicleModels([{ placa: "PBA101", marca: "MERCEDES BENZ", modelo: "X", origen: "dictado", probable: true, at: NOW }], { keepConfirmed: true }));

  const { rows } = parseListaMatrix(
    [
      ["Placa", "Marca", "Modelo", "Año", "Medida", "Posición"],
      ["PBC-301", "Hino", "FC9J", "2015", "225/70R19.5", "Todas"],
      ["NUE777", "Hino", "Dutro", "2021", "215/75R17.5", ""],
      ["OTR001", "Scania", "R450", "", "", ""],
    ],
    NOW,
  );
  const lista = await importarListaFlota(s, frank, company, rows, { dryRun: false, ...opts });
  trace("lista", lista);

  trace("medida.sinPermiso", await guardarModeloMedida(s, frank, { marca: "Volvo", modelo: "B7R", medidaOe: "11R22.5", alternativas: [], fuente: null }, opts));
  const m1 = await guardarModeloMedida(s, sup, { marca: "Volvo", modelo: "B 7 R", medidaOe: "11 R22.5", alternativas: ["295/80R22.5", "12R22.5", "11R22.5"], fuente: "ficha" }, { ...opts, now: NOW });
  trace("medida.volvo", m1.ok ? { ...m1, row: { ...m1.row, id: 0 } } : m1);
  await guardarModeloMedida(s, sup, { marca: "MERCEDES BENZ", modelo: "o500u", medidaOe: "275/80R22.5", alternativas: [], fuente: null }, { ...opts, now: NOW });
  trace("tabla", (await s.listModeloMedidas()).map(({ id: _i, ...m }) => m));

  trace("view", await s.fleetModelView(id));
  const brand = await s.fleetByBrand(id);
  trace("brand", brand);
  // la ficha arma los grupos desde la vista con modelos (una lectura menos): tienen que ser los mismos
  trace("brand.desdeVista", JSON.stringify(fleetGroupsFromView(await s.fleetModelView(id))) === JSON.stringify(brand));
  trace("sugerencias", await s.modelSuggestions(id));
  trace("sugerencias.otra", await s.modelSuggestions(otra));
  trace("score", (await s.scoringInputs({ companyIds: [id, otra], marcas: [], since12m: "2025-01-01", lostSince: NOW })).map((x) => [x.companyId, x.medidas]));
  trace("match", (await s.matchInputs([id])).map((x) => x.medidas));
  trace("prospectos", (await s.searchCompanies({ q: "prueba bus", withMedidas: true })).rows.map((x) => x.medidas));
  trace("conModelo", await s.companiesWithModel("VOLVO", "B7R"));
  trace("models", await s.listVehicleModels(["pba-101", "PBA102", "PBA104", "PBB203", "PBC301", "NUE777", "OTR001", "ZZZ999"]));
  const stats = await s.modelStatsData();
  const sortRows = <T extends { companyId: number; modeloKey: string; marcaKey: string | null; medidaInferida: string | null }>(xs: T[]) =>
    [...xs].sort((a, b) => a.companyId - b.companyId || (a.marcaKey ?? "").localeCompare(b.marcaKey ?? "") || a.modeloKey.localeCompare(b.modeloKey) || (a.medidaInferida ?? "").localeCompare(b.medidaInferida ?? ""));
  trace("stats", { ...stats, rows: sortRows(stats.rows) });
  trace("stats.resumen", modelStats(stats));

  // reimportar el padrón (upsert + poda, con una placa que ya no está): el modelo de las demás queda
  await s.upsertFleet(padron.filter((v) => v.placa !== "PBA104"));
  trace("poda", await s.pruneFleet([id], padron.filter((v) => v.placa !== "PBA104" && v.companyId === id)));
  trace("reimport.models", (await s.listVehicleModels(["PBA101", "PBA104", "PBB201"])).map((m) => [m.placa, m.modelo, m.probable, m.origen]));
  trace("reimport.brand", await s.fleetByBrand(id));
}

describe("modelo del vehículo (Postgres = JSON)", () => {
  it("mismas salidas en los dos stores", async () => {
    const { json, pg: p } = await bothTraces<PortalStore>(JsonPortalStore.memory(), pg, scenario);
    expect(diffTraces(json, p)).toEqual([]);
    expect(p["reimport.models"]).toEqual([
      ["PBA101", "O 500 U", false, "sunarp_usuario"],
      ["PBA104", "O 500 RS", true, "inspeccion"],
      ["PBB201", "B7R", true, "dictado"],
    ]);
    expect(p["conModelo"]).toHaveLength(1);
    expect([json["brand.desdeVista"], p["brand.desdeVista"]]).toEqual([true, true]);
  });
});
