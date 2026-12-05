/** Corrida P — UI de la ficha (puro): "Estoy aquí" con permiso concedido y negado, Cómo llegar, formularios y a quién llamar; lo propuesto del sondeo. */
import { describe, expect, it } from "vitest";
import { propuestasSondeo } from "../sondeo/propuestas";
import type { Contact, FleetGroup, Sale, SondeoPregunta } from "../store/types";
import { contactoPrincipal, direccionConCentro, lugarMapa, parseLugarForm, parsePersonaForm, parsePreguntaForm, parseRespuestaForm } from "./centro";
import { geoResultado } from "./geo";

const form = (o: Record<string, string | string[]>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) for (const x of Array.isArray(v) ? v : [v]) f.append(k, x);
  return f;
};

describe("«Estoy aquí»", () => {
  it("permiso concedido: coordenadas redondeadas y el mensaje con la precisión", () => {
    expect(geoResultado({ ok: true, lat: -12.0464123456, lng: -77.0427987654, precision: 18.4 })).toEqual({ lat: -12.046412, lng: -77.042799, estado: "ok", mensaje: "Ubicación tomada (±18 m). Se guarda con el lugar." });
  });
  it("permiso negado, falla o sin soporte: sin coordenadas y dice que se guarda igual con la dirección", () => {
    const negado = geoResultado({ ok: false, code: 1 });
    expect(negado).toMatchObject({ lat: null, lng: null, estado: "negado" });
    expect(negado.mensaje).toContain("escribe la dirección y guarda el lugar");
    expect(geoResultado({ ok: false, code: 3 })).toMatchObject({ estado: "falla", lat: null });
    expect(geoResultado({ ok: false, code: "sin_soporte" })).toMatchObject({ estado: "sin_soporte", lat: null });
    expect(geoResultado({ ok: true, lat: 200, lng: 0 })).toMatchObject({ estado: "falla", lat: null });
  });
  it("el formulario del lugar sirve con la dirección escrita aunque no haya ubicación, y con solo la ubicación", () => {
    expect(parseLugarForm(form({ tipo: "patio", direccion: "Km 38 Panamericana Sur", lat: "", lng: "" }))).toMatchObject({ ok: true, data: { lat: null, lng: null, direccion: "Km 38 Panamericana Sur" } });
    expect(parseLugarForm(form({ tipo: "patio", lat: "-12.2", lng: "-76.9" }))).toMatchObject({ ok: true, data: { lat: -12.2, lng: -76.9, direccion: null } });
    expect(parseLugarForm(form({ tipo: "patio" }))).toEqual({ ok: false, error: "Escribe la dirección o el distrito, o usa «Estoy aquí»." });
    expect(parseLugarForm(form({ tipo: "nave", direccion: "x" }))).toMatchObject({ ok: false });
    expect(parseLugarForm(form({ tipo: "patio", direccion: "x", unidades: "abc" }))).toMatchObject({ ok: false });
  });
});

describe("Cómo llegar del lugar", () => {
  it("con coordenadas va al punto exacto; sin ellas, a la dirección", () => {
    expect(lugarMapa({ lat: -12.25, lng: -76.9, direccion: "Km 38", distrito: "Lurín" })).toEqual({ url: "https://www.google.com/maps/search/?api=1&query=-12.25,-76.9", exacto: true });
    expect(lugarMapa({ lat: null, lng: null, direccion: "Av. Uno 1", distrito: "Ate" })).toEqual({ url: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent("Av. Uno 1, Ate, Perú")}`, exacto: false });
    expect(lugarMapa({ lat: null, lng: null, direccion: null, distrito: null })).toBeNull();
  });
  it("la línea de dirección de la ficha usa el centro principal y deja la fiscal aparte", () => {
    const d = { texto: "Jr. Fiscal 1", fuente: "fiscal" as const, nota: "Según SUNAT", mapa: { url: "x", aproximada: false }, fiscal: null, hayFiscal: true, aviso: null, sinDireccion: null, anexos: 0, razonSunat: null };
    const centro = { id: 1, companyId: 1, tipo: "patio" as const, nombre: "Base Lurín", direccion: null, distrito: "Lurín", referencia: null, unidades: null, lat: -12.3, lng: -76.8, origen: "ubicacion" as const, sunatLocalId: null, esCentro: true, centroPrincipal: true, visitadoAt: null, createdBy: null, createdAt: new Date(), updatedAt: new Date() };
    const out = direccionConCentro(d, centro, { direccion: "Jr. Fiscal 1", fecha: "2026-11-23" });
    expect(out).toMatchObject({ texto: "Lurín", nota: "Centro de compra principal (Patio · Base Lurín)", mapa: { url: "https://www.google.com/maps/search/?api=1&query=-12.3,-76.8" }, fiscal: { texto: "Jr. Fiscal 1", segun: "Según SUNAT al 23/11/2026" } });
    expect(direccionConCentro(d, null, null)).toBe(d);
  });
});

describe("personas", () => {
  const p = (id: number, over: Partial<Contact>): Contact => ({ id, companyId: 1, nombre: `P${id}`, cargo: null, telefono: null, email: null, notas: null, papeles: [], decisorPrincipal: false, createdBy: null, createdAt: new Date(), updatedAt: new Date(), ...over });
  it("Llamar y WhatsApp van al decisor principal; si no, a quien decide, luego a quien compra, luego al primero con celular", () => {
    const base = [p(1, { telefono: "987654321" }), p(2, { telefono: "912345678", papeles: ["compra"] }), p(3, { telefono: "998877665", papeles: ["decide"] })];
    expect(contactoPrincipal(base)).toMatchObject({ persona: { id: 3 }, motivo: "decide la compra", wa: "https://wa.me/51998877665" });
    expect(contactoPrincipal([...base, p(4, { telefono: "955555555", decisorPrincipal: true })])).toMatchObject({ persona: { id: 4 }, motivo: "decisor principal" });
    expect(contactoPrincipal([p(5, { decisorPrincipal: true }), base[1]])).toMatchObject({ persona: { id: 2 }, motivo: "compra" });
    expect(contactoPrincipal([p(6, {})])).toBeNull();
  });
  it("formulario de persona: papeles (varios), lugar y decisor", () => {
    expect(parsePersonaForm(form({ nombre: " Carlos ", telefono: "987 654 321", papel: ["usa", "decide"], lugarId: "7", decisor: "1" }))).toEqual({
      ok: true,
      data: { nombre: "Carlos", cargo: null, telefono: "987654321", email: null, notas: null, lugarId: 7, papeles: ["decide", "usa"], decisorPrincipal: true },
    });
    expect(parsePersonaForm(form({ nombre: "" }))).toMatchObject({ ok: false });
    expect(parsePersonaForm(form({ nombre: "X", email: "malo" }))).toEqual({ ok: false, error: "Correo inválido." });
  });
});

describe("formularios del sondeo y del editor", () => {
  const q = (tipo: SondeoPregunta["tipo"], detalle: string | null = null) => ({ tipo, texto: "P", detalle });
  it("arma el valor según el tipo", () => {
    expect(parseRespuestaForm(q("numero"), form({ numero: "40", periodo: "mes" }))).toEqual({ ok: true, valor: { tipo: "numero", numero: 40, periodo: "mes", detalle: null } });
    expect(parseRespuestaForm(q("si_no", "¿Con quién?"), form({ si: "1", detalle: "Reencauchadora X, 2 veces" }))).toEqual({ ok: true, valor: { tipo: "si_no", si: true, detalle: "Reencauchadora X, 2 veces" } });
    expect(parseRespuestaForm(q("opciones"), form({ opciones: ["Correo", "WhatsApp"] }))).toEqual({ ok: true, valor: { tipo: "opciones", opciones: ["Correo", "WhatsApp"], detalle: null } });
    expect(parseRespuestaForm(q("medida"), form({ medida_0: "12r22.5", unidades_0: "20", medida_1: "", medida_2: "295/80R22.5" }))).toEqual({
      ok: true,
      valor: {
        tipo: "medida",
        medidas: [
          { medida: "12r22.5", unidades: 20 },
          { medida: "295/80R22.5", unidades: null },
        ],
      },
    });
    expect(parseRespuestaForm(q("marca"), form({ marcas: "Aeolus, Michelin y Bridgestone" }))).toMatchObject({ ok: true, valor: { marcas: ["Aeolus", "Michelin", "Bridgestone"] } });
    expect(parseRespuestaForm(q("si_no"), form({}))).toMatchObject({ ok: false });
  });
  it("pregunta nueva: opciones una por línea (al menos dos), unidad solo en números", () => {
    expect(parsePreguntaForm(form({ juego: "revendedor", texto: "¿Tiene almacén?", tipo: "opcion", opciones: "Sí\nNo\nSí" }))).toMatchObject({ ok: true, data: { juego: "revendedor", opciones: ["Sí", "No"], unidad: null } });
    expect(parsePreguntaForm(form({ juego: "principal", texto: "x", tipo: "opcion", opciones: "Una" }))).toEqual({ ok: false, error: "Escribe al menos dos opciones (una por línea)." });
    expect(parsePreguntaForm(form({ juego: "otro", texto: "x", tipo: "texto" }))).toMatchObject({ ok: false });
  });
});

describe("lo que el sistema ya sabe (propuesto con su origen)", () => {
  const pq = (id: number, clave: string, tipo: SondeoPregunta["tipo"], opciones: string[] = []): SondeoPregunta => ({
    id,
    juego: "principal",
    clave,
    texto: clave,
    ayuda: null,
    tipo,
    opciones,
    unidad: null,
    detalle: null,
    esClave: false,
    activa: true,
    orden: id,
    updatedBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const preguntas = [pq(1, "servicio", "opcion", ["Pasajeros", "Carga", "Mina"]), pq(2, "pago", "texto"), pq(3, "medidas", "medida"), pq(4, "marcas", "marca"), pq(5, "proveedor", "texto")];
  const flota = [
    { marca: "VOLVO", clase: "BUS", unidades: 12, medidaProbable: "295/80R22.5" },
    { marca: "SCANIA", clase: "BUS", unidades: 3, medidaProbable: "12R22.5" },
  ] as FleetGroup[];
  const sale = (over: Partial<Sale>): Sale => ({ id: 1, fecha: "2026-10-01", ruc: "20111111111", razonSocial: null, medida: "11R22.5", marca: "AEOLUS", diseno: null, cantidad: 8, precioUnitario: 1000, total: null, vendedor: null, origen: null, isDemo: false, sourceRef: null, createdAt: new Date(), detalle: null, ...over });
  const det = (condVenta: string) => ({ condVenta, tipoLinea: "neumatico", cuentaUnidades: true, excluida: false, clienteFinalRuc: null }) as unknown as Sale["detalle"];

  it("tipo de servicio del padrón, pago de Odoo, medidas de la flota y compradas, marcas compradas", () => {
    const ventas = [sale({ detalle: det("Crédito 30 días") }), sale({ detalle: det("Crédito 30 días"), medida: "12R22.5", marca: "Michelin" }), sale({ detalle: det("Contado") }), sale({ ruc: "20999999999", marca: "OTRA" })];
    const m = propuestasSondeo({ ruc: "20111111111", sector: "pasajeros" }, preguntas, [], "principal", { flota, ventas });
    expect(m.get(1)).toEqual([{ valor: { tipo: "opcion", opcion: "Pasajeros", detalle: null }, origen: "Según el padrón del MTC (sector pasajeros)" }]);
    expect(m.get(2)).toEqual([{ valor: { tipo: "texto", texto: "Crédito 30 días" }, origen: "Según la condición de venta de sus facturas en Odoo (2 de 3 líneas)" }]);
    expect(m.get(3)?.map((x) => x.valor)).toEqual([
      { tipo: "medida", medidas: [{ medida: "295/80R22.5", unidades: 12 }, { medida: "12R22.5", unidades: 3 }] },
      { tipo: "medida", medidas: [{ medida: "11R22.5", unidades: null }, { medida: "12R22.5", unidades: null }] },
    ]);
    expect(m.get(3)?.[1].origen).toBe("Ya nos compró esas medidas (11R22.5: 16 llantas · 12R22.5: 8 llantas)");
    expect(m.get(4)?.[0].valor).toEqual({ tipo: "marca", marcas: ["Aeolus", "Michelin"] });
    expect(m.has(5)).toBe(false); // a quién le compran: el sistema no lo sabe
  });

  it("no propone para lo ya respondido ni lo que la pregunta no acepta", () => {
    const resp = [{ id: 1, companyId: 1, preguntaId: 3, valor: { tipo: "medida" as const, medidas: [] }, origen: "portal" as const, userId: 1, createdAt: new Date() }];
    const m = propuestasSondeo({ ruc: "20111111111", sector: "mixto" }, preguntas, resp, "principal", { flota, ventas: [] });
    expect(m.has(3)).toBe(false);
    expect(m.has(1)).toBe(false); // mixto: no hay tipo de servicio que proponer
  });
});
