/** Corrida U — lectura del sector del cliente mientras la parte "sector" no esté conectada (no usa company.sector del MTC). */
import { describe, expect, it } from "vitest";
import { sectorDe, sectoresConfigurados, sectorLabel } from "./sector";

describe("sector del cliente (puente con la parte sector)", () => {
  it("lee sectorCliente / confirmado / sugerido y nunca el sector del MTC", () => {
    expect(sectorDe({ sector: "carga" })).toBeNull();
    expect(sectorDe({ sector: "carga", sectorSugerido: "mineria" })).toBe("mineria");
    expect(sectorDe({ sectorConfirmado: "construccion", sectorSugerido: "mineria" })).toBe("construccion");
  });

  it("la lista de config/portal.json en sus formas posibles", () => {
    expect(sectoresConfigurados(undefined)).toEqual([]);
    expect(sectoresConfigurados(["Minería", "Cisterna / combustibles"])).toEqual([
      { id: "mineria", label: "Minería" },
      { id: "cisterna_combustibles", label: "Cisterna / combustibles" },
    ]);
    const opts = sectoresConfigurados({ lista: [{ id: "avicola", etiqueta: "Avícola" }] });
    expect(opts).toEqual([{ id: "avicola", label: "Avícola" }]);
    expect(sectorLabel(opts, "avicola")).toBe("Avícola");
    expect(sectorLabel(opts, "otro")).toBe("otro");
  });
});
