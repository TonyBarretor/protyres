/**
 * Corrida K — lo que muestran la pantalla Match Venta, la ficha, Hoy y el bot. Lee lo guardado por el cálculo por lotes
 * (match_results + la foto del stock del último cálculo); no calcula el cruce.
 *
 * Reglas de lectura:
 *  - Un vendedor no ve empresas de otro vendedor (supervisor y admin ven todas).
 *  - Entidades del Estado y bancos de leasing sin cliente final, ocultas por defecto (`incluirExcluidas` las muestra).
 *  - Lista por producto: directos y migraciones con porcentaje (de mayor a menor; empate: más llantas en piso), y aparte
 *    "Clientes que ya compraron esta medida" (sin padrón, sin porcentaje).
 *  - Vista por empresa: una sola vez cada empresa con todos sus matches; cada match adicional la sube (match.bonusPorMatchExtra).
 *  - Crédito observado o rechazado: aviso en la tarjeta, nunca se oculta.
 *  - Corrida L: estado o condición de SUNAT en alerta (config/portal.json `sunat`): aviso en rojo y la empresa va al final
 *    (lista del producto y vista por empresa), nunca se oculta. Filtro por distrito (código INEI) sobre la ubicación
 *    efectiva (SUNAT si su domicilio está en el departamento de la empresa; si no, la del MTC: sunat/ubicacion.ts). La
 *    tarjeta trae la ubicación efectiva, la dirección que se muestra (la de operación manda) y el aviso de SUNAT.
 *  - Corrida P: por defecto solo los tipos de cliente Flota y Sin clasificar (confirmado, o el sugerido si nadie lo
 *    confirmó; filtro `tipo` para ver otros o todos) y filtro por avance del paso 1 (`avance`). Las ventas para el tipo
 *    sugerido y el resumen del paso 1 se leen una vez por vista (no por fila). La tarjeta dice si el sondeo confirmó sus
 *    medidas (`confirmado`), su tipo y su avance.
 */
import { loadPortalConfig } from "../config";
import type { CreditEstado, MatchResultSummary, MatchResultView, MatchRun, PortalStore, PortalUser } from "../store/types";
import type { MatchConfig } from "./config";
import type { MatchRunData } from "./recalc";
import { productLabel, productName, type MatchStockProduct } from "./stock";
import { estadoLabel, podriaLlevarText, purchaseText, type MatchEstado } from "./text";
import type { SunatConfig } from "../sunat/config";
import { direccionVisible, enDistrito, sunatAviso, sunatEnAlerta, ubicacionEfectiva, type DireccionVisible, type SunatAviso, type UbicacionEfectiva } from "../sunat/ubicacion";
import { sameDepartamento } from "../sunat/ubigeo";
import { avanceDe, parseAvance, type Avance, type AvanceInfo } from "../centro/avance";
import { etapasPorEmpresa, type Etapa } from "../companies/etapa";
import type { TipoClienteInfo } from "../centro/tipo-cliente";
import { loadTipoContext, parseTipoFiltro, pasaTipo, tipoDe, type TipoContext } from "./tipo";
import type { MatchProduct, SondeoPregunta, TipoCliente } from "../store/types";
import { avisoCotizarTexto, faltanClavePorEmpresa } from "../sondeo/service";
import { filtrarSummaries, matchSummaries } from "./summaries-cache";
import { esSectorFiltro, sectorIdDe } from "../sector/sector";

export type MatchViewer = Pick<PortalUser, "id" | "rol">;

/** Filtros de la lista (van en la dirección: parseMatchFilters / matchFiltersQuery). */
export interface MatchFilters {
  /** Ya me compraron (la medida). */
  yaCompraron?: boolean;
  /** Flota con la medida (match directo, sin migraciones ni solo ventas). */
  conFlota?: boolean;
  sinDueno?: boolean;
  mias?: boolean;
  /** Lima y Callao: provincia Lima o Callao si se conoce; si no, departamento Lima o Callao. */
  limaCallao?: boolean;
  departamento?: string;
  /** Corrida L: distrito (código INEI de 6 dígitos) de la ubicación efectiva; la lista de opciones depende del departamento. */
  distrito?: string;
  /** Índice del corte de tamaño de flota (0: 10 a 29, 1: 30 a 99, 2: 100 o más con los cortes por defecto). */
  tamano?: number;
  /** Incluir Estado y bancos de leasing. */
  incluirExcluidas?: boolean;
  /** Corrida P: tipo de cliente (sin valor: Flota y Sin clasificar; "todos": todos). */
  tipo?: TipoCliente | "todos";
  /** Corrida P: avance del paso 1. */
  avance?: Avance;
  /** Corrida U: sector del cliente (id de config o "sin_clasificar"; confirmado, si no el sugerido). ?rubro= */
  sectorNegocio?: string;
}

/**
 * Corrida P: lo que las vistas cargan una vez para el tipo de cliente y el avance (no por fila). `avance` tiene el resumen
 * del paso 1 de las empresas que se van a mostrar (o de todas, si se filtra por avance).
 */
export interface MatchListCtx {
  tipos: TipoContext;
  avance: Map<number, AvanceInfo>;
  /** Preguntas clave sin responder de las empresas de la página (para el aviso al cotizar). */
  faltanClave?: Map<number, Pick<SondeoPregunta, "texto">[]>;
  /** Corrida U: etapa de las empresas de la página (Sin asignar, Asignada · sin agendar, Agendada…). */
  etapa?: Map<number, Etapa>;
}

// Las listas muestran desde match.minPctLista (30%); las que ya compraron la medida salen siempre.

/** Tarjeta de empresa en la lista de un producto. */
export interface MatchCard extends MatchResultView {
  estado: MatchEstado;
  /** Insignia "Ya te compró esta medida" (dato real), o null. */
  compraTexto: string | null;
  /** Etiqueta "Migración posible desde 245/70R17: confirmar con el área técnica", o null. */
  migracionTexto: string | null;
  /** "podría llevar ~24" ("" si no se estima). */
  podriaLlevarTexto: string;
  /** "Crédito observado" / "Crédito rechazado": aviso, no se oculta. */
  avisoCredito: string | null;
  /** "10 a 29 unidades" */
  tamanoTexto: string;
  limaCallao: boolean;
  /** Corrida L: ubicación efectiva (SUNAT o MTC), para mostrar y agrupar. */
  ubicacion: UbicacionEfectiva;
  /** La dirección que se muestra (la de operación escrita a mano manda; si no, la fiscal de SUNAT con su fecha), o null. */
  direccionVisible: DireccionVisible | null;
  /** Estado / condición de SUNAT: "alerta" (rojo) o "aviso" (ámbar), o null. */
  sunatAviso: SunatAviso | null;
  /** En alerta: va al final. */
  enAlerta: boolean;
  /** Corrida P: el sondeo confirmó sus medidas (la tarjeta dice CONFIRMADO en lugar de "estimado · flota"). */
  confirmado: boolean;
  /** Corrida P: tipo de cliente (con "sugerido" si nadie lo confirmó); null si la vista no lo cargó. */
  tipoInfo: TipoClienteInfo | null;
  /** Corrida P: avance del paso 1 (null sin empresa o si la vista no lo cargó). */
  avance: AvanceInfo | null;
  /** Corrida U: etapa de la empresa (null sin empresa o si la vista no la cargó). */
  etapa: Etapa | null;
  /** Corrida P: "Ojo: vas a cotizar sin saber quién decide…" en el panel Cotizar (null: nada que avisar o no cargado). */
  avisoCotizar: string | null;
}

export interface MatchProductCard {
  code: string;
  medida: string;
  marca: string;
  modelo: string;
  /** "Fenixway Flama 66" */
  nombre: string;
  /** "295/80R22.5 Fenixway Flama 66" */
  etiqueta: string;
  aplicacion: string | null;
  /** Disponible en Lima (San Luis + Callao − reserva − en pedidos). */
  disponible: number;
  /** Desglose (se ve al tocar el detalle). */
  almacenes: Record<string, number>;
  reserva: number;
  enPedidos: number;
  /** Empresas que hacen match (visibles para quien mira, sin excluidas) y cuántas ya compraron la medida. */
  empresas: number;
  yaCompraron: number;
  /** Aviso para el vendedor si el padrón no permite inferir la medida (lista basada en ventas reales). */
  notas: string[];
}

export interface MatchOverview {
  /** "636 llantas prioritarias · N empresas" */
  totalLlantas: number;
  empresas: number;
  productos: MatchProductCard[];
  calculadoAt: Date | null;
  /** No hay cálculo todavía o no hay productos prioritarios con stock: qué hacer. */
  vacio: string | null;
}

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .trim();

/** Cortes de tamaño: [10, 30, 100] -> ["10 a 29", "30 a 99", "100 o más"]. */
export function sizeBuckets(cortes: number[]): { min: number; max: number | null; label: string }[] {
  const c = [...cortes].sort((a, b) => a - b);
  return c.map((min, i) => {
    const max = i + 1 < c.length ? c[i + 1] - 1 : null;
    return { min, max, label: max === null ? `${min} o más` : `${min} a ${max}` };
  });
}

export function sizeBucketOf(unidades: number, cortes: number[]): number | null {
  const b = sizeBuckets(cortes);
  for (let i = b.length - 1; i >= 0; i--) if (unidades >= b[i].min) return i;
  return null;
}

export function isLimaCallao(r: { departamento: string | null; provincia: string | null; distrito?: string | null; sunat?: MatchResultSummary["sunat"] }): boolean {
  const u = ubicacionEfectiva(r, r.sunat);
  if (u.provincia) return ["LIMA", "CALLAO"].includes(fold(u.provincia));
  return !!u.departamento && ["LIMA", "CALLAO"].includes(fold(u.departamento));
}

/** Configuración de SUNAT de las vistas (la de config/portal.json si no se pasa). */
function sunatCfg(c: SunatConfig | undefined): SunatConfig {
  return c ?? loadPortalConfig().sunat;
}

const alertCfg = (c: SunatConfig) => ({ estados: c.estadosAlerta, condiciones: c.condicionesAlerta });

/** 1 si la fila está en alerta de SUNAT (va al final), 0 si no. */
function alertRank(r: Pick<MatchResultSummary, "sunat">, c: SunatConfig): number {
  return sunatEnAlerta(r.sunat, alertCfg(c)) ? 1 : 0;
}

/** ¿Lo ve quien mira? (empresas de otro vendedor: no, para un vendedor). */
export function visibleTo(r: Pick<MatchResultSummary, "ownerUserId">, viewer: MatchViewer): boolean {
  if (viewer.rol === "supervisor" || viewer.rol === "admin") return true;
  return r.ownerUserId === null || r.ownerUserId === viewer.id;
}

export function creditWarning(estado: CreditEstado | null): string | null {
  if (estado === "observado") return "⚠️ Crédito observado: confirma condiciones antes de ofrecer";
  if (estado === "rechazado") return "⛔ Crédito rechazado: solo al contado";
  return null;
}

/** Corrida P: tipo de cliente de una fila de Match Venta (con o sin empresa). */
export function tipoDeFila(ctx: TipoContext, r: Pick<MatchResultSummary, "ruc" | "razonSocial" | "unidades" | "tipoCliente">): TipoClienteInfo {
  return tipoDe(ctx, { ruc: r.ruc, razonSocial: r.razonSocial, unidades: r.unidades, tipoCliente: r.tipoCliente ?? null });
}

/**
 * Filtros de la lista. Corrida P: con `ctx`, el tipo de cliente (por defecto Flota y Sin clasificar) y el avance; sin
 * `ctx`, como antes.
 */
export function applyFilters<T extends MatchResultSummary>(rows: T[], f: MatchFilters, viewer: MatchViewer, cfg: Pick<MatchConfig, "cortesFlota" | "minPctLista">, ctx?: MatchListCtx | null): T[] {
  return rows.filter((r) => {
    if (!visibleTo(r, viewer)) return false;
    if (ctx) {
      // "Incluir Estado y leasing" muestra también los bancos aunque su tipo no sea de los por defecto
      if (!(f.incluirExcluidas && r.excluida) && !pasaTipo(tipoDeFila(ctx.tipos, r).tipo, f.tipo, ctx.tipos.cfg)) return false;
      if (f.avance && (r.companyId === null || (ctx.avance.get(r.companyId) ?? avanceDe(null)).avance !== f.avance)) return false;
    }
    if (r.pct !== null && r.pct < cfg.minPctLista && !r.yaCompro) return false;
    if (!f.incluirExcluidas && r.excluida) return false;
    if (f.yaCompraron && !r.yaCompro) return false;
    if (f.conFlota && !(r.tipo === "directo" && r.unidadesMedida > 0)) return false;
    if (f.sinDueno && r.ownerUserId !== null) return false;
    if (f.mias && r.ownerUserId !== viewer.id) return false;
    if (f.limaCallao && !isLimaCallao(r)) return false;
    // la empresa sin departamento (manual, solo ventas) toma el de su domicilio de SUNAT
    if (f.departamento && fold(r.departamento ?? r.sunat?.departamento ?? "") !== fold(f.departamento)) return false;
    if (f.distrito) {
      const u = ubicacionEfectiva(r, r.sunat);
      if (!enDistrito(u, f.distrito)) return false;
      if (f.departamento && u.departamento && !sameDepartamento(u.departamento, f.departamento)) return false;
    }
    if (f.tamano !== undefined && sizeBucketOf(r.unidades, cfg.cortesFlota) !== f.tamano) return false;
    // corrida U: sector del cliente (las filas sin empresa, solo ventas, quedan como sin clasificar)
    if (f.sectorNegocio && sectorIdDe(r) !== f.sectorNegocio) return false;
    return true;
  });
}

/** Mayor porcentaje primero; empate: más llantas en piso, luego lo que podría llevar (sin flota: su última compra); razón social. */
export function byMatch(a: MatchResultSummary, b: MatchResultSummary): number {
  return (b.pct ?? -1) - (a.pct ?? -1) || b.llantasMedida - a.llantasMedida || (b.podriaLlevar ?? 0) - (a.podriaLlevar ?? 0) || a.razonSocial.localeCompare(b.razonSocial);
}

export function toCard(r: MatchResultView, viewer: MatchViewer, cfg: Pick<MatchConfig, "cortesFlota">, now: Date = new Date(), sunat?: SunatConfig, ctx?: MatchListCtx | null): MatchCard {
  const sc = sunatCfg(sunat);
  const b = sizeBucketOf(r.unidades, cfg.cortesFlota);
  const buckets = sizeBuckets(cfg.cortesFlota);
  return {
    ...r,
    estado: estadoLabel(r, viewer.id),
    compraTexto: r.detalle.compra ? purchaseText(r.detalle.compra, now) : null,
    migracionTexto: r.detalle.etiquetaMigracion ?? null,
    podriaLlevarTexto: podriaLlevarText(r.podriaLlevar),
    avisoCredito: creditWarning(r.credito),
    tamanoTexto: r.companyId === null ? "" : b === null ? `${r.unidades} unidades` : `${buckets[b].label} unidades`,
    limaCallao: isLimaCallao(r),
    ubicacion: ubicacionEfectiva(r, r.sunat),
    direccionVisible: direccionVisible(r, r.sunat),
    sunatAviso: sunatAviso(r.sunat, { ...alertCfg(sc), condicionesAviso: sc.condicionesAviso }),
    enAlerta: alertRank(r, sc) === 1,
    confirmado: r.detalle.fuente === "confirmado",
    tipoInfo: ctx ? tipoDeFila(ctx.tipos, r) : null,
    avance: ctx && r.companyId !== null ? (ctx.avance.get(r.companyId) ?? avanceDe(null)) : null,
    etapa: (r.companyId !== null && ctx?.etapa?.get(r.companyId)) || null,
    avisoCotizar:
      ctx?.faltanClave && r.companyId !== null
        ? avisoCotizarTexto({ tipoCliente: r.tipoCliente ?? null, decisor: (ctx.avance.get(r.companyId) ?? avanceDe(null)).decisorIdentificado, faltanClave: ctx.faltanClave.get(r.companyId) ?? [] })
        : null,
  };
}

/**
 * Corrida P: el contexto de una vista: ventas por RUC (una consulta) y el resumen del paso 1 de `companyIds` (una
 * consulta; sin ids, de todas las que tienen lugares o personas: la tabla es chica).
 */
export async function loadListCtx(store: PortalStore, companyIds?: (number | null)[], tipos?: TipoContext): Promise<MatchListCtx> {
  const ids = companyIds ? [...new Set(companyIds.filter((x): x is number => x !== null))] : undefined;
  const [t, resumen] = await Promise.all([tipos ? Promise.resolve(tipos) : loadTipoContext(store), ids && !ids.length ? Promise.resolve([]) : store.centroResumen(ids).catch(() => [])]);
  return { tipos: t, avance: new Map(resumen.map((r) => [r.companyId, avanceDe(r)])) };
}

/** Completa el avance de las empresas que faltan en el contexto (la página, cuando no se filtró por avance). */
async function withAvance(store: PortalStore, ctx: MatchListCtx, companyIds: (number | null)[], rows: Pick<MatchResultSummary, "companyId" | "tipoCliente" | "ownerUserId">[] = []): Promise<MatchListCtx> {
  const ids = [...new Set(companyIds.filter((x): x is number => x !== null))];
  const missing = ids.filter((x) => !ctx.avance.has(x));
  // corrida U: la etapa de las empresas de la página, en la misma ronda (en lote: companies/etapa.ts)
  const owners = ids.map((id) => ({ id, ownerUserId: rows.find((r) => r.companyId === id)?.ownerUserId ?? null }));
  const [resumen, faltanClave, etapa] = await Promise.all([
    missing.length ? store.centroResumen(missing).catch(() => []) : Promise.resolve([]),
    faltanClavePorEmpresa(store, ids.map((id) => ({ id, tipoCliente: rows.find((r) => r.companyId === id)?.tipoCliente ?? null }))).catch(() => new Map()),
    etapasPorEmpresa(store, owners).catch(() => new Map<number, Etapa>()),
  ]);
  const avance = new Map(ctx.avance);
  for (const id of missing) avance.set(id, avanceDe(resumen.find((r) => r.companyId === id)));
  return { ...ctx, avance, faltanClave, etapa };
}

function runData(run: MatchRun | null): MatchRunData | null {
  return run ? (run.data as unknown as MatchRunData) : null;
}

type PriorityStock = MatchStockProduct & { aplicacion: string | null };

/** Productos prioritarios con stock (de la foto del último cálculo, o el stock vivo si se pasa). */
async function priorityStock(store: PortalStore, run: MatchRun | null, live?: MatchStockProduct[] | null, productsIn?: MatchProduct[]): Promise<PriorityStock[]> {
  const products = productsIn ?? (await store.listMatchProducts());
  const on = new Map(products.filter((p) => p.prioridad).map((p) => [p.code, p]));
  const stock = live ?? runData(run)?.stock ?? [];
  return stock.filter((s) => on.has(s.code) && s.available > 0).map((s) => ({ ...s, aplicacion: on.get(s.code)!.aplicacion }));
}


/**
 * Corrida R: la última corrida y los productos a la vez (antes uno tras otro), y los resultados (desde la memoria, ver
 * summaries-cache.ts) pedidos desde el principio, en paralelo con todo lo demás.
 */
async function runStock(store: PortalStore, live?: MatchStockProduct[] | null): Promise<{ run: MatchRun | null; stock: PriorityStock[] }> {
  const [run, products] = await Promise.all([store.latestMatchRun(), store.listMatchProducts()]);
  return { run, stock: await priorityStock(store, run, live, products) };
}

function allSummaries(store: PortalStore): Promise<MatchResultSummary[]> {
  const p = matchSummaries(store);
  // si nadie la espera (sin productos prioritarios), que un error no quede suelto
  p.catch(() => undefined);
  return p;
}

function productCard(s: PriorityStock, rows: MatchResultSummary[], notas: Record<string, string[]>): MatchProductCard {
  const mine = rows.filter((r) => r.productCode === s.code);
  return {
    code: s.code,
    medida: s.sizeDisplay,
    marca: s.brand,
    modelo: s.model,
    nombre: productName(s),
    etiqueta: productLabel(s),
    aplicacion: s.aplicacion,
    disponible: s.available,
    almacenes: s.warehouses,
    reserva: s.reserved,
    enPedidos: s.committed,
    empresas: mine.length,
    yaCompraron: mine.filter((r) => r.yaCompro).length,
    notas: notas[s.code] ?? [],
  };
}

/** Las filas completas (con detalle) de unas filas resumidas, en el mismo orden. */
async function withDetail(store: PortalStore, rows: MatchResultSummary[]): Promise<MatchResultView[]> {
  if (!rows.length) return [];
  const full = new Map((await store.listMatchResults({ ids: rows.map((r) => r.id) })).map((r) => [r.id, r]));
  return rows.map((r) => full.get(r.id)).filter((r): r is MatchResultView => !!r);
}

export interface MatchPage {
  /** Filas por página (por defecto 50). */
  limit?: number;
  offset?: number;
}

/** Vista 1 — "¿Qué tengo que vender?": una tarjeta por producto prioritario, ordenadas por disponible. */
export async function matchOverview(store: PortalStore, viewer: MatchViewer, opts: { cfg?: MatchConfig; liveStock?: MatchStockProduct[] | null; tipos?: TipoContext } = {}): Promise<MatchOverview> {
  const cfg = opts.cfg ?? loadPortalConfig().match;
  const allP = allSummaries(store);
  const ctxP = loadListCtx(store, [], opts.tipos);
  ctxP.catch(() => undefined);
  const { run, stock } = await runStock(store, opts.liveStock);
  // corrida P: los conteos son de los tipos por defecto (Flota y Sin clasificar), como la lista
  const [ctx, all] = stock.length ? await Promise.all([ctxP, allP]) : [null, []];
  const rows = stock.length ? applyFilters(filtrarSummaries(all, { productCodes: stock.map((s) => s.code), minPct: cfg.minPctLista }), {}, viewer, cfg, ctx) : [];
  const notas = runData(run)?.notas ?? {};
  const productos = stock.map((s) => productCard(s, rows, notas)).sort((a, b) => b.disponible - a.disponible || a.code.localeCompare(b.code));
  const companies = new Set(rows.map((r) => String(r.companyId ?? r.ruc)));
  const vacio = !run ? "Aún no se calculó Match Venta: carga el stock o pide al administrador que lo recalcule." : !productos.length ? "No hay llantas prioritarias con stock. Marca un producto como prioridad para ver a quién ofrecérselo." : null;
  return { totalLlantas: productos.reduce((n, p) => n + p.disponible, 0), empresas: companies.size, productos, calculadoAt: run?.runAt ?? null, vacio };
}

export interface ProductMatches {
  product: MatchProductCard | null;
  /** Directos y migraciones, ordenadas (la página pedida). */
  empresas: MatchCard[];
  /** Total de empresas con los filtros (todas las páginas). */
  total: number;
  /** "Clientes que ya compraron esta medida" (no están en el padrón; sin porcentaje). Siempre completas. */
  soloVentas: MatchCard[];
  /** Cuántas quedaron fuera por los filtros (para el estado vacío). */
  ocultasPorFiltro: number;
  /** Corrida P: cuántas quedaron fuera solo por el tipo de cliente (por defecto, Flota y Sin clasificar). */
  ocultasPorTipo: number;
  /** Estado vacío con explicación y siguiente paso (null si hay algo que mostrar). */
  vacio: string | null;
  notas: string[];
}

/** Vista 2 — "¿A quién se la ofrezco?": empresas de un producto con los filtros, por páginas (50 por defecto). */
export async function matchesForProduct(
  store: PortalStore,
  viewer: MatchViewer,
  code: string,
  filters: MatchFilters = {},
  opts: { cfg?: MatchConfig; liveStock?: MatchStockProduct[] | null; now?: Date; sunat?: SunatConfig; tipos?: TipoContext } & MatchPage = {},
): Promise<ProductMatches> {
  const cfg = opts.cfg ?? loadPortalConfig().match;
  const sc = sunatCfg(opts.sunat);
  const allP = allSummaries(store);
  const ctxP = filters.avance ? null : loadListCtx(store, [], opts.tipos);
  ctxP?.catch(() => undefined);
  const { run, stock } = await runStock(store, opts.liveStock);
  const want = code.replace(/\s+/g, "").toUpperCase();
  const st = stock.find((s) => s.code === want);
  if (!st) {
    const vacio = !run ? "Aún no se calculó Match Venta: carga el stock o pide al administrador que lo recalcule." : "Ese producto no es prioritario o ya no tiene stock. Vuelve a la lista de productos prioritarios.";
    return { product: null, empresas: [], total: 0, soloVentas: [], ocultasPorFiltro: 0, ocultasPorTipo: 0, vacio, notas: [] };
  }
  // corrida P: tipo de cliente y avance (con filtro de avance hace falta el de todas; si no, solo el de la página y se lee
  // a la vez que los resultados)
  const all = filtrarSummaries(await allP, { productCodes: [st.code], minPct: cfg.minPctLista });
  let ctx = await (ctxP ?? loadListCtx(store, all.map((r) => r.companyId), opts.tipos));
  const product = productCard(st, applyFilters(all, {}, viewer, cfg, ctx), runData(run)?.notas ?? {});
  const base = applyFilters(all, { incluirExcluidas: filters.incluirExcluidas }, viewer, cfg, ctx);
  // corrida L: las de SUNAT en alerta, al final (sin ocultarse)
  const rows = applyFilters(all, filters, viewer, cfg, ctx).sort((a, b) => alertRank(a, sc) - alertRank(b, sc) || byMatch(a, b));
  const companies = rows.filter((r) => r.tipo !== "solo_ventas");
  const offset = Math.max(0, opts.offset ?? 0);
  const page = companies.slice(offset, offset + Math.max(1, opts.limit ?? 50));
  const solo = rows.filter((r) => r.tipo === "solo_ventas");
  // corrida R: el detalle y el avance a la vez (el avance sale de las mismas filas: no necesita el detalle)
  const [pageFull, soloFull, ctx2] = await Promise.all([withDetail(store, page), withDetail(store, solo), withAvance(store, ctx, [...page, ...solo].map((r) => r.companyId), [...page, ...solo])]);
  ctx = ctx2;
  const empresas = pageFull.map((r) => toCard(r, viewer, cfg, opts.now, sc, ctx));
  const soloVentas = soloFull.map((r) => toCard(r, viewer, cfg, opts.now, sc, ctx));
  const ocultas = base.length - rows.length;
  const porTipo = filters.tipo === "todos" ? 0 : applyFilters(all, { ...filters, tipo: "todos" }, viewer, cfg, ctx).length - rows.length;
  let vacio: string | null = null;
  if (!empresas.length && !soloVentas.length) {
    vacio = ocultas
      ? `Ninguna empresa cumple los filtros (${ocultas} quedan fuera). Quita algún filtro para verlas.`
      : porTipo
        ? `Ninguna empresa de este tipo de cliente hace match (${porTipo} de otros tipos, como revendedores u ocasionales, quedan fuera). Elige «Tipo: todos» para verlas.`
        : (product.notas[0] ?? "Ninguna empresa del padrón usa esta medida y nadie te la ha comprado todavía. Prueba con otro producto o revisa si hay flotas que podrían migrar.");
  }
  return { product, empresas, total: companies.length, soloVentas, ocultasPorFiltro: ocultas, ocultasPorTipo: porTipo, vacio, notas: product.notas };
}

/** Una empresa con todos sus matches (vista general y ficha). */
export interface CompanyMatches {
  companyId: number;
  ruc: string;
  razonSocial: string;
  /** Orden: mayor porcentaje + bonus por cada match adicional (tope 100). */
  orden: number;
  matches: MatchCard[];
  estado: MatchEstado;
  avisoCredito: string | null;
}

/** "Ver por empresa": cada empresa una sola vez con todos sus matches, por páginas (50 por defecto). `total` = todas. */
export async function matchesByCompany(
  store: PortalStore,
  viewer: MatchViewer,
  filters: MatchFilters = {},
  opts: { cfg?: MatchConfig; liveStock?: MatchStockProduct[] | null; now?: Date; sunat?: SunatConfig; tipos?: TipoContext } & MatchPage = {},
): Promise<CompanyMatches[] & { total?: number }> {
  const cfg = opts.cfg ?? loadPortalConfig().match;
  const sc = sunatCfg(opts.sunat);
  const allP = allSummaries(store);
  // corrida P: tipo de cliente y avance (una consulta de cada uno por vista); sin filtro de avance, a la vez que los resultados
  const ctxP = filters.avance ? null : loadListCtx(store, [], opts.tipos);
  ctxP?.catch(() => undefined);
  const { stock } = await runStock(store, opts.liveStock);
  if (!stock.length) return Object.assign([], { total: 0 });
  const summaries = filtrarSummaries(await allP, { productCodes: stock.map((s) => s.code), tipos: ["directo", "migracion"], minPct: cfg.minPctLista });
  let ctx = await (ctxP ?? loadListCtx(store, summaries.map((r) => r.companyId), opts.tipos));
  const rows = applyFilters(summaries, filters, viewer, cfg, ctx);
  const by = new Map<number, MatchResultSummary[]>();
  for (const r of rows) {
    if (r.companyId === null) continue;
    const list = by.get(r.companyId);
    if (list) list.push(r);
    else by.set(r.companyId, [r]);
  }
  const groups = [...by].map(([companyId, list]) => {
    list.sort(byMatch);
    return { companyId, list, alerta: alertRank(list[0], sc), orden: Math.min(100, (list[0].pct ?? 0) + cfg.bonusPorMatchExtra * (new Set(list.map((r) => r.productCode)).size - 1)) };
  });
  // corrida L: las de SUNAT en alerta, al final (sin ocultarse)
  groups.sort((a, b) => a.alerta - b.alerta || b.orden - a.orden || b.list[0].llantasMedida - a.list[0].llantasMedida || a.list[0].razonSocial.localeCompare(b.list[0].razonSocial));
  const offset = Math.max(0, opts.offset ?? 0);
  const page = groups.slice(offset, offset + Math.max(1, opts.limit ?? 50));
  const [detail, ctx2] = await Promise.all([withDetail(store, page.flatMap((g) => g.list)), withAvance(store, ctx, page.map((g) => g.companyId), page.map((g) => g.list[0]))]);
  const full = new Map(detail.map((r) => [r.id, r]));
  ctx = ctx2;
  const out = page.map((g) => {
    const cards = g.list.map((r) => toCard(full.get(r.id)!, viewer, cfg, opts.now, sc, ctx));
    return { companyId: g.companyId, ruc: g.list[0].ruc, razonSocial: g.list[0].razonSocial, orden: g.orden, matches: cards, estado: cards[0].estado, avisoCredito: cards[0].avisoCredito };
  });
  return Object.assign(out, { total: groups.length });
}

/** Ficha de empresa: bloque "Match con tu stock" (productos prioritarios que le sirven y por qué). */
export async function companyMatchBlock(store: PortalStore, viewer: MatchViewer, companyId: number, opts: { cfg?: MatchConfig; now?: Date; sunat?: SunatConfig } = {}): Promise<MatchCard[]> {
  const cfg = opts.cfg ?? loadPortalConfig().match;
  // corrida R: todo a la vez (antes corrida, productos, resultados y contexto, uno tras otro)
  const ctxP = loadListCtx(store, [companyId]);
  ctxP.catch(() => undefined);
  const [{ stock }, results] = await Promise.all([runStock(store), store.listMatchResults({ companyIds: [companyId], minPct: cfg.minPctLista })]);
  const codes = new Set(stock.map((s) => s.code));
  const rows = applyFilters(results, { incluirExcluidas: true }, viewer, cfg).filter((r) => codes.has(r.productCode));
  if (!rows.length) return [];
  // corrida P: en la ficha se ve el match de cualquier tipo de cliente, con su tipo y su avance
  const ctx = await ctxP;
  return (rows as MatchResultView[]).sort(byMatch).map((r) => toCard(r, viewer, cfg, opts.now, opts.sunat, ctx));
}

/** Hoy: "Tienes 636 llantas prioritarias: N empresas sin contactar hacen match" (null si no hay prioridades). */
export async function todayMatchLine(store: PortalStore, viewer: MatchViewer, opts: { cfg?: MatchConfig } = {}): Promise<{ text: string; llantas: number; empresasSinContactar: number } | null> {
  const cfg = opts.cfg ?? loadPortalConfig().match;
  const allP = allSummaries(store);
  const ctxP = loadListCtx(store, []);
  ctxP.catch(() => undefined);
  const { stock } = await runStock(store);
  if (!stock.length) return null;
  const [all, ctx] = await Promise.all([allP, ctxP]);
  const rows = applyFilters(filtrarSummaries(all, { productCodes: stock.map((s) => s.code), tipos: ["directo", "migracion"], minPct: cfg.minPctLista }), {}, viewer, cfg, ctx);
  const sinContactar = new Set(rows.filter((r) => r.companyId !== null && r.lastActivityAt === null).map((r) => r.companyId));
  const llantas = stock.reduce((n, s) => n + s.available, 0);
  return { text: `Tienes ${llantas.toLocaleString("es-PE")} llantas prioritarias: ${sinContactar.size.toLocaleString("es-PE")} empresas sin contactar hacen match`, llantas, empresasSinContactar: sinContactar.size };
}

// ── filtros en la dirección ──

const FLAG_KEYS: [keyof MatchFilters, string][] = [
  ["yaCompraron", "compraron"],
  ["conFlota", "flota"],
  ["sinDueno", "sindueno"],
  ["mias", "mias"],
  ["limaCallao", "lima"],
  ["incluirExcluidas", "todas"],
];

/** ?compraron=1&flota=1&sindueno=1&mias=1&lima=1&dep=AREQUIPA&dist=040103&tam=1&todas=1 -> filtros. */
export function parseMatchFilters(params: URLSearchParams | Record<string, string | string[] | undefined>): MatchFilters {
  const get = (k: string): string | undefined => {
    if (params instanceof URLSearchParams) return params.get(k) ?? undefined;
    const v = params[k];
    return Array.isArray(v) ? v[0] : v;
  };
  const f: MatchFilters = {};
  for (const [key, q] of FLAG_KEYS) if (get(q) === "1") (f as Record<string, unknown>)[key] = true;
  const dep = get("dep");
  if (dep) f.departamento = dep;
  const dist = get("dist");
  if (dist && /^\d{6}$/.test(dist)) f.distrito = dist;
  const tam = get("tam");
  if (tam !== undefined && /^\d$/.test(tam)) f.tamano = Number(tam);
  const tc = parseTipoFiltro(get("tc"));
  if (tc) f.tipo = tc;
  const av = parseAvance(get("av"));
  if (av) f.avance = av;
  const rubro = get("rubro");
  if (rubro && esSectorFiltro(rubro)) f.sectorNegocio = rubro;
  return f;
}

export function matchFiltersQuery(f: MatchFilters): string {
  const p = new URLSearchParams();
  for (const [key, q] of FLAG_KEYS) if (f[key]) p.set(q, "1");
  if (f.departamento) p.set("dep", f.departamento);
  if (f.distrito) p.set("dist", f.distrito);
  if (f.tamano !== undefined) p.set("tam", String(f.tamano));
  if (f.tipo) p.set("tc", f.tipo);
  if (f.avance) p.set("av", f.avance);
  if (f.sectorNegocio) p.set("rubro", f.sectorNegocio);
  return p.toString();
}
