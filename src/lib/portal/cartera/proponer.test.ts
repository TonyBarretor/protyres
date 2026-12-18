/**
 * Corrida U, sección 5.2 — "Proponer cartera" (puro): solo empresas sin dueño; prioriza el porcentaje de Match Venta y el
 * tamaño de flota; agrupa por zona; reparte sectores; no supera la capacidad; excluye las de baja o no habidas en
 * SUNAT; una línea de explicación por empresa.
 */
import { describe, expect, it } from "vitest";
import { defaultCarteraConfig } from "./config";
import { criteriosDesde, proponerCartera, type Candidata } from "./proponer";

const cfg = defaultCarteraConfig();
let seq = 0;
function cand(p: Partial<Candidata> = {}): Candidata {
  seq++;
  return {
    companyId: seq,
    razonSocial: `EMPRESA ${String(seq).padStart(2, "0")}`,
    ruc: `20${String(seq).padStart(9, "0")}`,
    ownerUserId: null,
    unidades: 20,
    matchPct: null,
    departamento: "LIMA",
    provincia: "LIMA",
    distrito: "ATE",
    sector: null,
    tipoCliente: "flota",
    sunat: { estado: "ACTIVO", condicion: "HABIDO" },
    ...p,
  };
}
const opts = (over: Partial<Parameters<typeof proponerCartera>[2]> = {}) => ({ capacidadRestante: 20, maxPorReparto: cfg.maxPorReparto, excluirSunat: cfg.excluirSunat, ...over });
const names = (r: ReturnType<typeof proponerCartera>) => r.items.map((i) => i.razonSocial);

describe("proponerCartera", () => {
  it("solo sin dueño; primero el Match y luego la flota; con su explicación de una línea", () => {
    const a = cand({ razonSocial: "ALTA", matchPct: 82, unidades: 166, sector: "construccion" });
    const b = cand({ razonSocial: "MEDIA", matchPct: 60, unidades: 400 });
    const c = cand({ razonSocial: "SIN MATCH GRANDE", matchPct: null, unidades: 900 });
    const d = cand({ razonSocial: "AJENA", matchPct: 99, ownerUserId: 3 });
    const r = proponerCartera([c, b, a, d], criteriosDesde({ cantidad: 10 }), opts({ sectorLabel: (s) => (s === "construccion" ? "Construcción" : s) }));
    expect(names(r)).toEqual(["ALTA", "MEDIA", "SIN MATCH GRANDE"]);
    expect(r.items[0].explicacion).toBe("Match 82 % · 166 unidades · Ate · Construcción");
    expect(r.items[2].explicacion).toBe("Sin match con el stock · 900 unidades · Ate");
    expect(r.descartadas.conDueno).toBe(1);
  });

  it("excluye las de baja o no habidas en SUNAT (y dice cuántas)", () => {
    const r = proponerCartera(
      [cand({ razonSocial: "BAJA", sunat: { estado: "BAJA DE OFICIO", condicion: "HABIDO" } }), cand({ razonSocial: "NO HABIDA", sunat: { estado: "ACTIVO", condicion: "NO HABIDO" } }), cand({ razonSocial: "BUENA" }), cand({ razonSocial: "SIN SUNAT", sunat: null })],
      criteriosDesde({ cantidad: 10 }),
      opts(),
    );
    expect(names(r).sort()).toEqual(["BUENA", "SIN SUNAT"]);
    expect(r.descartadas.sunat).toBe(2);
  });

  it("no supera la capacidad que le queda al vendedor ni el máximo por reparto, y explica el tope", () => {
    const list = Array.from({ length: 12 }, (_, i) => cand({ matchPct: 90 - i }));
    const r = proponerCartera(list, criteriosDesde({ cantidad: 12 }), opts({ capacidadRestante: 5 }));
    expect(r.items).toHaveLength(5);
    expect(r.motivoTope).toBe("Le quedan 5 de capacidad: propongo 5 de las 12 que pediste.");
    expect(r.alternativas.length).toBeGreaterThan(0);
    const m = proponerCartera(list, criteriosDesde({ cantidad: 12 }), opts({ maxPorReparto: 4 }));
    expect(m.items).toHaveLength(4);
    expect(m.motivoTope).toBe("Se proponen hasta 4 empresas por reparto.");
    const sin = proponerCartera(list, criteriosDesde({ cantidad: 3 }), opts({ capacidadRestante: 0 }));
    expect(sin.items).toEqual([]);
    expect(sin.motivoTope).toBe("No le queda capacidad: sube su tope o libera empresas.");
  });

  it("criterios: zona (departamento), tamaño mínimo de flota, tipo de cliente y sector", () => {
    const list = [
      cand({ razonSocial: "AREQUIPA", departamento: "AREQUIPA", provincia: "AREQUIPA", distrito: "CERRO COLORADO", unidades: 50 }),
      cand({ razonSocial: "CHICA", unidades: 5 }),
      cand({ razonSocial: "REVENDEDOR", tipoCliente: "revendedor", unidades: 50 }),
      cand({ razonSocial: "MINERA", sector: "mineria", unidades: 50 }),
      cand({ razonSocial: "LIMA OK", unidades: 50 }),
    ];
    expect(names(proponerCartera(list, criteriosDesde({ cantidad: 10, departamentos: ["Arequipa"] }), opts()))).toEqual(["AREQUIPA"]);
    expect(names(proponerCartera(list, criteriosDesde({ cantidad: 10, flotaMin: 10, departamentos: ["LIMA"], tiposCliente: ["flota"] }), opts())).sort()).toEqual(["LIMA OK", "MINERA"]);
    expect(names(proponerCartera(list, criteriosDesde({ cantidad: 10, sectores: ["mineria"] }), opts()))).toEqual(["MINERA"]);
  });

  it("con varios sectores los reparte por turnos (no se lleva todo el primero)", () => {
    const list = [
      ...Array.from({ length: 5 }, (_, i) => cand({ razonSocial: `MIN ${i}`, sector: "mineria", matchPct: 90 - i })),
      ...Array.from({ length: 5 }, (_, i) => cand({ razonSocial: `CON ${i}`, sector: "construccion", matchPct: 50 - i })),
    ];
    const r = proponerCartera(list, criteriosDesde({ cantidad: 4, sectores: ["mineria", "construccion"] }), opts());
    expect(r.items.map((i) => i.sector).sort()).toEqual(["construccion", "construccion", "mineria", "mineria"]);
  });

  it("agrupa por zona para que las visitas queden cerca: las de un mismo distrito juntas, la zona de la mejor primero", () => {
    const list = [
      cand({ razonSocial: "ATE 1", distrito: "ATE", matchPct: 90 }),
      cand({ razonSocial: "SURCO 1", distrito: "SANTIAGO DE SURCO", matchPct: 85 }),
      cand({ razonSocial: "ATE 2", distrito: "ATE", matchPct: 80 }),
      cand({ razonSocial: "SURCO 2", distrito: "SANTIAGO DE SURCO", matchPct: 75 }),
    ];
    const r = proponerCartera(list, criteriosDesde({ cantidad: 4 }), opts());
    expect(names(r)).toEqual(["ATE 1", "ATE 2", "SURCO 1", "SURCO 2"]);
    expect(r.items.map((i) => i.zona)).toEqual(["Ate, Lima", "Ate, Lima", "Santiago De Surco, Lima", "Santiago De Surco, Lima"]);
  });

  it("criteriosDesde limpia lo que llega del formulario", () => {
    expect(criteriosDesde({ cantidad: -3, departamentos: [" lima ", ""], flotaMin: Number.NaN })).toEqual({ cantidad: 1, departamentos: ["LIMA"], sectores: [], flotaMin: null, tiposCliente: [] });
  });
});
