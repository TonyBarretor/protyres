/**
 * Corrida U — el sector del cliente en el reparto, conectado a la parte "sector": confirmado > sugerido; "Sin
 * clasificar" pasa a null (no entra al criterio ni a la explicación); nunca usa company.sector (carga/pasajeros del MTC).
 * Cambió con la fusión: antes era un puente provisional que leía la lista en varias formas; ahora usa sector/sector.ts.
 */
import { describe, expect, it } from "vitest";
import { sectorDe, sectoresConfigurados, sectorLabel } from "./sector";

describe("sector del cliente en el reparto", () => {
  it("confirmado > sugerido; sin clasificar o un id que no está en la lista: null; nunca el sector del MTC", () => {
    expect(sectorDe({ sector: "carga" } as never)).toBeNull();
    expect(sectorDe({ sectorSugerido: "mineria" })).toBe("mineria");
    expect(sectorDe({ sectorConfirmado: "construccion", sectorSugerido: "mineria" })).toBe("construccion");
    expect(sectorDe({ sectorSugerido: "no_existe" })).toBeNull();
    expect(sectorDe(null)).toBeNull();
  });

  it("opciones del criterio: la lista configurada, sin «Sin clasificar»", () => {
    const opts = sectoresConfigurados();
    expect(opts.map((o) => o.id)).toContain("mineria");
    expect(opts.map((o) => o.id)).not.toContain("sin_clasificar");
    expect(sectorLabel(opts, "mineria")).toBe("Minería");
  });
});
