/**
 * Pipeline: tablero por etapa. El vendedor ve las suyas; supervisor/admin todas (filtro por vendedor con ?vendedor=id).
 * Cambiar etapa = server action moveOpportunityStage (guarda historial con moveStage; Perdido pide el motivo).
 * Corrida M: cada oportunidad que puede tocar lleva "Agendar" (la hoja inferior: llamar, WhatsApp, correo o visita).
 * Corrida P: cada oportunidad lleva el avance del paso 1 de su empresa (Flota y Sin clasificar) o su tipo de cliente si es
 * otro; una consulta del resumen del paso 1 y una de ventas (tipo sugerido) para todo el tablero.
 * Corrida U: cada oportunidad lleva también la etapa de su empresa (Agendada, Contactada…) cuando dice algo que la columna no
 * dice; el centro de compra queda como etiqueta secundaria ("Centro de compra: por ubicar").
 * Corrida R: dos rondas de consultas en paralelo después de la sesión (oportunidades, usuarios y ventas; luego las
 * empresas del tablero en una sola consulta y su resumen del paso 1).
 */
import Link from "next/link";
import { canSeeAll } from "@/lib/portal/auth/permissions";
import { requireUser } from "@/lib/portal/auth/session";
import { getPortalStore } from "@/lib/portal/store";
import type { Company } from "@/lib/portal/store/types";
import { fmtInt, fmtMoney } from "@/lib/portal/ui/labels";
import { canEditOpportunity } from "@/lib/portal/ui/permissions";
import { CLOSED_WINDOW_DAYS, groupPipeline, pipelineTotals } from "@/lib/portal/ui/pipeline";
import { formatLimaDateTime } from "@/lib/portal/ui/time";
import { AgendarBoton } from "../_components/Agendar";
import { StageForm } from "../_components/StageForm";
import { agendaConfig } from "@/lib/portal/agenda/settings";
import { Flash, TempChip } from "../_components/bits";
import { avancesPorEmpresa } from "@/lib/portal/centro/avance";
import { loadTipoContext, tipoDe } from "@/lib/portal/match/tipo";
import { CentroTags } from "../match/tags";
import { EtapaTag } from "../_components/EtapaTag";
import { etapasPorEmpresa, type Etapa } from "@/lib/portal/companies/etapa";
import "../match/match.css";

export const metadata = { title: "Pipeline · Portal 360 Tyres" };

const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function PipelinePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const store = await getPortalStore();
  const sp = await searchParams;
  const all = canSeeAll(user);
  const vendedorParam = Number.parseInt(str(sp.vendedor) ?? "", 10);
  const ownerId = all ? (Number.isSafeInteger(vendedorParam) && vendedorParam > 0 ? vendedorParam : undefined) : user.id;

  // corrida R: las ventas para el tipo sugerido no dependen de nada: van en la primera ronda
  const [opps, users, tipoCtx] = await Promise.all([store.listOpportunities(ownerId === undefined ? {} : { ownerId }), store.listUsers(), loadTipoContext(store)]);
  const cols = groupPipeline(opps, { ownerId });
  const shownCompanyIds = [...new Set(cols.flatMap((c) => c.items.map((o) => o.companyId)))];
  const companies = new Map<number, Company>();
  // corrida R: las empresas en una consulta (antes una por oportunidad: 24 consultas con el admin en producción)
  const [list, resumen] = await Promise.all([
    shownCompanyIds.length ? store.getCompaniesByIds(shownCompanyIds) : Promise.resolve([] as Company[]),
    shownCompanyIds.length ? store.centroResumen(shownCompanyIds).catch(() => []) : Promise.resolve([]),
  ]);
  for (const c of list) companies.set(c.id, c);
  const avance = avancesPorEmpresa(shownCompanyIds, resumen);
  // corrida U: la etapa de las empresas del tablero, en lote (una ronda más; necesita el dueño de cada empresa)
  const etapa = await etapasPorEmpresa(store, list).catch(() => new Map<number, Etapa>());
  const totals = pipelineTotals(cols);
  const userName = (uid: number | null) => (uid === null ? "Sin dueño" : (users.find((u) => u.id === uid)?.nombre ?? `#${uid}`));
  const back = `/portal/pipeline${ownerId !== undefined && all ? `?vendedor=${ownerId}` : ""}`;
  const motivos = agendaConfig().motivosPerdida;

  return (
    <div className="pt-stack">
      <div className="pt-page-head" style={{ marginBottom: 0 }}>
        <h1>Pipeline</h1>
        <span className="pt-muted pt-small">
          {fmtInt(totals.abiertas)} abiertas{totals.monto > 0 && ` · ${fmtMoney(totals.monto)} estimado · ${fmtMoney(totals.ponderado)} ponderado`}
        </span>
      </div>

      {all && (
        <form method="get" action="/portal/pipeline" className="pt-row">
          <label className="pt-field" style={{ minWidth: 220 }}>
            Vendedor
            <select name="vendedor" defaultValue={ownerId ?? ""}>
              <option value="">Todos</option>
              {users
                .filter((u) => u.rol !== "tecnico")
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.nombre}
                  </option>
                ))}
            </select>
          </label>
          <button className="pt-btn" type="submit" style={{ alignSelf: "end" }}>
            Ver
          </button>
        </form>
      )}

      <Flash aviso={str(sp.aviso)} error={str(sp.error)} />

      {opps.length === 0 && (
        <p className="pt-notice">
          {all ? "No hay oportunidades." : "Aún no tienes oportunidades."} Se crean al pulsar <strong>Asignarme</strong> en la ficha de una empresa (
          <Link href="/portal">Prospectos</Link>).
        </p>
      )}

      <div className="pt-board">
        {cols.map((col) => (
          <section className="pt-col" key={col.id} aria-label={col.label}>
            <div className="pt-col-head">
              <h2>{col.label}</h2>
              <span className="pt-col-prob">{col.probabilidad} %</span>
            </div>
            <div className="pt-small pt-muted">
              {fmtInt(col.items.length)} oportunidad{col.items.length === 1 ? "" : "es"}
              {col.monto > 0 && ` · ${fmtMoney(col.monto)}`}
              {col.closed && ` · últimos ${CLOSED_WINDOW_DAYS} días`}
            </div>
            {col.items.map((o) => {
              const company = companies.get(o.companyId);
              const editable = canEditOpportunity(user, o, company);
              return (
                <article className="pt-opp" key={o.id}>
                  <div className="pt-row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                    <Link className="pt-company-link" href={`/portal/empresas/${o.companyId}`}>
                      {company?.razonSocial ?? `Empresa #${o.companyId}`}
                    </Link>
                    {company && <TempChip t={company.temperatura} />}
                  </div>
                  {company && (
                    <span className="pv-tags">
                      {etapa.get(o.companyId)?.id !== col.id && <EtapaTag etapa={etapa.get(o.companyId)} />}
                      <CentroTags avance={avance.get(o.companyId)} tipo={tipoDe(tipoCtx, company)} />
                    </span>
                  )}
                  <div className="pt-small pt-muted">
                    {all && `${userName(o.ownerUserId)} · `}
                    {company ? `${fmtInt(company.unidades)} unidades` : ""}
                    {o.montoEstimado !== null && ` · ${fmtMoney(o.montoEstimado)}`}
                  </div>
                  {o.proximaAccion && (
                    <div className="pt-small">
                      → {o.proximaAccion}
                      {o.proximaAccionAt && <span className="pt-muted"> ({formatLimaDateTime(o.proximaAccionAt)})</span>}
                    </div>
                  )}
                  {/* corrida M: Agendar (la hoja; reemplaza el paso pendiente y lo dice) y Cambiar etapa (Perdido pide el motivo) */}
                  {editable && company && (
                    <div className="pt-opp-acts">
                      <AgendarBoton destino={{ companyId: company.id, razonSocial: company.razonSocial, origen: "pipeline", reemplaza: o.proximaAccion ? `${o.proximaAccion}${o.proximaAccionAt ? ` (${formatLimaDateTime(o.proximaAccionAt)})` : ""}` : null }} className="pt-btn pt-btn-sm pt-btn-primary" />
                      <StageForm opportunityId={o.id} etapa={o.etapa} volver={back} motivos={motivos} compacto />
                    </div>
                  )}
                </article>
              );
            })}
          </section>
        ))}
      </div>
    </div>
  );
}
