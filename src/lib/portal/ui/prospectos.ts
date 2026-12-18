/**
 * Carga de "Prospectos" (/portal): la usan la página y la medición contra la base real. Una sola ronda de consultas en
 * paralelo (empresas de la página con sus medidas probables, marcas, departamentos, usuarios y, corrida L, los distritos
 * del departamento elegido) con tope de tiempo.
 * Corrida P: filtros por avance del paso 1 y tipo de cliente (en la misma consulta de la página) y, para las empresas de
 * la página, una segunda ronda en paralelo: su avance (centroResumen), lo que confirmó su sondeo (medidas: CONFIRMADO) y
 * las ventas para el tipo sugerido (salesByClient). Nada por fila.
 * Corrida U: en esa segunda ronda, también la etapa de cada empresa (companies/etapa.ts, en lote).
 */
import { avancesPorEmpresa, type AvanceInfo } from "../centro/avance";
import { etapasPorEmpresa, type Etapa } from "../companies/etapa";
import type { TipoClienteInfo } from "../centro/tipo-cliente";
import { sondeoParaMatch } from "../match/sondeo";
import { loadTipoContext, tipoDe, tipoFiltro } from "../match/tipo";
import type { CompanySearchResult, DepartamentoCount, DistritoCount, MarcaCount, MatchSondeoInput, PortalStore, PortalUser } from "../store/types";
import { PAGE_DEADLINE_MS, withDeadline } from "./deadline";
import { toCompanySearch, type ProspectFilters } from "./filters";

export interface ProspectosData {
  result: CompanySearchResult;
  marcas: MarcaCount[];
  departamentos: DepartamentoCount[];
  users: PortalUser[];
  /** Corrida L: distritos del departamento elegido (con empresas), para el filtro; [] sin departamento. */
  distritos: DistritoCount[];
  /** Corrida P: avance del paso 1 de cada empresa de la página. */
  avance: Map<number, AvanceInfo>;
  /** Corrida P: tipo de cliente (confirmado o sugerido) de cada empresa de la página. */
  tipos: Map<number, TipoClienteInfo>;
  /** Corrida P: lo que confirmó el sondeo (medidas, llantas al año) de las empresas de la página que lo tienen. */
  confirmado: Map<number, MatchSondeoInput>;
  /** Corrida U: etapa de cada empresa de la página (Sin asignar, Asignada · sin agendar, Agendada…). */
  etapa: Map<number, Etapa>;
}

/** Corrida R: `marcas: false` no lee la lista de marcas (la página la pinta aparte, en un Suspense): `marcas` queda []. */
export function loadProspectos(store: PortalStore, filters: ProspectFilters, opts: { now?: Date; deadlineMs?: number; marcas?: boolean } = {}): Promise<ProspectosData> {
  const search = { ...toCompanySearch(filters, opts.now), withMedidas: true, ...(filters.tipoCliente ? { tipoCliente: tipoFiltro(filters.tipoCliente) } : {}) };
  const distritos = filters.departamento ? store.listDistritos({ departamento: filters.departamento }) : Promise.resolve([] as DistritoCount[]);
  // corrida R: las ventas para el tipo sugerido no dependen de la página: desde el principio
  const ctxP = loadTipoContext(store);
  const work = Promise.all([store.searchCompanies(search), opts.marcas === false ? Promise.resolve([] as MarcaCount[]) : store.listMarcas(), store.listDepartamentos(), store.listUsers(), distritos]).then(async ([result, marcas, departamentos, users, distritos]) => {
    const ids = result.rows.map((r) => r.id);
    const [resumen, confirmado, ctx, etapa] = await Promise.all([
      ids.length ? store.centroResumen(ids).catch(() => []) : Promise.resolve([]),
      ids.length ? sondeoParaMatch(store, ids).catch(() => new Map<number, MatchSondeoInput>()) : Promise.resolve(new Map<number, MatchSondeoInput>()),
      ctxP,
      etapasPorEmpresa(store, result.rows, { now: opts.now }).catch(() => new Map<number, Etapa>()),
    ]);
    const tipos = new Map(result.rows.map((r) => [r.id, tipoDe(ctx, r)]));
    return { result, marcas, departamentos, users, distritos, avance: avancesPorEmpresa(ids, resumen), tipos, confirmado, etapa };
  });
  return withDeadline(work, opts.deadlineMs ?? PAGE_DEADLINE_MS, "Prospectos");
}
