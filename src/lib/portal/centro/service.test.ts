/** Corrida P — servicios del paso 1 y 2: permisos en el servidor, notas en la actividad, sondeo sin repetir y aviso al cotizar. */
import { describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store/json-portal-store";
import { agregarLugar, guardarPersona, lugarDesdeSunat, registrarVisitaLugar } from "./service";
import { avisoCotizar, guardarRespuestas } from "../sondeo/service";
import { setCompanyDireccion } from "../match/company";

async function world() {
  const s = JsonPortalStore.memory();
  const up = await s.upsertCompanies([{ ruc: "20500000101", razonSocial: "TRANSPORTES SERVICIO SAC", unidades: 10 }, { ruc: "20500000102", razonSocial: "OTRA SAC" }]);
  const frank = await s.upsertUser({ nombre: "Frank", whatsapp: "51900000301", rol: "vendedor" });
  const otro = await s.upsertUser({ nombre: "Otro", whatsapp: "51900000302", rol: "vendedor" });
  await s.setOwner(up.ids["20500000101"]!, frank.id);
  await s.setOwner(up.ids["20500000102"]!, otro.id);
  return { s, A: up.ids["20500000101"]!, B: up.ids["20500000102"]!, frank };
}

describe("servicios del centro de compra y del sondeo", () => {
  it("lugares y personas: solo en sus empresas, con nota en la actividad; visita a la oficina", async () => {
    const { s, A, B, frank } = await world();
    expect(await agregarLugar(s, frank, { companyId: B, tipo: "patio", direccion: "x", origen: "escrito" })).toMatchObject({ ok: false });
    expect(await agregarLugar(s, frank, { companyId: A, tipo: "patio", origen: "escrito" })).toMatchObject({ ok: false, error: "El lugar necesita una dirección, un distrito o la ubicación." });
    const ofi = await agregarLugar(s, frank, { companyId: A, tipo: "oficina", direccion: "Av. Uno 1", origen: "escrito" });
    expect(ofi.ok).toBe(true);
    if (!ofi.ok) return;
    await registrarVisitaLugar(s, frank, ofi.value.id, new Date("2026-12-01T15:00:00Z"));
    const per = await guardarPersona(s, frank, { companyId: A, nombre: " Carlos  Ruiz ", cargo: "Jefe de mantenimiento", papeles: ["usa"], lugarId: ofi.value.id, decisorPrincipal: true });
    expect(per).toMatchObject({ ok: true, value: { nombre: "Carlos Ruiz", decisorPrincipal: true, papeles: ["decide", "usa"] } });
    expect((await s.centroResumen([A]))[0]).toMatchObject({ oficinaVisitada: true, decisor: true });
    const acts = await s.listActivities({ companyId: A });
    expect(acts.map((a) => (a.data as { evento?: string }).evento).sort()).toEqual(["decisor", "lugar", "persona", "visita_lugar"]);
    expect(await lugarDesdeSunat(s, frank, A, { fiscal: true })).toMatchObject({ ok: false, error: "SUNAT no tiene el domicilio fiscal de esta empresa." });
  });

  it("la dirección de operación escrita a mano queda como lugar y no pisa al centro principal", async () => {
    const { s, A, frank } = await world();
    await setCompanyDireccion(s, { ...frank, rol: "vendedor" }, A, "Av. Operación 9");
    expect((await s.listPlaces(A)).map((p) => [p.origen, p.direccion])).toEqual([["operacion", "Av. Operación 9"]]);
    await agregarLugar(s, frank, { companyId: A, tipo: "patio", direccion: "Km 38", origen: "escrito", esCentro: true });
    await setCompanyDireccion(s, { ...frank, rol: "vendedor" }, A, "Av. Operación 10");
    expect((await s.getCompany(A))?.direccion).toBe("Km 38");
    expect((await s.listPlaces(A)).find((p) => p.origen === "operacion")?.direccion).toBe("Av. Operación 10");
  });

  it("sondeo: no repite lo igual; avisa al cotizar sin decisor ni claves, y deja de avisar", async () => {
    const { s, A, B, frank } = await world();
    expect(await avisoCotizar(s, A)).toBe("Ojo: vas a cotizar sin saber quién decide y sin 3 preguntas clave del sondeo.");
    expect(await guardarRespuestas(s, frank, B, [{ clave: "proveedor", valor: { tipo: "texto", texto: "JCH" } }], "portal")).toMatchObject({ ok: false });
    const r = await guardarRespuestas(s, frank, A, [
      { clave: "medidas", valor: { tipo: "medida", medidas: [{ medida: "12R22.5", unidades: null }] } },
      { clave: "proveedor", valor: { tipo: "texto", texto: "JCH" } },
    ], "voz");
    expect(r).toMatchObject({ ok: true, sinCambio: 0, cambioMatch: true });
    expect(await guardarRespuestas(s, frank, A, [{ clave: "proveedor", valor: { tipo: "texto", texto: " JCH " } }], "portal")).toMatchObject({ ok: true, guardadas: [], sinCambio: 1, cambioMatch: false });
    expect(await avisoCotizar(s, A, { accion: "registrar la orden" })).toBe("Ojo: vas a registrar la orden sin saber quién decide y sin «Llantas que compran» del sondeo.");
    await guardarRespuestas(s, frank, A, [{ clave: "volumen", valor: { tipo: "numero", numero: 40, periodo: "mes" } }], "voz");
    await guardarPersona(s, frank, { companyId: A, nombre: "Dueño", papeles: ["decide"] });
    expect(await avisoCotizar(s, A)).toBeNull();
    await s.setTipoCliente(B, "revendedor", null);
    expect(await avisoCotizar(s, B)).toBeNull();
  });
});
