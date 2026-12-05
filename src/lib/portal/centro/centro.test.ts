/**
 * Corrida P — núcleo del centro de compra y del sondeo: lugares (centro principal, reflejo en la empresa, migración de la
 * dirección de operación), personas con papel y decisor principal, avance del paso 1 en cada estado, tipo de cliente
 * sugerido y estado del sondeo. RUC y nombres inventados.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store/json-portal-store";
import { avanceDe } from "./avance";
import { tipoCliente, tipoSugerido } from "./tipo-cliente";
import { canEditCentro, canEditPreguntas, canEditTipoCliente, canSeeCentro } from "./permisos";
import { ensureSondeoPreguntas, llantasAlAnio, sondeoConfirmado, sondeoEstado } from "../sondeo/estado";
import { validarValor } from "../sondeo/valor";

async function world() {
  const s = JsonPortalStore.memory();
  const up = await s.upsertCompanies([{ ruc: "20500000001", razonSocial: "TRANSPORTES PRUEBA SAC", unidades: 12 }]);
  return { s, A: up.ids["20500000001"]! };
}

describe("lugares y centro de compra", () => {
  it("el primer centro queda como principal y su dirección y coordenadas pasan a la empresa; quitarle la marca la pasa al siguiente", async () => {
    const { s, A } = await world();
    const ofi = await s.addPlace({ companyId: A, tipo: "oficina", direccion: "Av. Uno 1", origen: "fiscal" });
    expect(ofi).toMatchObject({ esCentro: false, centroPrincipal: false });
    expect((await s.getCompany(A))?.direccion).toBeNull();
    const patio = await s.addPlace({ companyId: A, tipo: "patio", direccion: "Km 38 Panamericana Sur", lat: -12.2, lng: -76.8, origen: "ubicacion", esCentro: true });
    expect(patio).toMatchObject({ esCentro: true, centroPrincipal: true });
    expect(await s.getCompany(A)).toMatchObject({ direccion: "Km 38 Panamericana Sur", centroLat: -12.2, centroLng: -76.8 });
    const base = await s.addPlace({ companyId: A, tipo: "base", direccion: "Huancayo", origen: "escrito", esCentro: true });
    expect(base.centroPrincipal).toBe(false);
    await s.updatePlace(patio.id, { esCentro: false });
    expect((await s.listPlaces(A)).map((p) => [p.id, p.esCentro, p.centroPrincipal])).toEqual([
      [base.id, true, true],
      [ofi.id, false, false],
      [patio.id, false, false],
    ]);
    expect(await s.getCompany(A)).toMatchObject({ direccion: "Huancayo", centroLat: null, centroLng: null });
  });

  it("la dirección de operación de antes pasa a ser un lugar al cargar el archivo, sin perderse ni duplicarse", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "centro-"));
    const file = path.join(dir, "portal.json");
    const s1 = new JsonPortalStore(file);
    const up = await s1.upsertCompanies([{ ruc: "20500000002", razonSocial: "OPERACION SAC" }]);
    await s1.updateCompany(up.ids["20500000002"]!, { direccion: "Av. Argentina 2020, Callao" });
    await s1.flush();
    const s2 = new JsonPortalStore(file);
    await s2.flush();
    const s3 = new JsonPortalStore(file);
    const places = await s3.listPlacesFor();
    expect(places.map((p) => [p.origen, p.direccion])).toEqual([["operacion", "Av. Argentina 2020, Callao"]]);
    expect((await s3.getCompany(up.ids["20500000002"]!))?.direccion).toBe("Av. Argentina 2020, Callao");
  });
});

describe("avance del paso 1", () => {
  it("cada estado", async () => {
    const { s, A } = await world();
    const avance = async () => avanceDe((await s.centroResumen([A]))[0]).avance;
    expect(await avance()).toBe("sin_ubicar");
    const ofi = await s.addPlace({ companyId: A, tipo: "oficina", origen: "fiscal" });
    expect(await avance()).toBe("sin_ubicar");
    await s.markPlaceVisited(ofi.id, new Date());
    expect(await avance()).toBe("oficina_visitada");
    await s.addPlace({ companyId: A, tipo: "patio", origen: "escrito", esCentro: true });
    expect(await avance()).toBe("centro_ubicado");
    const c = await s.addContact({ companyId: A, nombre: "Carlos", papeles: ["usa"] });
    expect(await avance()).toBe("centro_ubicado");
    await s.setDecisorPrincipal(A, c.id);
    expect(await avance()).toBe("decisor_identificado");
    expect((await s.getContact(c.id))?.papeles).toEqual(["decide", "usa"]);
    expect(avanceDe(undefined)).toMatchObject({ avance: "sin_ubicar", faltan: ["ubicar_centro", "identificar_decisor"] });
    // visitar el centro de compra no es "oficina visitada"
    expect(avanceDe({ centros: 1, oficinaVisitada: false, decisor: false }).faltan).toEqual(["identificar_decisor"]);
  });
});

describe("tipo de cliente sugerido", () => {
  const cfg = { revendedorPalabras: ["llanta", "neumatico", "radial", "tire", "reencauch"], ocasionalMaxLineas: 2, porDefecto: ["flota" as const, "sin_clasificar" as const] };
  const leasingRucs = ["20100047218"];
  const c = (razonSocial: string, unidades = 0, ruc = "20500000009") => ({ ruc, razonSocial, unidades });
  it("en orden: leasing, revendedor, taller, ocasional, flota, sin clasificar", () => {
    expect(tipoSugerido(c("BANCO X", 0, "20100047218"), null, { leasingRucs, cfg }).tipo).toBe("leasing");
    expect(tipoSugerido(c("VIZACON LLANTAS S.A.C.", 40), null, { leasingRucs, cfg })).toMatchObject({ tipo: "revendedor", motivo: "la razón social dice «llanta»" });
    expect(tipoSugerido(c("MUNDO RADIAL EIRL"), null, { leasingRucs, cfg }).tipo).toBe("revendedor");
    expect(tipoSugerido(c("MAXTIRE SAC"), null, { leasingRucs, cfg }).tipo).toBe("revendedor");
    expect(tipoSugerido(c("REENCAUCHADORA DEL SUR"), null, { leasingRucs, cfg }).tipo).toBe("revendedor");
    expect(tipoSugerido(c("MATIZADOS LIMA SAC"), { lineas: 5, neumaticos: 0 }, { leasingRucs, cfg }).tipo).toBe("taller");
    expect(tipoSugerido(c("COLEGIO SAN JOSE"), { lineas: 2, neumaticos: 4 }, { leasingRucs, cfg }).tipo).toBe("ocasional");
    expect(tipoSugerido(c("COLEGIO SAN JOSE", 3), { lineas: 2, neumaticos: 4 }, { leasingRucs, cfg }).tipo).toBe("flota");
    expect(tipoSugerido(c("NADA SAC"), null, { leasingRucs, cfg }).tipo).toBe("sin_clasificar");
    expect(tipoCliente({ ...c("VIZACON LLANTAS"), tipoCliente: "flota" }, null, { leasingRucs, cfg })).toMatchObject({ tipo: "flota", sugerido: false });
  });
});

describe("permisos", () => {
  const vend = { id: 1, rol: "vendedor" as const, activo: true };
  const sup = { id: 2, rol: "supervisor" as const, activo: true };
  it("un vendedor no ve lugares, personas ni sondeo de empresas de otro vendedor; preguntas solo supervisor y admin", () => {
    expect(canSeeCentro(vend, { ownerUserId: 3 })).toBe(false);
    expect(canSeeCentro(vend, { ownerUserId: 1 })).toBe(true);
    expect(canSeeCentro(vend, { ownerUserId: null })).toBe(true);
    expect(canEditCentro(vend, { ownerUserId: 3 })).toBe(false);
    expect(canEditTipoCliente(vend, { ownerUserId: null })).toBe(false);
    expect(canEditTipoCliente(sup, { ownerUserId: 3 })).toBe(true);
    expect(canEditPreguntas(vend)).toBe(false);
    expect(canEditPreguntas(sup)).toBe(true);
  });
});

describe("sondeo", () => {
  it("siembra una vez, indicador con claves, desactivar no borra respuestas, medidas confirmadas y llantas al año", async () => {
    const { s, A } = await world();
    const preguntas = await ensureSondeoPreguntas(s);
    expect(preguntas.filter((p) => p.juego === "principal")).toHaveLength(11);
    expect(await ensureSondeoPreguntas(s)).toHaveLength(preguntas.length);
    const q = (c: string) => preguntas.find((p) => p.juego === "principal" && p.clave === c)!;
    const v1 = validarValor(q("medidas"), { tipo: "medida", medidas: [{ medida: "12 R 22.5", unidades: 20 }, { medida: "12R22.5", unidades: null }] });
    expect(v1).toEqual({ ok: true, valor: { tipo: "medida", medidas: [{ medida: "12R22.5", unidades: 20 }] } });
    expect(validarValor(q("medidas"), { tipo: "medida", medidas: [{ medida: "ABC", unidades: null }] }).ok).toBe(false);
    await s.addSondeoRespuestas([
      { companyId: A, preguntaId: q("medidas").id, valor: v1.ok ? v1.valor : (null as never), origen: "portal" },
      { companyId: A, preguntaId: q("volumen").id, valor: { tipo: "numero", numero: 40, periodo: "mes" }, origen: "voz" },
      { companyId: A, preguntaId: q("pago").id, valor: { tipo: "texto", texto: "30 días" }, origen: "voz" },
    ]);
    let estado = sondeoEstado(await s.listSondeoPreguntas(), await s.listSondeoRespuestas(A), "principal");
    expect(estado.indicador).toBe("Sondeo 3 de 11 · falta 1 clave");
    expect(estado.faltanClave.map((p) => p.clave)).toEqual(["proveedor"]);
    await s.updateSondeoPregunta(q("pago").id, { activa: false });
    estado = sondeoEstado(await s.listSondeoPreguntas(), await s.listSondeoRespuestas(A), "principal");
    expect(estado.indicador).toBe("Sondeo 2 de 10 · falta 1 clave");
    expect(await s.listSondeoRespuestas(A)).toHaveLength(3);
    const conf = sondeoConfirmado(await s.listSondeoPreguntas({ incluirInactivas: true }), await s.listSondeoRespuestas(A));
    expect(conf).toMatchObject({ medidas: [{ medida: "12R22.5", unidades: 20 }], llantasAnio: 480 });
    expect(llantasAlAnio({ tipo: "numero", numero: 300 }, { unidad: "llantas al año" })).toBe(300);
  });
});
