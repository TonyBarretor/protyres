/**
 * Corrida U (4) — sector del cliente: reglas del sugerido (sondeo > razón social > clase del padrón > sector del padrón),
 * "Sin clasificar" sin evidencia, el confirmado manda, la lista de config/portal.json y lo escrito o dictado.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PortalConfigSchema } from "../config";
import { SectorSchema } from "./config";
import { palabraSector, parseSector, SIN_CLASIFICAR, sectorDe, sectorOpciones, sondeoParaSector, sugerirSector } from "./sector";

const cfg = SectorSchema.parse({});

describe("config del sector", () => {
  it("config/portal.json trae la lista inicial y las mismas reglas que los valores por defecto", () => {
    const file = PortalConfigSchema.parse(JSON.parse(fs.readFileSync(path.join(process.cwd(), "config/portal.json"), "utf8"))).sector;
    expect(file.lista.map((s) => s.label)).toEqual([
      "Cisterna / combustibles",
      "Minería",
      "Construcción",
      "Avícola",
      "Agroindustria",
      "Carga general",
      "Pasajeros",
      "Courier y distribución",
      "Residuos y servicios",
      "Otro",
    ]);
    expect(file.reglas).toEqual(cfg.reglas);
    expect(file.lista).toEqual(cfg.lista);
  });

  it("las opciones terminan en Sin clasificar", () => {
    expect(sectorOpciones(cfg).at(-1)).toEqual({ id: SIN_CLASIFICAR, label: "Sin clasificar" });
  });
});

describe("sugerirSector", () => {
  it("sin evidencia queda sin sector (no adivina: un camión no dice de qué rubro es)", () => {
    expect(sugerirSector({ razonSocial: "INVERSIONES PEREZ S.A.C.", sector: "carga", clases: { CAMION: 10, REMOLCADOR: 4 } }, cfg)).toEqual({ sector: null, motivo: null, regla: null });
  });

  it("palabras de la razón social, sin tildes ni mayúsculas; el inicio de la palabra", () => {
    expect(sugerirSector({ razonSocial: "MINERA LOS ANDES S.A." }, cfg)).toMatchObject({ sector: "mineria", motivo: "la razón social dice «MINERA»", regla: "razon_social" });
    expect(sugerirSector({ razonSocial: "Constructora e Inversiones Sol" }, cfg).sector).toBe("construccion");
    expect(sugerirSector({ razonSocial: "CONSTRUCCIONES Y SERVICIOS ABC" }, cfg).sector).toBe("construccion");
    expect(sugerirSector({ razonSocial: "AVÍCOLA SAN FERNANDO" }, cfg).sector).toBe("avicola");
    expect(sugerirSector({ razonSocial: "AGROINDUSTRIAS DEL NORTE" }, cfg).sector).toBe("agroindustria");
    expect(sugerirSector({ razonSocial: "TRANSPORTES Y COMBUSTIBLES DEL SUR" }, cfg).sector).toBe("cisterna");
    expect(sugerirSector({ razonSocial: "TURISMO CIVA" }, cfg).sector).toBe("pasajeros");
    expect(sugerirSector({ razonSocial: "TRANSPORTES CARGO PERU" }, cfg).sector).toBe("carga_general");
  });

  it("las palabras cortas van enteras: 'gas' no toma GASTON", () => {
    expect(palabraSector("TRANSPORTES GASTON E.I.R.L.", ["gas"])).toBeNull();
    expect(palabraSector("DISTRIBUIDORA DE GAS LIMA", ["gas"])).toBe("GAS");
    expect(palabraSector("EMPRESA DE TRANSPORTE DE PERSONAL SUR", ["transporte de personal"])).toBe("transporte de personal");
  });

  it("el orden de la config decide: minería antes que carga general", () => {
    expect(sugerirSector({ razonSocial: "CARGA MINERA DEL CENTRO" }, cfg).sector).toBe("mineria");
  });

  it("la clase del padrón: ómnibus desde el 50 % de la flota", () => {
    const s = sugerirSector({ razonSocial: "EMPRESA ZETA S.A.C.", sector: "carga", clases: { OMNIBUS: 6, CAMION: 4 } }, cfg);
    expect(s).toEqual({ sector: "pasajeros", motivo: "60 % de su flota en el padrón MTC es omnibus", regla: "clases" });
    expect(sugerirSector({ razonSocial: "EMPRESA ZETA S.A.C.", sector: "carga", clases: { OMNIBUS: 4, CAMION: 6 } }, cfg).sector).toBeNull();
  });

  it("la carrocería en la clase (cisterna, volquete) desde el 30 %", () => {
    expect(sugerirSector({ razonSocial: "EMPRESA UNO", clases: { "SEMIRREMOLQUE CISTERNA": 3, REMOLCADOR: 7 } }, cfg).sector).toBe("cisterna");
    expect(sugerirSector({ razonSocial: "EMPRESA UNO", clases: { "CAMION VOLQUETE": 2, CAMION: 8 } }, cfg).sector).toBeNull();
  });

  it("el padrón de pasajeros sugiere Pasajeros si nada más lo dice", () => {
    expect(sugerirSector({ razonSocial: "EMPRESA DOS", sector: "pasajeros" }, cfg)).toMatchObject({ sector: "pasajeros", regla: "padron" });
    expect(sugerirSector({ razonSocial: "EMPRESA DOS", sector: "mixto" }, cfg).sector).toBeNull();
  });

  it("el sondeo manda sobre la razón social", () => {
    const s = sugerirSector({ razonSocial: "TRANSPORTES CARGO PERU", sondeo: [{ clave: "servicio", opciones: ["Mina"] }] }, cfg);
    expect(s).toEqual({ sector: "mineria", motivo: "en el sondeo dijeron «Mina»", regla: "sondeo" });
    // una opción del sondeo sin regla (Puerto) no es evidencia
    expect(sugerirSector({ razonSocial: "EMPRESA TRES", sondeo: [{ clave: "servicio", opciones: ["Puerto"] }] }, cfg).sector).toBeNull();
  });

  it("una regla que apunta a un sector que no está en la lista no cuenta", () => {
    const c = SectorSchema.parse({ lista: [{ id: "otro", label: "Otro" }], reglas: { razonSocial: [{ sector: "mineria", palabras: ["miner"] }] } });
    expect(sugerirSector({ razonSocial: "MINERA X" }, c).sector).toBeNull();
  });

  it("sondeoParaSector toma las respuestas de opción con la clave de su pregunta", () => {
    const preguntas = new Map([
      [1, { clave: "servicio" }],
      [2, { clave: "operacion" }],
    ]);
    expect(
      sondeoParaSector(
        [
          { preguntaId: 1, valor: { tipo: "opcion", opcion: "Construcción" } },
          { preguntaId: 2, valor: { tipo: "texto", texto: "x" } },
        ],
        preguntas,
      ),
    ).toEqual([{ clave: "servicio", opciones: ["Construcción"] }]);
  });
});

describe("sectorDe", () => {
  it("el confirmado manda; si no, el sugerido con su motivo; si no, Sin clasificar", () => {
    expect(sectorDe({ sectorConfirmado: "mineria", sectorSugerido: "carga_general" }, cfg)).toEqual({ id: "mineria", label: "Minería", sugerido: false, motivo: null });
    expect(sectorDe({ sectorSugerido: "carga_general", sectorSugeridoMotivo: "la razón social dice «CARGO»" }, cfg)).toEqual({ id: "carga_general", label: "Carga general", sugerido: true, motivo: "la razón social dice «CARGO»" });
    expect(sectorDe({}, cfg)).toEqual({ id: SIN_CLASIFICAR, label: "Sin clasificar", sugerido: true, motivo: null });
    expect(sectorDe(null, cfg).id).toBe(SIN_CLASIFICAR);
  });

  it("un id que ya no está en la lista se ve como Sin clasificar (el dato no se toca)", () => {
    expect(sectorDe({ sectorConfirmado: "pesca" }, cfg).id).toBe(SIN_CLASIFICAR);
  });
});

describe("parseSector", () => {
  it("por id, etiqueta, parte de la etiqueta o alias, sin tildes", () => {
    expect(parseSector("minería", cfg)).toBe("mineria");
    expect(parseSector("Mineria", cfg)).toBe("mineria");
    expect(parseSector("mina", cfg)).toBe("mineria");
    expect(parseSector("carga general", cfg)).toBe("carga_general");
    expect(parseSector("combustibles", cfg)).toBe("cisterna");
    expect(parseSector("Cisterna / combustibles", cfg)).toBe("cisterna");
    expect(parseSector("courier", cfg)).toBe("courier");
    expect(parseSector("distribución", cfg)).toBe("courier");
    expect(parseSector("residuos", cfg)).toBe("residuos");
    expect(parseSector("otro", cfg)).toBe("otro");
    expect(parseSector("sin clasificar", cfg)).toBe(SIN_CLASIFICAR);
  });

  it("lo que Deepgram oye parecido (comparación aproximada), sin inventar", () => {
    expect(parseSector("minerías", cfg)).toBe("mineria");
    expect(parseSector("construcion", cfg)).toBe("construccion");
    expect(parseSector("abicola", cfg)).toBe("avicola");
    expect(parseSector("panadería", cfg)).toBeNull();
    // el final del nombre de una empresa no se vuelve un sector por parecido
    expect(parseSector("bus", cfg)).toBeNull();
    expect(parseSector("cargo", cfg)).toBeNull();
    expect(parseSector("bus carga general", cfg)).toBeNull();
    expect(parseSector("", cfg)).toBeNull();
  });
});
