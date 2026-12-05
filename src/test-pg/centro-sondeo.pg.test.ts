/**
 * Corrida P — lugares, personas con papel, tipo de cliente y sondeo contra Postgres real: las mismas operaciones en el
 * store JSON (en memoria) y en PgPortalStore, y lo observable tiene que ser igual. Incluye la migración de la dirección
 * de operación (companies.direccion -> lugar con origen "operacion").
 */
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "../cli/migrate";
import { JsonPortalStore } from "../lib/portal/store/json-portal-store";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { PortalStore } from "../lib/portal/store/types";
import { ensureSondeoPreguntas } from "../lib/portal/sondeo/estado";
import { testDbUrl, truncateAll } from "./harness";
import { bothTraces, diffTraces } from "./parity";

const T0 = new Date("2026-11-20T15:00:00Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

let pg: PgPortalStore;

beforeAll(async () => {
  await truncateAll(testDbUrl());
  pg = PgPortalStore.connect(testDbUrl());
});
afterAll(async () => {
  await pg?.close();
});

async function scenario(s: PortalStore, trace: (label: string, v: unknown) => void): Promise<void> {
  const up = await s.upsertCompanies([
    { ruc: "20400000001", razonSocial: "TRANSPORTES CENTRO UNO S.A.C.", unidades: 30 },
    { ruc: "20400000002", razonSocial: "LLANTAS Y NEUMATICOS DOS E.I.R.L." },
  ]);
  const A = up.ids["20400000001"]!;
  const B = up.ids["20400000002"]!;
  const frank = await s.upsertUser({ nombre: "Frank Centro", whatsapp: "51900000201", rol: "vendedor" });

  // ── lugares ──
  const ofi = await s.addPlace({ companyId: A, tipo: "oficina", direccion: "  Av. Javier Prado  Este 123 ", distrito: "San Isidro", origen: "fiscal", createdBy: frank.id });
  trace("place.oficina", ofi);
  const patio = await s.addPlace({ companyId: A, tipo: "patio", direccion: "Antigua Panamericana Sur km 38", distrito: "Lurín", referencia: "portón azul frente al grifo", unidades: 25, lat: -12.27, lng: -76.87, origen: "ubicacion", esCentro: true, createdBy: frank.id });
  trace("place.patio.primerCentro", patio);
  trace("company.afterCentro", await s.getCompany(A));
  const base = await s.addPlace({ companyId: A, tipo: "base", direccion: "Carretera Central km 5", distrito: "Huancayo", origen: "escrito", esCentro: true });
  trace("place.base.segundoCentro", base);
  trace("list", await s.listPlaces(A));
  trace("setPrincipal.base", await s.setCentroPrincipal(A, base.id));
  trace("setPrincipal.otraEmpresa", await s.setCentroPrincipal(B, base.id));
  trace("company.afterBase", await s.getCompany(A));
  trace("update.base.noCentro", await s.updatePlace(base.id, { esCentro: false }));
  trace("list.afterUpdate", await s.listPlaces(A));
  trace("company.afterUpdate", await s.getCompany(A));
  trace("update.patio.ref", await s.updatePlace(patio.id, { referencia: "  portón   verde ", unidades: 30, lat: -12.28 }));
  trace("company.afterPatioEdit", await s.getCompany(A));
  trace("update.missing", await s.updatePlace(999_999, { nombre: "x" }));
  trace("visit.ofi", await s.markPlaceVisited(ofi.id, at(10)));
  trace("visit.missing", await s.markPlaceVisited(999_999, at(10)));
  trace("listFor", await s.listPlacesFor([A, B]));
  trace("listFor.empty", await s.listPlacesFor([]));
  trace("get", await s.getPlace(patio.id));

  // ── personas ──
  const carlos = await s.addContact({ companyId: A, nombre: "Carlos Jefe Mantenimiento", cargo: "Jefe de mantenimiento", telefono: "51987654321", lugarId: patio.id, papeles: ["usa", "influye", "usa"], createdBy: frank.id });
  trace("contact.carlos", carlos);
  const ana = await s.addContact({ companyId: A, nombre: "Ana Logística", papeles: ["compra"] });
  trace("resumen.sinDecisor", await s.centroResumen([A, B]));
  trace("decisor.ana", await s.setDecisorPrincipal(A, ana.id));
  trace("decisor.carlos", await s.setDecisorPrincipal(A, carlos.id));
  trace("decisor.otraEmpresa", await s.setDecisorPrincipal(B, carlos.id));
  trace("contacts", await s.listContacts(A));
  trace("contact.updatePapeles", await s.updateContact(ana.id, { papeles: ["paga", "compra"], lugarId: ofi.id }));
  await s.addContact({ companyId: B, nombre: "Luis Dueño", papeles: ["decide"] });
  trace("contactsFor", await s.listContactsFor([A, B]));
  trace("resumen", await s.centroResumen([A, B]));
  trace("resumen.todas", await s.centroResumen());
  trace("decisor.ninguno", await s.setDecisorPrincipal(A, null));
  trace("contacts.sinPrincipal", await s.listContacts(A));

  // ── fusionar duplicados ──
  const dupA = await s.addContact({ companyId: A, nombre: "Pedro Duplicado", telefono: "987000333", papeles: ["usa"], lugarId: base.id });
  const dupB = await s.addContact({ companyId: A, nombre: "Pedro Duplicado", telefono: "987000333", papeles: ["compra"] });
  await s.setDecisorPrincipal(A, dupB.id);
  const sv = await s.createSurvey({ companyId: A, contactId: dupB.id, tokenHash: "d".repeat(64), canal: "manual", expiresAt: new Date("2027-01-01T00:00:00Z") });
  trace("merge.contacts", await s.mergeContacts(dupA.id, dupB.id));
  trace("merge.contacts.survey", (await s.getSurvey(sv!.id))?.contactId);
  trace("merge.contacts.otraEmpresa", await s.mergeContacts(dupA.id, (await s.addContact({ companyId: B, nombre: "Ajeno" })).id));
  trace("merge.contacts.mismo", await s.mergeContacts(dupA.id, dupA.id));
  trace("merge.contacts.after", await s.listContacts(A));
  const dupPlace = await s.addPlace({ companyId: A, tipo: "otro", direccion: "Carretera Central km 5", origen: "operacion" });
  await s.markPlaceVisited(dupPlace.id, at(50));
  await s.updateContact(dupA.id, { lugarId: dupPlace.id });
  trace("merge.places.principalCae", await s.mergePlaces(dupPlace.id, patio.id));
  trace("merge.places.after", await s.listPlaces(A));
  trace("merge.places.contact", (await s.getContact(dupA.id))?.lugarId);
  trace("merge.places.company", await s.getCompany(A));
  trace("merge.places.missing", await s.mergePlaces(dupPlace.id, 999_999));

  // ── tipo de cliente ──
  trace("tipo.set", await s.setTipoCliente(B, "revendedor", frank.id, at(20)));
  trace("tipo.clear", await s.setTipoCliente(A, null, frank.id, at(21)));
  trace("tipo.missing", await s.setTipoCliente(999_999, "flota", null));
  trace("tipo.B", await s.getCompany(B));

  // ── empresas con dueño (tablero de gestión) ──
  trace("owned.ninguna", await s.listOwnedCompanies());
  const mia = await s.upsertUser({ nombre: "Mia Centro", whatsapp: "51900000202", rol: "vendedor" });
  await s.setOwner(A, frank.id);
  await s.setOwner(B, mia.id);
  trace("owned.todas", await s.listOwnedCompanies());
  trace("owned.frank", await s.listOwnedCompanies(frank.id));
  trace("owned.nadie", await s.listOwnedCompanies(999_999));

  // ── sondeo ──
  const preguntas = await ensureSondeoPreguntas(s);
  trace("preguntas", preguntas);
  trace("preguntas.otraVez", await ensureSondeoPreguntas(s));
  const byClave = (c: string) => preguntas.find((p) => p.juego === "principal" && p.clave === c)!;
  const nueva = await s.addSondeoPregunta({ juego: "principal", texto: "¿Tienen llantero propio?", tipo: "si_no", updatedBy: frank.id });
  trace("pregunta.nueva", nueva);
  trace("pregunta.update", await s.updateSondeoPregunta(nueva.id, { texto: "  ¿Llantero propio? ", ayuda: "  ", esClave: true, opciones: [], updatedBy: frank.id }));
  trace("pregunta.update.missing", await s.updateSondeoPregunta(999_999, { activa: false }));
  await s.reorderSondeoPreguntas("principal", [nueva.id, byClave("volumen").id], frank.id);
  trace("preguntas.reorden", await s.listSondeoPreguntas({ juego: "principal" }));
  const r1 = await s.addSondeoRespuestas([
    { companyId: A, preguntaId: byClave("medidas").id, valor: { tipo: "medida", medidas: [{ medida: "12R22.5", unidades: 20 }] }, origen: "voz", userId: frank.id, createdAt: at(30) },
    { companyId: A, preguntaId: byClave("volumen").id, valor: { tipo: "numero", numero: 40, periodo: "mes", detalle: "unas cuarenta" }, origen: "voz", userId: frank.id, createdAt: at(30) },
  ]);
  trace("respuestas.add", r1);
  await s.addSondeoRespuestas([{ companyId: A, preguntaId: byClave("medidas").id, valor: { tipo: "medida", medidas: [{ medida: "295/80R22.5", unidades: null }] }, origen: "portal", userId: frank.id, createdAt: at(40) }]);
  await s.updateSondeoPregunta(byClave("volumen").id, { activa: false });
  trace("preguntas.activas", (await s.listSondeoPreguntas({ juego: "principal" })).map((p) => p.clave));
  trace("preguntas.todas", (await s.listSondeoPreguntas({ incluirInactivas: true })).map((p) => `${p.juego}/${p.clave}/${p.activa}`));
  trace("respuestas.vigentes", await s.listSondeoRespuestas(A));
  trace("respuestas.historial", await s.listSondeoRespuestas(A, { historial: true }));
  trace("respuestas.for", await s.listSondeoRespuestasFor([A, B]));
  trace("respuestas.for.all", await s.listSondeoRespuestasFor());
  trace("respuestas.for.empty", await s.listSondeoRespuestasFor([]));
  trace("companies.byIds", (await s.getCompaniesByIds([B, A, A, 999999])).map((c) => [c.id === A ? "A" : "B", c.ruc, c.razonSocial]).sort());
  trace("companies.byIds.empty", await s.getCompaniesByIds([]));
}

describe("corrida P: lugares, personas, tipo de cliente y sondeo (JSON = Postgres)", () => {
  it("mismas salidas observables", async () => {
    const { json, pg: p } = await bothTraces<PortalStore>(JsonPortalStore.memory(), pg, scenario);
    expect(diffTraces(json, p)).toEqual([]);
  });

  it("la migración convierte la dirección de operación en un lugar, una sola vez", async () => {
    await truncateAll(testDbUrl());
    const s = PgPortalStore.connect(testDbUrl());
    const sql = postgres(testDbUrl(), { prepare: false, max: 1, onnotice: () => undefined });
    try {
      const up = await s.upsertCompanies([{ ruc: "20400000011", razonSocial: "OPERACION SAC" }, { ruc: "20400000012", razonSocial: "SIN DIRECCION SAC" }, { ruc: "20400000013", razonSocial: "YA TENIA EL LUGAR SAC" }]);
      await s.updateCompany(up.ids["20400000011"]!, { direccion: "Av. Argentina 2020, Callao" });
      // ya tenía un lugar con esa dirección (escrita distinto): la migración no lo duplica
      const ya = await s.addPlace({ companyId: up.ids["20400000013"]!, tipo: "patio", direccion: "AV. COLONIAL  1500", origen: "escrito", esCentro: true });
      await s.updateCompany(up.ids["20400000013"]!, { direccion: "Av. Colonial 1500" });
      expect((await s.getCompany(up.ids["20400000013"]!))?.direccion).toBe("Av. Colonial 1500");
      await applyMigrations(sql, () => undefined);
      await applyMigrations(sql, () => undefined);
      const places = await s.listPlacesFor();
      expect(places.map((p) => [p.companyId, p.origen, p.direccion, p.esCentro])).toEqual([
        [up.ids["20400000011"], "operacion", "Av. Argentina 2020, Callao", false],
        [up.ids["20400000013"], "escrito", ya.direccion, true],
      ]);
      expect((await s.getCompany(up.ids["20400000011"]!))?.direccion).toBe("Av. Argentina 2020, Callao");
    } finally {
      await sql.end({ timeout: 5 });
      await s.close();
    }
  });
});
