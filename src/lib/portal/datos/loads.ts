/**
 * Corrida O — registro de cargas de datos (tabla data_loads): quién cargó qué, cuándo y por dónde. Lo escriben desde
 * ahora los cargadores (stock y listas por WhatsApp y por el portal, proveedores, contactos, padrón del MTC y de SUNAT);
 * lo cargado antes no tiene registro ("desconocido"). Registrar nunca hace fallar una carga: si la tabla no existe todavía
 * o la base falla, se anota en el registro del servidor y la carga sigue igual.
 */
import type { RowKind } from "../../ingest/types";
import { foldKey } from "../../store/types";
import type { DataLoadCanal, PortalStore } from "../store/types";

/** Claves de las fuentes con registro de cargas. Las listas de precios de proveedores van como `precios:<proveedor plegado>`. */
export const FUENTE = {
  stock: "stock",
  listaPropia: "lista_propia",
  proveedores: "proveedores",
  contactos: "contactos",
  mtc: "mtc",
  sunat: "sunat",
} as const;

/** Quién figura en una carga hecha en el servidor (importadores de la terminal): el administrador. */
export const TERMINAL_USER = "Administrador (en el servidor)";

/** Fuente de una carga de filas del cotizador: stock propio, lista propia o la lista de un proveedor ("precios:jch"). */
export function fuenteDePrecios(provider: string, kind: RowKind | string): string {
  if (kind === "stock") return FUENTE.stock;
  if (kind === "own") return FUENTE.listaPropia;
  return `precios:${foldKey(provider)}`;
}

export interface LoadRecord {
  fuente: string;
  archivo?: string | null;
  filas?: number | null;
  canal: DataLoadCanal;
  /** Quien cargó, si es usuario del portal. */
  user?: { id: number; nombre: string } | null;
  /** Número de WhatsApp de quien cargó: se busca su usuario del portal; si no es usuario, queda el número. */
  phone?: string | null;
  at?: Date;
}

/** Registra la carga sin hacer fallar nunca a quien carga. Devuelve false si no se pudo registrar. */
export async function recordLoadSafely(portal: PortalStore | (() => Promise<PortalStore>), r: LoadRecord, log?: (m: string) => void): Promise<boolean> {
  try {
    const store = typeof portal === "function" ? await portal() : portal;
    let user = r.user ?? null;
    if (!user && r.phone) {
      const u = await store.getUserByWhatsapp(r.phone).catch(() => null);
      if (u) user = { id: u.id, nombre: u.nombre };
    }
    await store.recordDataLoad({
      fuente: r.fuente,
      archivo: r.archivo ?? null,
      filas: r.filas ?? null,
      userId: user?.id ?? null,
      usuario: user?.nombre ?? (r.phone ? r.phone.replace(/\D/g, "") : r.canal === "terminal" ? TERMINAL_USER : null),
      canal: r.canal,
      at: r.at,
    });
    await store.flush();
    return true;
  } catch (err) {
    log?.(`[datos] no pude registrar la carga de ${r.fuente}: ${(err as Error).message}`);
    return false;
  }
}
