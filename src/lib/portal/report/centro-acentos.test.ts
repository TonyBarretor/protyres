/**
 * Corrida P — guion de Frank con el modelo real: el vendedor dijo «Lurín» y el modelo devolvió la dirección «Antigua
 * Panamericana Sur km 38, Lurin» (sin tilde). Lo que se guarda toma la escritura del texto dicho.
 */
import { describe, expect, it } from "vitest";
import { validarLugar } from "./centro";

const TEXTO = "Fui a la oficina de ZBUSS; las unidades están en Lurín, en la antigua Panamericana Sur kilómetro 38, y las llantas las ve el llantero, Pedro";

describe("lugar propuesto por el modelo", () => {
  it("conserva las tildes de lo dicho aunque el modelo las quite", () => {
    expect(validarLugar({ tipo: "patio", direccion: "Antigua Panamericana Sur km 38, Lurin", distrito: "Lurin", esCentro: true }, TEXTO)).toMatchObject({
      direccion: "Antigua Panamericana Sur km 38, Lurín",
      distrito: "Lurín",
    });
  });
});
