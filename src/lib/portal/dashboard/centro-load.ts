/**
 * Corrida P, gestión — lee del store, en una pasada, lo que necesita el tablero de los pasos 1 y 2 (centro-load) y lo
 * arma con las funciones puras de centro.ts. Nada de una consulta por empresa: empresas con dueño (listOwnedCompanies),
 * el tipo de cliente (un resumen de ventas), lugares, personas, resumen del centro y respuestas del sondeo de esas
 * empresas, actividades de 12 meses, oportunidades y órdenes de compra.
 *
 * Alcance: supervisor y administrador, el equipo (o un vendedor con ?vendedor=); los demás, sus empresas.
 */
import { ensureSondeoPreguntas } from "../sondeo/estado";
import { loadSalesSettings } from "../sales/config";
import type { PortalStore, PortalUser, TipoCliente } from "../store/types";
import { competencia, contarPasos, pasosPorEmpresa, porSemana, porVendedor, relacionResultado, type Competencia, type ConteoPasos, type EmpresaPasos, type FilaSemana, type FilaVendedor, type GrupoResultado } from "./centro";
import type { DashboardScope } from "./load";
import { lastWeeks } from "./period";
import { pasaTipo, tiposDe, type TipoFiltro } from "./tipo-filtro";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface CentroDashboard {
  scope: DashboardScope;
  filtro: TipoFiltro;
  /** Empresas asignadas del alcance (todas las de cualquier tipo). */
  asignadas: number;
  /** Las que pasan el filtro de tipo. */
  empresas: number;
  /** Cuántas hay de cada tipo en el alcance (para el selector). */
  porTipo: Partial<Record<TipoCliente, number>>;
  pasos: ConteoPasos;
  vendedores: FilaVendedor[];
  semanas: FilaSemana[];
  resultado: GrupoResultado[];
  competencia: Competencia;
  filas: EmpresaPasos[];
}

export async function loadCentroDashboard(
  store: PortalStore,
  opts: { scope: DashboardScope; filtro: TipoFiltro; now?: Date; semanas?: number; /** Corrida R: los de la misma petición. */ users?: PortalUser[] | Promise<PortalUser[]> },
): Promise<CentroDashboard> {
  const now = opts.now ?? new Date();
  const ownerId = opts.scope.kind === "usuario" ? opts.scope.userId : undefined;
  const since = new Date(now.getTime() - 365 * DAY_MS);
  const weeks = lastWeeks(now, opts.semanas ?? 8);
  const actSince = weeks[0].from < since ? weeks[0].from : since;
  // corrida R: lo que no depende de qué empresas pasan el filtro sale en la primera tanda (antes, tres tandas en serie);
  // el resumen de ventas (tipo de cliente) también, aunque al final no haga falta
  const ventasP = store.salesByClient();
  const later = Promise.all([store.listActivities({ since: actSince }), store.listOpportunities(ownerId === undefined ? {} : { ownerId }), store.listPurchaseOrders()]);
  ventasP.catch(() => undefined);
  later.catch(() => undefined);
  const [companies, users, preguntas] = await Promise.all([store.listOwnedCompanies(ownerId), opts.users ?? store.listUsers(), ensureSondeoPreguntas(store)]);
  const faltan = companies.some((c) => !c.tipoCliente);
  const tipos = tiposDe(companies, faltan ? await ventasP : [], faltan ? loadSalesSettings().leasingRucs : []);
  const porTipo: Partial<Record<TipoCliente, number>> = {};
  for (const t of tipos.values()) porTipo[t] = (porTipo[t] ?? 0) + 1;
  const sel = companies.filter((c) => pasaTipo(tipos.get(c.id) ?? "sin_clasificar", opts.filtro));
  const ids = sel.map((c) => c.id);
  const [places, contacts, resumen, respuestas, [activities, opportunities, orders]] = await Promise.all([
    store.listPlacesFor(ids),
    store.listContactsFor(ids),
    store.centroResumen(ids),
    store.listSondeoRespuestasFor(ids),
    later,
  ]);
  const idSet = new Set(ids);
  const filas = pasosPorEmpresa({
    companies: sel,
    tipos,
    places,
    contacts,
    resumen,
    preguntas,
    respuestas,
    activities: activities.filter((a) => idSet.has(a.companyId)),
    opportunities: opportunities.filter((o) => idSet.has(o.companyId)),
    orders: orders.filter((o) => idSet.has(o.companyId)),
    since,
  });
  return {
    scope: opts.scope,
    filtro: opts.filtro,
    asignadas: companies.length,
    empresas: sel.length,
    porTipo,
    pasos: contarPasos(filas),
    vendedores: opts.scope.kind === "equipo" ? porVendedor(filas, users) : [],
    semanas: porSemana(filas, weeks),
    resultado: relacionResultado(filas),
    competencia: competencia(ids, preguntas, respuestas),
    filas,
  };
}
