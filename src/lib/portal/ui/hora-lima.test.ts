/**
 * Corrida U (agendar) — la hora del portal es la de Lima; si el teléfono está en otra zona (el administrador en
 * California), al lado va la equivalencia local: "15:00 Lima · 12:00 tu hora". Los datos se siguen guardando en Lima.
 */
import { describe, expect, it } from "vitest";
import { equivalenciaLocal, textoEquivalencia, zonaDistintaDeLima } from "./hora-lima";

describe("equivalenciaLocal", () => {
  it("California (UTC−8 en diciembre): 15:00 Lima son las 12:00", () => {
    expect(equivalenciaLocal("2026-12-17", "15:00", "America/Los_Angeles")).toEqual({ hora: "12:00", dia: 0 });
    expect(textoEquivalencia("15:00", equivalenciaLocal("2026-12-17", "15:00", "America/Los_Angeles"))).toBe("15:00 Lima · 12:00 tu hora");
  });

  it("en Lima o en una zona con la misma hora (Bogotá): sin equivalencia", () => {
    expect(equivalenciaLocal("2026-12-17", "15:00", "America/Lima")).toBeNull();
    expect(equivalenciaLocal("2026-12-17", "15:00", "America/Bogota")).toBeNull();
    expect(textoEquivalencia("15:00", null)).toBe("15:00");
  });

  it("cuando cambia el día lo dice", () => {
    expect(equivalenciaLocal("2026-12-17", "21:00", "Europe/Madrid")).toEqual({ hora: "03:00", dia: 1 });
    expect(textoEquivalencia("21:00", { hora: "03:00", dia: 1 })).toBe("21:00 Lima · 03:00 tu hora (día siguiente)");
    expect(equivalenciaLocal("2026-12-17", "01:00", "America/Los_Angeles")).toEqual({ hora: "22:00", dia: -1 });
    expect(textoEquivalencia("01:00", { hora: "22:00", dia: -1 })).toBe("01:00 Lima · 22:00 tu hora (día anterior)");
  });

  it("datos inválidos o zona desconocida: sin equivalencia (nunca rompe la pantalla)", () => {
    expect(equivalenciaLocal("2026-12-17", "", "America/Los_Angeles")).toBeNull();
    expect(equivalenciaLocal("17/12", "15:00", "America/Los_Angeles")).toBeNull();
    expect(equivalenciaLocal("2026-12-17", "15:00", "Marte/Olympus")).toBeNull();
    expect(equivalenciaLocal("2026-12-17", "15:00", null)).toBeNull();
  });

  it("zonaDistintaDeLima: compara la hora en ese día, no el nombre de la zona", () => {
    const now = new Date("2026-12-17T20:25:00Z");
    expect(zonaDistintaDeLima("America/Los_Angeles", now)).toBe(true);
    expect(zonaDistintaDeLima("America/Lima", now)).toBe(false);
    expect(zonaDistintaDeLima("America/Bogota", now)).toBe(false);
    expect(zonaDistintaDeLima(null, now)).toBe(false);
  });
});
