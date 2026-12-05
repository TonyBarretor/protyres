/**
 * Corrida P, 2b — tipo de cliente en las listas (Match Venta, Prospectos, "mejores", Hoy). El sugerido necesita los RUC
 * de leasing (config de ventas) y el resumen de ventas por RUC (salesByClient): se cargan UNA vez por pantalla o comando
 * (loadTipoContext) y cada fila se resuelve en memoria (tipoDe). Para las consultas paginadas en la base (Prospectos,
 * "mejores") basta tipoFiltro: el store aplica las mismas reglas en SQL.
 *
 * Por defecto Match Venta, "mejores" y el avance del paso 1 se aplican solo a los tipos de config/sondeo.json
 * `tipoCliente.porDefecto` (Flota y Sin clasificar); los demás se ven eligiéndolos en el filtro.
 */
import { loadSalesSettings } from "../sales/config";
import { loadSondeoConfig, type SondeoConfig } from "../sondeo/config";
import { tipoCliente, TIPO_CLIENTE_LABEL, type TipoClienteInfo } from "../centro/tipo-cliente";
import { TIPOS_CLIENTE, type Company, type PortalStore, type SalesClientRow, type TipoCliente, type TipoClienteFiltro, type TipoClienteReglas } from "../store/types";

export interface TipoContext {
  leasingRucs: string[];
  /** Ventas por RUC al que cuentan (salesByClient). */
  ventas: Map<string, Pick<SalesClientRow, "lineas" | "neumaticos">>;
  cfg: SondeoConfig["tipoCliente"];
}

/** Las reglas del sugerido (sin ventas: las aplica el store en SQL). */
export function tipoReglas(cfg: SondeoConfig["tipoCliente"] = loadSondeoConfig().tipoCliente, leasingRucs: string[] = loadSalesSettings().leasingRucs): TipoClienteReglas {
  return { leasingRucs, revendedorPalabras: cfg.revendedorPalabras, ocasionalMaxLineas: cfg.ocasionalMaxLineas };
}

/** Los tipos que entran por defecto (Flota y Sin clasificar). */
export function tiposPorDefecto(cfg: SondeoConfig["tipoCliente"] = loadSondeoConfig().tipoCliente): TipoCliente[] {
  return [...cfg.porDefecto];
}

/** Filtro de tipo para el store: los tipos pedidos (null o "todos": sin filtro; undefined: los de por defecto). */
export function tipoFiltro(tipo: TipoCliente | "todos" | null | undefined, opts: { cfg?: SondeoConfig["tipoCliente"]; leasingRucs?: string[] } = {}): TipoClienteFiltro | undefined {
  if (tipo === "todos" || tipo === null) return undefined;
  const cfg = opts.cfg ?? loadSondeoConfig().tipoCliente;
  return { tipos: tipo ? [tipo] : tiposPorDefecto(cfg), reglas: tipoReglas(cfg, opts.leasingRucs ?? loadSalesSettings().leasingRucs) };
}

/** Una consulta de ventas por pantalla (salesByClient): si falla, sin ventas (el sugerido sale del padrón y la razón social). */
export async function loadTipoContext(store: Pick<PortalStore, "salesByClient">, opts: { cfg?: SondeoConfig["tipoCliente"]; leasingRucs?: string[] } = {}): Promise<TipoContext> {
  const rows = await store.salesByClient().catch(() => [] as SalesClientRow[]);
  return { leasingRucs: opts.leasingRucs ?? loadSalesSettings().leasingRucs, ventas: new Map(rows.map((r) => [r.ruc, r])), cfg: opts.cfg ?? loadSondeoConfig().tipoCliente };
}

type CompanyLike = Pick<Company, "ruc" | "razonSocial" | "unidades"> & { tipoCliente?: TipoCliente | null };

/** El tipo que se muestra (confirmado o sugerido) de una fila. */
export function tipoDe(ctx: TipoContext, c: CompanyLike): TipoClienteInfo {
  return tipoCliente(c, ctx.ventas.get(c.ruc), { leasingRucs: ctx.leasingRucs, cfg: ctx.cfg });
}

/** ¿Entra con el filtro de tipo? (undefined: los de por defecto; "todos": todos). */
export function pasaTipo(t: TipoCliente, filtro: TipoCliente | "todos" | undefined, cfg: SondeoConfig["tipoCliente"]): boolean {
  if (filtro === "todos") return true;
  if (filtro) return t === filtro;
  return cfg.porDefecto.includes(t);
}

/** "Flota (sugerido)" / "Revendedor" */
export function tipoEtiqueta(t: TipoClienteInfo): string {
  return t.sugerido ? `${t.label} (sugerido)` : t.label;
}

/** ?tc=revendedor | todos */
export function parseTipoFiltro(v: string | null | undefined): TipoCliente | "todos" | undefined {
  if (v === "todos") return "todos";
  return (TIPOS_CLIENTE as readonly string[]).includes(v ?? "") ? (v as TipoCliente) : undefined;
}

/** Opciones del selector de tipo (la primera = por defecto). */
export function tipoOpciones(cfg: SondeoConfig["tipoCliente"] = loadSondeoConfig().tipoCliente): { value: string; label: string }[] {
  const def = cfg.porDefecto.map((t) => TIPO_CLIENTE_LABEL[t]).join(" y ");
  return [{ value: "", label: `Tipo: ${def}` }, ...TIPOS_CLIENTE.map((t) => ({ value: t, label: TIPO_CLIENTE_LABEL[t] })), { value: "todos", label: "Tipo: todos" }];
}
