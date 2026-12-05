/**
 * Corrida P — personas y lugares repetidos (la captura de ficha-personas tenía a Carlos Quispe dos veces con el mismo
 * celular y ficha-lugares un "Otro" con la dirección del centro principal). Nombres y datos inventados.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store/json-portal-store";
import { buscarLugar, buscarPersona, direccionClave, distanciaM, lugaresRepetidos, personasRepetidas } from "./duplicados";
import { agregarLugar, fusionarLugares, fusionarPersonas, guardarPersona, marcarCentroPrincipal } from "./service";
import { setCompanyDireccion } from "../match/company";

async function world() {
  const s = JsonPortalStore.memory();
  const up = await s.upsertCompanies([{ ruc: "20500000201", razonSocial: "TRANSPORTES DUPLICADOS SAC", unidades: 30 }]);
  const frank = await s.upsertUser({ nombre: "Frank", whatsapp: "51900000401", rol: "vendedor" });
  const A = up.ids["20500000201"]!;
  await s.setOwner(A, frank.id);
  return { s, A, frank };
}

describe("reglas", () => {
  it("personas: mismo celular o mismo nombre es la misma; mismo nombre con otro celular o nombre contenido es duda", () => {
    const base = { companyId: 1, cargo: null, email: null, notas: null, createdBy: null, createdAt: new Date(), updatedAt: new Date() };
    const carlos = { ...base, id: 1, nombre: "Carlos Quispe", telefono: "987 654 321" };
    expect(buscarPersona([carlos], { nombre: "Charlie", telefono: "+51 987654321" })).toMatchObject({ tipo: "misma", motivo: "mismo celular" });
    expect(buscarPersona([carlos], { nombre: "Ing. carlos QUÍSPE" })).toMatchObject({ tipo: "misma", motivo: "mismo nombre" });
    expect(buscarPersona([carlos], { nombre: "Carlos Quispe", telefono: "912000111" })).toMatchObject({ tipo: "duda" });
    expect(buscarPersona([carlos], { nombre: "Carlos" })).toMatchObject({ tipo: "duda", motivo: "nombre parecido" });
    expect(buscarPersona([carlos], { nombre: "Carla Quispe" })).toBeNull();
    expect(buscarPersona([carlos], { nombre: "Carlos", telefono: "912000111" })).toBeNull();
  });

  it("lugares: misma dirección normalizada (con o sin el distrito escrito) o a menos de 100 m", () => {
    expect(direccionClave("Antigua Panamericana Sur Kilómetro 38, Lurín", "Lurín")).toBe(direccionClave("antigua panamericana sur km. 38"));
    expect(direccionClave("Avenida Nicolás Ayllón N° 2480, Ate, Lima", "Ate")).toBe(direccionClave("Av. Nicolas Ayllon 2480"));
    expect(Math.round(distanciaM({ lat: -12.2731, lng: -76.8702 }, { lat: -12.2736, lng: -76.8706 }))).toBeLessThan(100);
    const p = { id: 1, direccion: "Antigua Panamericana Sur km 38", distrito: "Lurín", lat: -12.2731, lng: -76.8702 } as never;
    expect(buscarLugar([p], { direccion: "Antigua Panamericana Sur km 38, Lurín" })?.motivo).toBe("misma dirección");
    expect(buscarLugar([p], { lat: -12.2736, lng: -76.8706 })?.motivo).toMatch(/^a \d+ m$/);
    expect(buscarLugar([p], { lat: -12.29, lng: -76.87 })).toBeNull();
    expect(buscarLugar([p], { direccion: "Antigua Panamericana Sur km 39" })).toBeNull();
  });
});

describe("crear sin repetir", () => {
  it("persona por formulario o bot: mismo celular actualiza (suma papeles, cargo más reciente); con duda pregunta", async () => {
    const { s, A, frank } = await world();
    const c1 = await guardarPersona(s, frank, { companyId: A, nombre: "Carlos Quispe", cargo: "jefe de flota", telefono: "987654321", papeles: ["influye"] });
    expect(c1.ok).toBe(true);
    const c2 = await guardarPersona(s, frank, { companyId: A, nombre: "Carlos Quispe", cargo: "Jefe de mantenimiento", telefono: "+51 987 654 321", papeles: ["usa"] });
    expect(c2).toMatchObject({ ok: true, fusionado: true, value: { cargo: "Jefe de mantenimiento", papeles: ["influye", "usa"], telefono: "+51 987 654 321" } });
    expect(await s.listContacts(A)).toHaveLength(1);
    const duda = await guardarPersona(s, frank, { companyId: A, nombre: "Carlos", cargo: "llantero", papeles: ["usa"] });
    expect(duda).toMatchObject({ ok: false, error: "¿Es la misma persona que *Carlos Quispe* (Jefe de mantenimiento, +51 987 654 321)?" });
    expect(await s.listContacts(A)).toHaveLength(1);
    const otra = await guardarPersona(s, frank, { companyId: A, nombre: "Carlos", cargo: "llantero", papeles: ["usa"], mismaPersona: false });
    expect(otra).toMatchObject({ ok: true, value: { nombre: "Carlos" } });
    expect(await s.listContacts(A)).toHaveLength(2);
    const misma = await guardarPersona(s, frank, { companyId: A, nombre: "Carlos Q.", papeles: ["decide"], mismaPersona: (c1 as { value: { id: number } }).value.id, decisorPrincipal: true });
    expect(misma).toMatchObject({ ok: true, fusionado: true, value: { nombre: "Carlos Quispe", decisorPrincipal: true, papeles: ["decide", "influye", "usa"] } });
  });

  it("lugar escrito con la dirección de uno que ya está (o a menos de 100 m) completa ese; la dirección de operación no lo duplica", async () => {
    const { s, A, frank } = await world();
    await setCompanyDireccion(s, { ...frank, rol: "vendedor" }, A, "Antigua Panamericana Sur km 38");
    const r = await agregarLugar(s, frank, { companyId: A, tipo: "patio", nombre: "Base Lurín", direccion: "Antigua Panamericana Sur Kilómetro 38, Lurín", distrito: "Lurín", origen: "escrito", esCentro: true });
    expect(r).toMatchObject({ ok: true, fusionado: true, value: { tipo: "patio", nombre: "Base Lurín", esCentro: true, centroPrincipal: true, origen: "operacion", distrito: "Lurín" } });
    const gps = await agregarLugar(s, frank, { companyId: A, tipo: "otro", lat: -12.2731, lng: -76.8702, origen: "ubicacion" });
    expect(gps.ok && gps.fusionado).toBeFalsy();
    expect(gps.ok).toBe(true);
    const cerca = await agregarLugar(s, frank, { companyId: A, tipo: "otro", lat: -12.2736, lng: -76.8706, origen: "whatsapp" });
    expect(cerca).toMatchObject({ ok: true, fusionado: true });
    expect((await s.listPlaces(A)).length).toBe(2);
    // escribir otra vez la misma dirección de operación no crea otro lugar
    await setCompanyDireccion(s, { ...frank, rol: "vendedor" }, A, "Antigua Panamericana Sur km 38");
    expect((await s.listPlaces(A)).length).toBe(2);
  });

  it("migración del archivo: la dirección de operación no duplica un lugar con la misma dirección", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dup-"));
    const file = path.join(dir, "p.json");
    const s1 = new JsonPortalStore(file);
    const up = await s1.upsertCompanies([{ ruc: "20500000202", razonSocial: "OPERA SAC" }]);
    const id = up.ids["20500000202"]!;
    await s1.updateCompany(id, { direccion: "Av. Argentina 2020, Callao" });
    await s1.flush();
    // un archivo que ya tenía el lugar (sin la marca "operacion"): al cargar no se agrega otro
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    raw.places = [{ id: 1, companyId: id, tipo: "patio", nombre: null, direccion: "Avenida Argentina 2020", distrito: "Callao", referencia: null, unidades: null, lat: null, lng: null, origen: "escrito", sunatLocalId: null, esCentro: true, centroPrincipal: true, visitadoAt: null, createdBy: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }];
    fs.writeFileSync(file, JSON.stringify(raw));
    const s2 = new JsonPortalStore(file);
    expect((await s2.listPlaces(id)).map((p) => p.origen)).toEqual(["escrito"]);
  });
});

describe("Fusionar", () => {
  it("dos personas: suma papeles, cargo de la más reciente, pasa sus encuestas; los datos de la borrada quedan en la nota", async () => {
    const { s, A, frank } = await world();
    const a = await s.addContact({ companyId: A, nombre: "Carlos Quispe", cargo: "jefe de flota", telefono: "987654321", papeles: ["influye"] });
    await new Promise((r) => setTimeout(r, 5));
    const b = await s.addContact({ companyId: A, nombre: "Carlos Quispe", cargo: "Jefe de mantenimiento", telefono: "987654321", email: "cq@x.pe", papeles: ["usa"] });
    await s.setDecisorPrincipal(A, b.id);
    const sv = await s.createSurvey({ companyId: A, contactId: b.id, tokenHash: "h".repeat(64), canal: "manual", expiresAt: new Date(Date.now() + 86400_000) });
    expect(personasRepetidas(await s.listContacts(A))).toHaveLength(1);
    const r = await fusionarPersonas(s, frank, A, a.id, b.id);
    // queda el decisor principal (b), con todo lo de las dos
    expect(r).toMatchObject({ ok: true, value: { id: b.id, cargo: "Jefe de mantenimiento", email: "cq@x.pe", decisorPrincipal: true, papeles: ["decide", "influye", "usa"] } });
    expect((await s.listContacts(A)).map((c) => c.id)).toEqual([b.id]);
    expect((await s.getSurvey(sv!.id))?.contactId).toBe(b.id);
    const nota = (await s.listActivities({ companyId: A })).find((x) => (x.data as { evento?: string })?.evento === "fusion_persona");
    expect((nota?.data as { unida: { cargo: string } }).unida.cargo).toBe("jefe de flota");
  });

  it("dos lugares: queda el centro principal, se completan datos, las personas pasan al que queda", async () => {
    const { s, A, frank } = await world();
    const otro = await s.addPlace({ companyId: A, tipo: "otro", direccion: "Antigua Panamericana Sur km 38", referencia: "portón azul", origen: "operacion" });
    await s.markPlaceVisited(otro.id, new Date("2026-12-01T15:00:00Z"));
    const patio = await s.addPlace({ companyId: A, tipo: "patio", direccion: "Km 38 Panamericana", lat: -12.27, lng: -76.87, origen: "ubicacion", esCentro: true });
    const per = await s.addContact({ companyId: A, nombre: "Pedro", lugarId: otro.id });
    const r = await fusionarLugares(s, frank, A, otro.id, patio.id);
    expect(r).toMatchObject({ ok: true, value: { id: patio.id, centroPrincipal: true, referencia: "portón azul", lat: -12.27, visitadoAt: new Date("2026-12-01T15:00:00Z") } });
    expect((await s.listPlaces(A)).map((p) => p.id)).toEqual([patio.id]);
    expect((await s.getContact(per.id))?.lugarId).toBe(patio.id);
    expect(await s.getCompany(A)).toMatchObject({ centroLat: -12.27 });
    expect(lugaresRepetidos(await s.listPlaces(A))).toEqual([]);
  });

  it("otro vendedor no puede fusionar", async () => {
    const { s, A } = await world();
    const otro = await s.upsertUser({ nombre: "Otro", whatsapp: "51900000402", rol: "vendedor" });
    const a = await s.addContact({ companyId: A, nombre: "X" });
    const b = await s.addContact({ companyId: A, nombre: "X" });
    expect(await fusionarPersonas(s, otro, A, a.id, b.id)).toMatchObject({ ok: false });
    expect(await marcarCentroPrincipal(s, otro, 999)).toMatchObject({ ok: false });
  });
});
