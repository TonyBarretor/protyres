/**
 * Corrida U — el sector del cliente para el reparto. Lo calcula la parte "sector" de la misma corrida (columna nueva y
 * lista en config/portal.json `sector`); hasta que el coordinador la conecte, estas funciones locales leen lo que haya
 * sin romper: `sectorDe` un campo `sectorCliente` (o `sectorConfirmado` / `sectorSugerido`) de la empresa, y
 * `sectoresConfigurados` la lista de config/portal.json `sector` (arreglo de textos o de { id, etiqueta|label }, o un
 * objeto con `lista`/`opciones`/`sectores`). Sin datos: null y lista vacía (el criterio "Sector" no se muestra).
 *
 * Ojo: `company.sector` es otra cosa (carga / pasajeros / mixto del padrón MTC) y no se usa aquí.
 */
import { loadPortalConfig } from "../config";

export interface SectorOpcion {
  id: string;
  label: string;
}

type ConSector = { sectorCliente?: unknown; sectorConfirmado?: unknown; sectorSugerido?: unknown };

export function sectorDe(c: object): string | null {
  const x = c as ConSector;
  for (const v of [x.sectorCliente, x.sectorConfirmado, x.sectorSugerido]) if (typeof v === "string" && v.trim()) return v.trim();
  return null;
}

const slug = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");

function opcion(v: unknown): SectorOpcion | null {
  if (typeof v === "string" && v.trim()) return { id: slug(v), label: v.trim() };
  if (v && typeof v === "object") {
    const o = v as { id?: unknown; etiqueta?: unknown; label?: unknown; nombre?: unknown };
    const label = [o.etiqueta, o.label, o.nombre, o.id].find((x): x is string => typeof x === "string" && !!x.trim());
    const id = typeof o.id === "string" && o.id.trim() ? o.id.trim() : label ? slug(label) : null;
    if (id && label) return { id, label: label.trim() };
  }
  return null;
}

export function sectoresConfigurados(raw: unknown = (loadPortalConfig() as Record<string, unknown>).sector): SectorOpcion[] {
  let list: unknown = raw;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const o = raw as { lista?: unknown; opciones?: unknown; sectores?: unknown };
    list = o.lista ?? o.opciones ?? o.sectores;
  }
  if (!Array.isArray(list)) return [];
  return list.map(opcion).filter((o): o is SectorOpcion => !!o);
}

export function sectorLabel(opciones: SectorOpcion[], id: string): string {
  return opciones.find((o) => o.id === id)?.label ?? id;
}
