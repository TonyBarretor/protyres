import { beforeEach, describe, expect, it } from "vitest";
import { invalidateVersioned } from "../cache/versioned";
import type { MatchResultQuery, MatchResultSummary } from "../store/types";
import { matchSummaries } from "./summaries-cache";

const row = (id: number, productCode: string, companyId: number | null, tipo: MatchResultSummary["tipo"], pct: number | null, yaCompro = false) =>
  ({ id, productCode, companyId, tipo, pct, yaCompro }) as MatchResultSummary;

const ROWS = [row(1, "P1", 10, "directo", 80), row(2, "P2", 10, "migracion", 20), row(3, "P1", 11, "directo", 10, true), row(4, "P3", null, "solo_ventas", null), row(5, "P2", 12, "directo", 50)];

function fake() {
  const s = {
    version: "v1",
    loads: 0,
    async matchVersion() {
      return s.version;
    },
    async listMatchSummaries(q: MatchResultQuery = {}) {
      s.loads++;
      return ROWS.filter(
        (r) =>
          (!q.productCodes || q.productCodes.includes(r.productCode)) &&
          (!q.companyIds || (r.companyId !== null && q.companyIds.includes(r.companyId))) &&
          (!q.tipos || q.tipos.includes(r.tipo)) &&
          (!q.ids || q.ids.includes(r.id)) &&
          (q.minPct === undefined || r.pct === null || r.pct >= q.minPct || r.yaCompro),
      );
    },
  };
  return s;
}

describe("matchSummaries (corrida R: resultados de Match en memoria, validados por versión)", () => {
  beforeEach(() => invalidateVersioned());

  it("filtra igual que la consulta y lee la base una sola vez mientras la versión no cambie", async () => {
    const s = fake();
    const qs: MatchResultQuery[] = [{}, { productCodes: ["p1"] }, { tipos: ["directo", "migracion"], minPct: 30 }, { companyIds: [10, 12] }, { ids: [2, 4] }, { productCodes: ["P1", "P2"], minPct: 30 }];
    for (const q of qs) {
      const esperado = (await fake().listMatchSummaries({ ...q, productCodes: q.productCodes?.map((c) => c.toUpperCase()) })).map((r) => r.id);
      expect((await matchSummaries(s, q)).map((r) => r.id)).toEqual(esperado);
    }
    expect(s.loads).toBe(1);
  });

  it("con otra versión (un recálculo, una empresa asignada) vuelve a leer", async () => {
    const s = fake();
    await matchSummaries(s);
    s.version = "v2";
    await matchSummaries(s);
    expect(s.loads).toBe(2);
  });

  it("un store sin versión lee directo", async () => {
    const s = fake();
    const sinVersion = { listMatchSummaries: s.listMatchSummaries };
    await matchSummaries(sinVersion, { productCodes: ["P1"] });
    await matchSummaries(sinVersion, { productCodes: ["P1"] });
    expect(s.loads).toBe(2);
  });
});
