/**
 * Corrida U — el sector del cliente para el reparto, conectado a la parte "sector" (src/lib/portal/sector/sector.ts):
 *  - `sectorDe(company)`: el id efectivo (confirmado, si no el sugerido) o null si queda "Sin clasificar" (la propuesta no
 *    lo muestra en la explicación ni lo cuenta para el criterio "Sector").
 *  - `sectoresConfigurados()`: las opciones del criterio "Sector" de Proponer (la lista de config/portal.json `sector`,
 *    sin "Sin clasificar").
 * Ojo: `company.sector` es otra cosa (carga / pasajeros / mixto del padrón MTC) y no se usa aquí.
 */
import { SIN_CLASIFICAR, sectorIdDe, sectorOpciones, type SectorCampos } from "../sector/sector";

export interface SectorOpcion {
  id: string;
  label: string;
}

export function sectorDe(c: SectorCampos | null | undefined): string | null {
  const id = sectorIdDe(c);
  return id === SIN_CLASIFICAR ? null : id;
}

export function sectoresConfigurados(): SectorOpcion[] {
  return sectorOpciones().filter((o) => o.id !== SIN_CLASIFICAR);
}

export function sectorLabel(opciones: SectorOpcion[], id: string): string {
  return opciones.find((o) => o.id === id)?.label ?? id;
}
