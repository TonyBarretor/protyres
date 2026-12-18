/**
 * Corrida U (4) — sector del cliente con el store en memoria: confirmar (permiso y nota), las sugerencias de todas las
 * empresas (padrón, razón social, sondeo; el confirmado no se toca), guardar solo lo que cambia y filtrar por sector.
 * Empresas inventadas.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { ensureSondeoPreguntas } from "../sondeo/estado";
import { JsonPortalStore } from "../store";
import type { FleetVehicleInput } from "../store/types";
import { SectorSchema } from "./config";
import { calcularSectores, confirmarSector, filasSugeridas, formatSectores, NO_PERMISO_SECTOR } from "./service";
import { sectorDe } from "./sector";

const cfg = SectorSchema.parse({});
let store: JsonPortalStore;
let ids: Record<string, number>;
let frank: Awaited<ReturnType<JsonPortalStore["upsertUser"]>>;
let otro: Awaited<ReturnType<JsonPortalStore["upsertUser"]>>;
let sup: Awaited<ReturnType<JsonPortalStore["upsertUser"]>>;

const veh = (companyId: number, placa: string, clase: string): FleetVehicleInput => ({
  companyId,
  placa,
  marca: "VOLVO",
  clase,
  anio: 2018,
  ejes: 2,
  llantas: 6,
  llantasFuente: null,
  pesoBruto: null,
  chasis: null,
  departamento: "LIMA",
  origen: "carga",
  medidaProbable: null,
  confianza: null,
});

beforeEach(async () => {
  store = JsonPortalStore.memory();
  frank = await store.upsertUser({ nombre: "Frank Rodríguez", whatsapp: "51900000001", rol: "vendedor" });
  otro = await store.upsertUser({ nombre: "Otro Vendedor", whatsapp: "51900000003", rol: "vendedor" });
  sup = await store.upsertUser({ nombre: "Juan Supervisor", whatsapp: "51900000009", rol: "supervisor" });
  const r = await store.upsertCompanies([
    { ruc: "20999100001", razonSocial: "MINERA PRUEBA ANDINA S.A.C.", sector: "carga", departamento: "LIMA", unidades: 12 },
    { ruc: "20999100002", razonSocial: "TRANSPORTES OMEGA PRUEBA S.A.C.", sector: "carga", departamento: "LIMA", unidades: 4 },
    { ruc: "20999100003", razonSocial: "INVERSIONES PRUEBA DELTA S.A.C.", sector: "carga", departamento: "LIMA", unidades: 10 },
    { ruc: "20999100004", razonSocial: "EMPRESA PRUEBA SIN PISTAS S.A.C.", sector: "mixto", departamento: "LIMA", unidades: 3 },
  ]);
  ids = r.ids;
  await store.upsertFleet([
    veh(ids["20999100002"], "OMG001", "OMNIBUS"),
    veh(ids["20999100002"], "OMG002", "OMNIBUS"),
    veh(ids["20999100002"], "OMG003", "OMNIBUS"),
    veh(ids["20999100002"], "OMG004", "CAMION"),
    veh(ids["20999100003"], "DLT001", "CAMION"),
  ]);
  await store.setOwner(ids["20999100001"], frank.id);
  await store.setOwner(ids["20999100003"], otro.id);
});

describe("confirmarSector", () => {
  it("el dueño confirma con un toque: queda confirmado, con quién y una nota en la actividad", async () => {
    const r = await confirmarSector(store, frank, ids["20999100001"], "construccion", "portal", { cfg, now: new Date("2026-12-17T15:00:00Z") });
    expect(r.ok).toBe(true);
    const c = await store.getCompany(ids["20999100001"]);
    expect(c).toMatchObject({ sectorConfirmado: "construccion", sectorConfirmadoBy: frank.id });
    expect(c?.sectorConfirmadoAt?.toISOString()).toBe("2026-12-17T15:00:00.000Z");
    expect(sectorDe(c, cfg)).toMatchObject({ label: "Construcción", sugerido: false });
    const acts = await store.listActivities({ companyId: ids["20999100001"] });
    expect(acts.at(0)).toMatchObject({ tipo: "nota", texto: "Sector: Construcción", data: { evento: "sector", sector: "construccion" } });
  });

  it("sin_clasificar vuelve al sugerido; un sector fuera de la lista no se guarda", async () => {
    await confirmarSector(store, frank, ids["20999100001"], "mineria", "portal", { cfg });
    expect((await confirmarSector(store, frank, ids["20999100001"], "sin_clasificar", "portal", { cfg })).ok).toBe(true);
    expect((await store.getCompany(ids["20999100001"]))?.sectorConfirmado).toBeNull();
    expect(await confirmarSector(store, frank, ids["20999100001"], "pesca", "portal", { cfg })).toEqual({ ok: false, error: "Ese sector no está en la lista." });
  });

  it("un vendedor no cambia el de una empresa de otro ni de una sin dueño; el supervisor sí", async () => {
    expect(await confirmarSector(store, frank, ids["20999100003"], "mineria", "portal", { cfg })).toEqual({ ok: false, error: NO_PERMISO_SECTOR });
    expect(await confirmarSector(store, frank, ids["20999100002"], "mineria", "portal", { cfg })).toEqual({ ok: false, error: NO_PERMISO_SECTOR });
    expect((await confirmarSector(store, sup, ids["20999100003"], "mineria", "portal", { cfg })).ok).toBe(true);
  });
});

describe("calcularSectores y setSectoresSugeridos", () => {
  it("sugiere por razón social, padrón y sondeo; sin evidencia queda Sin clasificar; el confirmado manda en el recuento", async () => {
    const preguntas = await ensureSondeoPreguntas(store);
    const servicio = preguntas.find((p) => p.clave === "servicio")!;
    await store.addSondeoRespuestas([{ companyId: ids["20999100003"], preguntaId: servicio.id, valor: { tipo: "opcion", opcion: "Construcción" }, origen: "portal", userId: otro.id }]);
    await store.setSectorConfirmado(ids["20999100004"], "otro", sup.id);
    const rep = await calcularSectores(store, cfg);
    const by = new Map(rep.filas.map((f) => [f.ruc, f.sugerencia]));
    expect(by.get("20999100001")).toMatchObject({ sector: "mineria", regla: "razon_social" });
    expect(by.get("20999100002")).toMatchObject({ sector: "pasajeros", regla: "clases", motivo: "75 % de su flota en el padrón MTC es omnibus" });
    expect(by.get("20999100003")).toMatchObject({ sector: "construccion", regla: "sondeo" });
    expect(by.get("20999100004")).toMatchObject({ sector: null, regla: null });
    expect(rep).toMatchObject({ empresas: 4, confirmados: 1, porSector: { mineria: 1, pasajeros: 1, construccion: 1, otro: 1 }, sugeridos: { sin_clasificar: 1 }, cambian: 3 });

    // guardar: solo escribe las que cambian; la segunda vez, ninguna
    expect(await store.setSectoresSugeridos(filasSugeridas(rep))).toBe(3);
    expect(await store.setSectoresSugeridos(filasSugeridas(await calcularSectores(store, cfg)))).toBe(0);
    expect(await store.getCompany(ids["20999100001"])).toMatchObject({ sectorSugerido: "mineria", sectorSugeridoMotivo: "la razón social dice «MINERA»", sectorConfirmado: null });
    // el confirmado no se toca
    expect((await store.getCompany(ids["20999100004"]))?.sectorConfirmado).toBe("otro");

    const txt = formatSectores(rep, { cfg, dryRun: true });
    expect(txt).toContain("modo prueba: no se escribió nada");
    expect(txt).toMatch(/Minería\s+1\s+\(25 %\)/);
    expect(txt).toMatch(/Sin clasificar\s+0/);
    expect(txt).toContain("Cambiarían respecto de lo guardado: 3");
  });

  it("searchCompanies filtra por el sector efectivo (confirmado, si no el sugerido; sin_clasificar = ninguno)", async () => {
    await store.setSectoresSugeridos(filasSugeridas(await calcularSectores(store, cfg)));
    await store.setSectorConfirmado(ids["20999100002"], "courier", sup.id);
    const rucs = async (s: string[]) => (await store.searchCompanies({ sectorNegocio: s })).rows.map((r) => r.ruc).sort();
    expect(await rucs(["mineria"])).toEqual(["20999100001"]);
    expect(await rucs(["pasajeros"])).toEqual([]);
    expect(await rucs(["courier"])).toEqual(["20999100002"]);
    expect(await rucs(["sin_clasificar"])).toEqual(["20999100003", "20999100004"]);
  });

  it("matchInputs y las filas de Match Venta traen el sector guardado", async () => {
    await store.setSectorConfirmado(ids["20999100001"], "mineria", frank.id);
    const inp = (await store.matchInputs([ids["20999100001"]]))[0];
    expect(inp).toMatchObject({ sectorConfirmado: "mineria", sectorSugerido: null });
  });
});
