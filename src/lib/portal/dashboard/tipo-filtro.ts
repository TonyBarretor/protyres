/**
 * Corrida P, 2b — filtro por tipo de cliente en los tableros y las encuestas. El tipo se calcula una vez por pedido
 * (página o exportación) para todas las empresas que se muestran: el confirmado, o el sugerido (centro/tipo-cliente.ts),
 * con una sola lectura del resumen de ventas por cliente.
 *
 * Parámetro de la dirección `tipo`: vacío = lo de cada vista por defecto; "defecto" = los tipos por defecto (Flota y Sin
 * clasificar, config/sondeo.json); "todos"; o un tipo.
 */
import { TIPOS_CLIENTE, type Company, type PortalStore, type SalesClientRow, type TipoCliente } from "../store/types";
import { loadSalesSettings } from "../sales/config";
import { loadSondeoConfig } from "../sondeo/config";
import { TIPO_CLIENTE_LABEL, tipoCliente } from "../centro/tipo-cliente";

export type TipoFiltroValor = "defecto" | "todos" | TipoCliente;

export interface TipoFiltro {
  valor: TipoFiltroValor;
  /** null: todos los tipos. */
  tipos: TipoCliente[] | null;
  label: string;
}

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function tiposPorDefecto(): TipoCliente[] {
  return [...loadSondeoConfig().tipoCliente.porDefecto];
}

export function tipoFiltroLabel(valor: TipoFiltroValor, porDefecto: readonly TipoCliente[] = tiposPorDefecto()): string {
  if (valor === "todos") return "Todos los tipos";
  if (valor === "defecto") return porDefecto.map((t) => TIPO_CLIENTE_LABEL[t]).join(" y ");
  return TIPO_CLIENTE_LABEL[valor];
}

/** El filtro pedido en la dirección (`sp.tipo`), o el de la vista (`def`) si no viene o no se reconoce. */
export function parseTipoFiltro(sp: Record<string, string | string[] | undefined>, def: "defecto" | "todos", porDefecto: readonly TipoCliente[] = tiposPorDefecto()): TipoFiltro {
  const raw = first(sp.tipo)?.trim() ?? "";
  const valor: TipoFiltroValor = raw === "todos" || raw === "defecto" || (TIPOS_CLIENTE as readonly string[]).includes(raw) ? (raw as TipoFiltroValor) : def;
  const tipos = valor === "todos" ? null : valor === "defecto" ? [...porDefecto] : [valor];
  return { valor, tipos, label: tipoFiltroLabel(valor, porDefecto) };
}

export function pasaTipo(tipo: TipoCliente, f: Pick<TipoFiltro, "tipos">): boolean {
  return !f.tipos || f.tipos.includes(tipo);
}

/** Opciones del selector (la primera, la de la vista por defecto). */
export function tipoFiltroOpciones(def: "defecto" | "todos", porDefecto: readonly TipoCliente[] = tiposPorDefecto()): { value: TipoFiltroValor; label: string }[] {
  const base: { value: TipoFiltroValor; label: string }[] = [
    { value: "defecto", label: tipoFiltroLabel("defecto", porDefecto) },
    { value: "todos", label: "Todos los tipos" },
  ];
  if (def === "todos") base.reverse();
  return [...base, ...TIPOS_CLIENTE.map((t) => ({ value: t as TipoFiltroValor, label: TIPO_CLIENTE_LABEL[t] }))];
}

type CompanyLike = Pick<Company, "id" | "ruc" | "razonSocial" | "unidades" | "tipoCliente">;

/** Tipo (confirmado o sugerido) de cada empresa, con el resumen de ventas ya leído. Puro. */
export function tiposDe(companies: readonly CompanyLike[], ventas: readonly SalesClientRow[], leasingRucs: readonly string[]): Map<number, TipoCliente> {
  const byRuc = new Map<string, SalesClientRow>();
  for (const v of ventas) if (v.docCliente === "ruc") byRuc.set(v.ruc.replace(/\D/g, ""), v);
  const cfg = loadSondeoConfig().tipoCliente;
  return new Map(companies.map((c) => [c.id, tipoCliente(c, byRuc.get(c.ruc.replace(/\D/g, "")), { leasingRucs, cfg }).tipo]));
}

/** Tipo de cada empresa: una lectura de salesByClient (solo si alguna empresa no tiene el tipo confirmado). */
export async function loadTipos(store: Pick<PortalStore, "salesByClient">, companies: readonly CompanyLike[]): Promise<Map<number, TipoCliente>> {
  const faltan = companies.some((c) => !c.tipoCliente);
  const ventas = faltan ? await store.salesByClient() : [];
  return tiposDe(companies, ventas, faltan ? loadSalesSettings().leasingRucs : []);
}
