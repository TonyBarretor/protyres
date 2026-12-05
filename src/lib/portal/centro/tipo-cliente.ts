/**
 * Corrida P, 2b — tipo de cliente. El confirmado (companies.tipo_cliente) manda; si nadie lo confirmó se muestra el
 * sugerido, marcado "sugerido". Reglas del sugerido (config/sondeo.json `tipoCliente`), en este orden:
 *   leasing (RUC en sales.leasingRucs) > revendedor (razón social que contiene palabras como llanta, neumático, radial,
 *   tire, reencauch) > taller o insumos (solo compró productos que no son neumáticos) > ocasional (1 o 2 líneas de venta y sin
 *   flota en el padrón) > flota (vehículos en el padrón) > sin clasificar.
 * Puro: recibe el resumen de ventas del RUC (salesByClient) y las unidades del padrón.
 */
import { fold } from "../../tyre/brands";
import { TIPOS_CLIENTE, type Company, type SalesClientRow, type TipoCliente } from "../store/types";
import { loadSondeoConfig, type SondeoConfig } from "../sondeo/config";

export const TIPO_CLIENTE_LABEL: Record<TipoCliente, string> = {
  flota: "Flota",
  revendedor: "Revendedor",
  leasing: "Leasing",
  taller: "Taller o insumos",
  ocasional: "Ocasional",
  sin_clasificar: "Sin clasificar",
};

export interface TipoClienteInfo {
  tipo: TipoCliente;
  label: string;
  /** true: nadie lo confirmó (se muestra "sugerido"). */
  sugerido: boolean;
  /** Por qué se sugiere ("la razón social dice «llantas»"). null si está confirmado o sin clasificar. */
  motivo: string | null;
}

type CompanyLike = Pick<Company, "ruc" | "razonSocial" | "unidades"> & { tipoCliente?: TipoCliente | null };
type SalesLike = Pick<SalesClientRow, "lineas" | "neumaticos"> | null | undefined;

/** Palabra de revendedor dentro de la razón social (sin tildes ni mayúsculas; "MAXTIRE" trae "tire"). */
export function palabraRevendedor(razonSocial: string, palabras: readonly string[]): string | null {
  const words = fold(razonSocial).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  for (const p of palabras) {
    const k = fold(p).toLowerCase();
    if (words.some((w) => w.includes(k))) return p;
  }
  return null;
}

export function tipoSugerido(c: CompanyLike, ventas: SalesLike, opts: { leasingRucs: readonly string[]; cfg?: SondeoConfig["tipoCliente"] }): TipoClienteInfo {
  const cfg = opts.cfg ?? loadSondeoConfig().tipoCliente;
  const s = (tipo: TipoCliente, motivo: string | null): TipoClienteInfo => ({ tipo, label: TIPO_CLIENTE_LABEL[tipo], sugerido: true, motivo });
  if (opts.leasingRucs.includes(c.ruc)) return s("leasing", "está configurado como banco de leasing");
  const palabra = palabraRevendedor(c.razonSocial, cfg.revendedorPalabras);
  if (palabra) return s("revendedor", `la razón social dice «${palabra}»`);
  const lineas = ventas?.lineas ?? 0;
  if (lineas > 0 && (ventas?.neumaticos ?? 0) <= 0) return s("taller", "solo compró productos que no son neumáticos");
  if (lineas > 0 && lineas <= cfg.ocasionalMaxLineas && c.unidades <= 0) return s("ocasional", `${lineas === 1 ? "una línea" : `${lineas} líneas`} de venta y sin flota en el padrón`);
  if (c.unidades > 0) return s("flota", `${c.unidades} vehículos en el padrón`);
  return { tipo: "sin_clasificar", label: TIPO_CLIENTE_LABEL.sin_clasificar, sugerido: true, motivo: null };
}

/** El tipo que se muestra: el confirmado, o el sugerido. */
export function tipoCliente(c: CompanyLike, ventas: SalesLike, opts: { leasingRucs: readonly string[]; cfg?: SondeoConfig["tipoCliente"] }): TipoClienteInfo {
  if (c.tipoCliente) return { tipo: c.tipoCliente, label: TIPO_CLIENTE_LABEL[c.tipoCliente], sugerido: false, motivo: null };
  return tipoSugerido(c, ventas, opts);
}

/** ¿Este tipo entra en las vistas por defecto (Match Venta, "mejores", avance, sondeo)? */
export function tipoPorDefecto(tipo: TipoCliente, cfg: SondeoConfig["tipoCliente"] = loadSondeoConfig().tipoCliente): boolean {
  return cfg.porDefecto.includes(tipo);
}

export function parseTipoCliente(v: string | null | undefined): TipoCliente | null {
  const k = fold(v ?? "").toLowerCase().trim();
  if ((TIPOS_CLIENTE as readonly string[]).includes(k)) return k as TipoCliente;
  for (const t of TIPOS_CLIENTE) if (fold(TIPO_CLIENTE_LABEL[t]).toLowerCase() === k) return t;
  const alias: Record<string, TipoCliente> = { reventa: "revendedor", revende: "revendedor", banco: "leasing", taller: "taller", insumos: "taller", ocasional: "ocasional", flota: "flota", "sin clasificar": "sin_clasificar" };
  return alias[k] ?? null;
}
