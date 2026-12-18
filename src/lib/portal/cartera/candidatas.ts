/**
 * Corrida U, sección 5.2 — las candidatas para "Proponer cartera", del store:
 *   - las empresas sin dueño que hacen match con un producto prioritario (Match Venta, del último cálculo), con su mejor
 *     porcentaje; las excluidas de Match (Estado, leasing) no entran;
 *   - y, para completar, las de más flota del padrón (searchCompanies por unidades, con el departamento y la flota mínima
 *     de los criterios), aunque no hagan match.
 * Con la ubicación efectiva (SUNAT si su domicilio está en el departamento de la empresa; si no, la del MTC), el tipo de
 * cliente (confirmado o sugerido) y lo de SUNAT. Las reglas de la propuesta están en proponer.ts (puro).
 */
import { loadPortalConfig } from "../config";
import { filtrarSummaries, matchSummaries } from "../match/summaries-cache";
import { loadTipoContext, tipoDe } from "../match/tipo";
import type { MatchResultSummary, PortalStore, SunatBrief } from "../store/types";
import { ubicacionEfectiva } from "../sunat/ubicacion";
import type { Candidata } from "./proponer";
import { sectorDe } from "./sector";

/** Empresas del padrón (por flota) que se suman a las de Match. */
const POR_FLOTA = 300;

type Fila = { companyId: number; ruc: string; razonSocial: string; unidades: number; departamento: string | null; provincia?: string | null; distrito?: string | null; tipoCliente?: Candidata["tipoCliente"]; sunat?: SunatBrief | null; sectorSugerido?: string | null; sectorConfirmado?: string | null };

export async function cargarCandidatas(store: PortalStore, opts: { departamentos?: string[]; flotaMin?: number | null; porFlota?: number } = {}): Promise<Candidata[]> {
  const cfg = loadPortalConfig().match;
  const [all, products, tipos, padron] = await Promise.all([
    matchSummaries(store).catch(() => [] as MatchResultSummary[]),
    store.listMatchProducts().catch(() => []),
    loadTipoContext(store),
    store.searchCompanies({ orderBy: "unidades", pageSize: opts.porFlota ?? POR_FLOTA, departamento: opts.departamentos?.length ? opts.departamentos : undefined, minUnits: opts.flotaMin ?? undefined }),
  ]);
  const prioritarios = products.filter((p) => p.prioridad).map((p) => p.code);
  const rows = filtrarSummaries(all, { tipos: ["directo", "migracion"], minPct: cfg.minPctLista, ...(prioritarios.length ? { productCodes: prioritarios } : {}) });
  const best = new Map<number, { fila: Fila; pct: number | null }>();
  for (const r of rows) {
    if (r.companyId === null || r.excluida || r.ownerUserId !== null) continue;
    const cur = best.get(r.companyId);
    if (!cur || (r.pct ?? -1) > (cur.pct ?? -1)) best.set(r.companyId, { fila: { ...r, companyId: r.companyId }, pct: r.pct });
  }
  for (const c of padron.rows) if (c.ownerUserId === null && !best.has(c.id)) best.set(c.id, { fila: { ...c, companyId: c.id }, pct: null });

  return [...best.values()].map(({ fila, pct }) => {
    const u = ubicacionEfectiva({ departamento: fila.departamento, provincia: fila.provincia ?? null, distrito: fila.distrito ?? null }, fila.sunat ?? null);
    return {
      companyId: fila.companyId,
      razonSocial: fila.razonSocial,
      ruc: fila.ruc,
      ownerUserId: null,
      unidades: fila.unidades,
      matchPct: pct,
      departamento: u.departamento,
      provincia: u.provincia,
      distrito: u.distrito,
      sector: sectorDe(fila),
      tipoCliente: tipoDe(tipos, { ruc: fila.ruc, razonSocial: fila.razonSocial, unidades: fila.unidades, tipoCliente: fila.tipoCliente ?? null }).tipo,
      sunat: fila.sunat ? { estado: fila.sunat.estado, condicion: fila.sunat.condicion } : null,
    };
  });
}
