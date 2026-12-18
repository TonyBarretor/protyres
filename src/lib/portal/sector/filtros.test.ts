/**
 * Corrida U (4) — filtro por sector del cliente en Prospectos (?rubro=) y Match Venta (?rubro=): de la dirección al
 * filtro y de vuelta, al store (CompanySearch.sectorNegocio) y sobre las filas de Match (confirmado, si no el sugerido;
 * sin empresa = sin clasificar). El ?sector= de siempre (carga / pasajeros / mixto) no cambia.
 */
import { describe, expect, it } from "vitest";
import { applyFilters, matchFiltersQuery, parseMatchFilters } from "../match/read";
import type { MatchResultSummary } from "../store/types";
import { filtersQuery, hasActiveFilters, parseProspectFilters, toCompanySearch } from "../ui/filters";

describe("Prospectos", () => {
  it("?rubro= de la lista (o sin_clasificar) va al store; uno inventado se ignora; ?sector= sigue siendo carga/pasajeros", () => {
    const f = parseProspectFilters({ rubro: "mineria", sector: "carga" });
    expect(f).toMatchObject({ sectorNegocio: "mineria", sector: "carga" });
    expect(toCompanySearch(f)).toMatchObject({ sectorNegocio: ["mineria"], sector: ["carga"] });
    expect(filtersQuery(f)).toContain("rubro=mineria");
    expect(hasActiveFilters(parseProspectFilters({ rubro: "sin_clasificar" }))).toBe(true);
    expect(parseProspectFilters({ rubro: "pesca" }).sectorNegocio).toBeUndefined();
    expect(toCompanySearch(parseProspectFilters({})).sectorNegocio).toBeUndefined();
  });
});

describe("Match Venta", () => {
  const row = (id: number, o: Partial<MatchResultSummary>): MatchResultSummary => ({
    id,
    productCode: "P0200",
    medida: "295/80R22.5",
    companyId: id,
    ruc: `2099930000${id}`,
    razonSocial: `EMPRESA ${id}`,
    tipo: "directo",
    pct: 80,
    llantasMedida: 40,
    unidadesMedida: 4,
    podriaLlevar: 10,
    yaCompro: false,
    excluida: null,
    ownerUserId: null,
    esCliente: false,
    credito: null,
    sector: "carga",
    departamento: "LIMA",
    provincia: "LIMA",
    distrito: null,
    direccion: null,
    unidades: 20,
    lastActivityAt: null,
    ...o,
  });

  it("?rubro= ida y vuelta; filtra por el confirmado, si no el sugerido", () => {
    const f = parseMatchFilters({ rubro: "construccion" });
    expect(f.sectorNegocio).toBe("construccion");
    expect(matchFiltersQuery(f)).toBe("rubro=construccion");
    expect(parseMatchFilters({ rubro: "inventado" }).sectorNegocio).toBeUndefined();
    const rows = [
      row(1, { sectorSugerido: "construccion" }),
      row(2, { sectorSugerido: "construccion", sectorConfirmado: "mineria" }),
      row(3, { sectorConfirmado: "construccion" }),
      row(4, {}),
      row(5, { companyId: null }),
    ];
    const viewer = { id: 9, rol: "supervisor" as const };
    const cfg = { cortesFlota: [10, 30, 100], minPctLista: 30 };
    expect(applyFilters(rows, f, viewer, cfg).map((r) => r.id)).toEqual([1, 3]);
    expect(applyFilters(rows, { sectorNegocio: "sin_clasificar" }, viewer, cfg).map((r) => r.id)).toEqual([4, 5]);
    expect(applyFilters(rows, {}, viewer, cfg)).toHaveLength(5);
  });
});
