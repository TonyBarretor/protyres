/**
 * Corrida U (4) — sector del cliente contra Postgres real (JSON = Postgres): setSectorConfirmado, setSectoresSugeridos (solo
 * las que cambian), searchCompanies por sector efectivo (confirmado, si no el sugerido, si no sin_clasificar), matchInputs
 * con el sector guardado y el cálculo de las sugerencias (padrón, razón social).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { calcularSectores, filasSugeridas } from "../lib/portal/sector/service";
import { SectorSchema } from "../lib/portal/sector/config";
import { JsonPortalStore } from "../lib/portal/store/json-portal-store";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { PortalStore } from "../lib/portal/store/types";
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

const cfg = SectorSchema.parse({});

async function scenario(s: PortalStore, trace: (label: string, v: unknown) => void): Promise<void> {
  const u = await s.upsertUser({ nombre: "Sara Supervisora", whatsapp: "51900000903", rol: "supervisor" });
  const r = await s.upsertCompanies([
    { ruc: "20999400001", razonSocial: "MINERA PG PRUEBA S.A.C.", sector: "carga", unidades: 4 },
    { ruc: "20999400002", razonSocial: "EMPRESA PG BUSES DEL SUR", sector: "pasajeros", unidades: 6 },
    { ruc: "20999400003", razonSocial: "INVERSIONES PG S.A.C.", sector: "carga", unidades: 2 },
  ]);
  const rep = await calcularSectores(s, cfg);
  trace("reporte", { porSector: rep.porSector, porRegla: rep.porRegla, cambian: rep.cambian });
  trace("escritas", await s.setSectoresSugeridos(filasSugeridas(rep)));
  trace("escritas otra vez", await s.setSectoresSugeridos(filasSugeridas(rep)));
  const c = await s.setSectorConfirmado(r.ids["20999400003"], "courier", u.id, new Date("2026-12-17T15:00:00Z"));
  trace("confirmado", { sc: c?.sectorConfirmado, by: c?.sectorConfirmadoBy === u.id, at: c?.sectorConfirmadoAt?.toISOString() });
  trace("empresa", await s.getCompanyByRuc("20999400001").then((x) => ({ sug: x?.sectorSugerido, mot: x?.sectorSugeridoMotivo, conf: x?.sectorConfirmado })));
  for (const f of [["mineria"], ["pasajeros"], ["courier"], ["sin_clasificar"], ["mineria", "courier"]])
    trace(`buscar ${f.join(",")}`, (await s.searchCompanies({ sectorNegocio: f })).rows.map((x) => x.ruc).sort());
  trace("matchInputs", (await s.matchInputs()).map((m) => [m.ruc, m.sectorSugerido, m.sectorConfirmado]).sort());
  await s.setSectorConfirmado(r.ids["20999400003"], null, u.id);
  trace("vuelve", (await s.getCompanyByRuc("20999400003"))?.sectorConfirmado ?? null);
}

describe("sector del cliente (Postgres = JSON)", () => {
  it("mismas salidas observables", async () => {
    const { json, pg: p } = await bothTraces<PortalStore>(JsonPortalStore.memory(), pg, scenario);
    expect(diffTraces(json, p)).toEqual([]);
    expect(json["buscar mineria"]).toEqual(["20999400001"]);
    expect(json["buscar pasajeros"]).toEqual(["20999400002"]);
    expect(json["buscar courier"]).toEqual(["20999400003"]);
    expect(json["escritas"]).toBe(2);
    expect(json["escritas otra vez"]).toBe(0);
  });
});
