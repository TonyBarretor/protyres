/**
 * Corrida R — los resultados de Match (listMatchSummaries: ~8 mil filas con la empresa, su crédito, su última actividad y
 * su SUNAT) se leían enteros en cada vista de Match, en Hoy y en la ficha: ~40 ms en la base y ~120 ms con la
 * transferencia. Ahora se guardan en memoria (cache/versioned.ts) y se validan con store.matchVersion(), que cambia con
 * cada cálculo o recálculo de una empresa y con cualquier cambio de lo que las filas traen de las empresas (dueño, tipo,
 * dirección), su crédito, su actividad o su SUNAT: nadie ve una fila vieja después de un cambio, ni el vendedor que se
 * asignó una empresa. Los filtros de la consulta se aplican aquí, en el mismo orden (por id).
 *
 * La versión se pide una vez por petición (React `cache`). Las filas son compartidas: no se modifican (applyFilters y
 * los demás solo filtran y ordenan copias del arreglo).
 */
import { cache } from "react";
import { cachedVersioned } from "../cache/versioned";
import { matchCode } from "../store/shared";
import type { MatchResultQuery, MatchResultSummary, PortalStore } from "../store/types";

type Source = Pick<PortalStore, "listMatchSummaries"> & Partial<Pick<PortalStore, "matchVersion">>;

/** Una memoria por petición: store -> su versión. */
const versiones = cache(() => new WeakMap<object, Promise<string>>());

function versionOnce(store: Source): Promise<string> {
  const m = versiones();
  let p = m.get(store);
  if (!p) m.set(store, (p = store.matchVersion!()));
  return p;
}

/** Los filtros de MatchResultQuery sobre filas ya leídas (mismo orden). */
export function filtrarSummaries(rows: MatchResultSummary[], q: MatchResultQuery): MatchResultSummary[] {
  const codes = q.productCodes ? new Set(q.productCodes.map(matchCode)) : null;
  const companies = q.companyIds ? new Set(q.companyIds) : null;
  const tipos = q.tipos ? new Set<string>(q.tipos) : null;
  const ids = q.ids ? new Set(q.ids) : null;
  return rows.filter(
    (r) =>
      (!codes || codes.has(r.productCode)) &&
      (!companies || (r.companyId !== null && companies.has(r.companyId))) &&
      (!tipos || tipos.has(r.tipo)) &&
      (!ids || ids.has(r.id)) &&
      (q.minPct === undefined || r.pct === null || r.pct >= q.minPct || r.yaCompro),
  );
}

/** Como store.listMatchSummaries(q), desde la memoria mientras la versión no cambie. */
export async function matchSummaries(store: Source, q: MatchResultQuery = {}): Promise<MatchResultSummary[]> {
  // un store sin versión (dobles de prueba): directo a la base
  if (typeof store.matchVersion !== "function") return store.listMatchSummaries(q);
  const all = await cachedVersioned({ name: "match-summaries", version: () => versionOnce(store), load: () => store.listMatchSummaries({}) });
  return filtrarSummaries(all, q);
}
