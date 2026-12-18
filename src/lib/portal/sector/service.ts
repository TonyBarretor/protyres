/**
 * Corrida U (4) — sector del cliente con el store: confirmar o cambiar (ficha, bot escrito y voz; el mismo permiso que el
 * tipo de cliente: su vendedor, el supervisor o el administrador; deja una nota en la actividad con data.evento "sector")
 * y calcular las sugerencias de todas las empresas (`npm run portal:sector-sugerir`): una lectura por tabla, sin
 * consultas por empresa.
 */
import { canEditTipoCliente } from "../centro/permisos";
import type { Company, PortalStore, PortalUser, SectorSugeridoInput } from "../store/types";
import type { SectorConfig } from "./config";
import { SIN_CLASIFICAR, SIN_CLASIFICAR_LABEL, sectorCfg, sectorDe, sectorItem, sectorLabel, sondeoParaSector, sugerirSector, type Sugerencia } from "./sector";

type User = Pick<PortalUser, "id" | "nombre" | "rol" | "activo">;
type Canal = "portal" | "whatsapp" | "voz";

export type SectorResult = { ok: true; value: Company } | { ok: false; error: string };

export const NO_PERMISO_SECTOR = "Solo el dueño de la empresa (o el supervisor) puede cambiar su sector.";

/** ¿Puede confirmar o cambiar el sector? (el mismo permiso que el tipo de cliente) */
export function canEditSector(user: Parameters<typeof canEditTipoCliente>[0], company: Parameters<typeof canEditTipoCliente>[1]): boolean {
  return canEditTipoCliente(user, company);
}

/** Confirma el sector (`sin_clasificar` o null: vuelve a "sin confirmar" y se muestra el sugerido). */
export async function confirmarSector(store: PortalStore, user: User, companyId: number, sector: string | null, canal: Canal = "portal", opts: { cfg?: SectorConfig; now?: Date } = {}): Promise<SectorResult> {
  const cfg = sectorCfg(opts.cfg);
  const c = await store.getCompany(companyId);
  if (!c) return { ok: false, error: "No encuentro esa empresa." };
  if (!canEditSector(user, c)) return { ok: false, error: NO_PERMISO_SECTOR };
  const id = sector === SIN_CLASIFICAR ? null : sector;
  if (id !== null && !sectorItem(id, cfg)) return { ok: false, error: "Ese sector no está en la lista." };
  const at = opts.now ?? new Date();
  const u = await store.setSectorConfirmado(companyId, id, user.id, at);
  if (!u) return { ok: false, error: "No encuentro esa empresa." };
  const texto = id ? `Sector: ${sectorLabel(id, cfg)}` : `Sector: sin confirmar (se muestra el sugerido: ${sectorDe(u, cfg).label})`;
  await store.addActivity({ companyId, userId: user.id, tipo: "nota", texto, canal, occurredAt: at, data: { evento: "sector", sector: id } });
  return { ok: true, value: u };
}

export interface SectorFila {
  companyId: number;
  ruc: string;
  razonSocial: string;
  unidades: number;
  confirmado: string | null;
  antes: string | null;
  sugerencia: Sugerencia;
}

export interface SectorReporte {
  empresas: number;
  /** Sector que se muestra (confirmado, si no el sugerido nuevo) -> empresas. Incluye "sin_clasificar". */
  porSector: Record<string, number>;
  /** Solo los sugeridos nuevos (sin contar los confirmados) -> empresas. */
  sugeridos: Record<string, number>;
  confirmados: number;
  /** De qué regla salió cada sugerencia -> empresas (sin evidencia: "ninguna"). */
  porRegla: Record<string, number>;
  /** Sugeridos que cambian respecto de lo guardado. */
  cambian: number;
  filas: SectorFila[];
}

/** Calcula el sugerido de todas las empresas (no escribe). */
export async function calcularSectores(store: PortalStore, cfgIn?: SectorConfig): Promise<SectorReporte> {
  const cfg = sectorCfg(cfgIn);
  const [companies, preguntas, respuestas] = await Promise.all([store.matchInputs(), store.listSondeoPreguntas({ incluirInactivas: true }), store.listSondeoRespuestasFor()]);
  const pregunta = new Map(preguntas.map((p) => [p.id, p]));
  const resp = new Map<number, typeof respuestas>();
  for (const r of respuestas) resp.set(r.companyId, [...(resp.get(r.companyId) ?? []), r]);
  const rep: SectorReporte = { empresas: companies.length, porSector: {}, sugeridos: {}, confirmados: 0, porRegla: {}, cambian: 0, filas: [] };
  const inc = (o: Record<string, number>, k: string) => (o[k] = (o[k] ?? 0) + 1);
  for (const c of companies) {
    const sugerencia = sugerirSector({ razonSocial: c.razonSocial, sector: c.sector, clases: c.clases, sondeo: sondeoParaSector(resp.get(c.companyId) ?? [], pregunta) }, cfg);
    const confirmado = c.sectorConfirmado ?? null;
    const antes = c.sectorSugerido ?? null;
    rep.filas.push({ companyId: c.companyId, ruc: c.ruc, razonSocial: c.razonSocial, unidades: c.unidades, confirmado, antes, sugerencia });
    if (confirmado) rep.confirmados++;
    inc(rep.sugeridos, sugerencia.sector ?? SIN_CLASIFICAR);
    inc(rep.porSector, sectorDe({ sectorConfirmado: confirmado, sectorSugerido: sugerencia.sector }, cfg).id);
    inc(rep.porRegla, sugerencia.regla ?? "ninguna");
    if (antes !== sugerencia.sector) rep.cambian++;
  }
  return rep;
}

/** Las filas para guardar (todas: el store solo escribe las que cambian). */
export function filasSugeridas(rep: SectorReporte): SectorSugeridoInput[] {
  return rep.filas.map((f) => ({ companyId: f.companyId, sector: f.sugerencia.sector, motivo: f.sugerencia.motivo }));
}

const REGLA_LABEL: Record<string, string> = { sondeo: "Sondeo", razon_social: "Razón social", clases: "Clase de vehículo (padrón MTC)", padron: "Padrón de pasajeros / carga", ninguna: "Sin evidencia" };

/** Reporte para la consola: cuántas por sector (y sin clasificar), de qué regla salieron y ejemplos. */
export function formatSectores(rep: SectorReporte, opts: { cfg?: SectorConfig; dryRun: boolean; ejemplos?: number; escritas?: number }): string {
  const cfg = sectorCfg(opts.cfg);
  const fmt = (n: number) => n.toLocaleString("es-PE");
  const pctOf = (n: number) => (rep.empresas ? `${((n * 100) / rep.empresas).toLocaleString("es-PE", { maximumFractionDigits: 1 })} %` : "0 %");
  const out: string[] = [];
  out.push(opts.dryRun ? "== Sector del cliente sugerido (modo prueba: no se escribió nada) ==" : "== Sector del cliente sugerido ==");
  out.push(`Empresas: ${fmt(rep.empresas)}; con sector confirmado por alguien: ${fmt(rep.confirmados)} (el confirmado manda: no se toca)`);
  out.push("", "Por sector (el que se muestra: confirmado, si no el sugerido):");
  const ids = [...cfg.lista.map((s) => s.id), SIN_CLASIFICAR];
  const w = Math.max(...ids.map((id) => (id === SIN_CLASIFICAR ? SIN_CLASIFICAR_LABEL : sectorLabel(id, cfg)).length));
  for (const id of ids) {
    const n = rep.porSector[id] ?? 0;
    out.push(`  ${(id === SIN_CLASIFICAR ? SIN_CLASIFICAR_LABEL : sectorLabel(id, cfg)).padEnd(w)}  ${fmt(n).padStart(6)}  (${pctOf(n)})`);
  }
  out.push("", "De dónde salió el sugerido:");
  for (const [k, n] of Object.entries(rep.porRegla).sort((a, b) => b[1] - a[1])) out.push(`  ${REGLA_LABEL[k] ?? k}: ${fmt(n)}`);
  out.push("", opts.dryRun ? `Cambiarían respecto de lo guardado: ${fmt(rep.cambian)}` : `Guardadas (cambiaron): ${fmt(opts.escritas ?? rep.cambian)}`);
  const ej = opts.ejemplos ?? 3;
  if (ej > 0) {
    out.push("", "Ejemplos (las de más unidades):");
    for (const id of cfg.lista.map((s) => s.id)) {
      const filas = rep.filas.filter((f) => f.sugerencia.sector === id).sort((a, b) => b.unidades - a.unidades || a.ruc.localeCompare(b.ruc)).slice(0, ej);
      if (!filas.length) continue;
      out.push(`  ${sectorLabel(id, cfg)}:`);
      for (const f of filas) out.push(`    ${f.ruc} ${f.razonSocial} (${fmt(f.unidades)} u.): ${f.sugerencia.motivo}`);
    }
  }
  return out.join("\n");
}
