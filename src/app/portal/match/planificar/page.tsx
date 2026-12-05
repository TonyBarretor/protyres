/**
 * Corrida K, punto 4 — "Planificar visitas" (/portal/match/planificar?v=<empresa>:<código>&v=…): reparto propuesto por
 * día (proposeVisitPlan: agrupa por departamento, provincia y distrito, match.visitasPorDia por día, lunes a sábado sin
 * feriados; no calcula rutas). Cada visita se puede mover de día y ponerle hora antes de confirmar; al confirmar se
 * agenda cada una con scheduleMatchVisit (confirmPlan). Sin JavaScript.
 * Corrida L: agrupa por el distrito real (planCompanyFrom: el de SUNAT si su domicilio está en el departamento de la
 * empresa; si no, el del MTC) y cada visita lleva su dirección (la de operación manda) con Cómo llegar.
 * Corrida P: con centro de compra principal, agrupa por el distrito del centro (planCompanyConCentro) y Cómo llegar va a
 * sus coordenadas si se capturaron. Una consulta de lugares para todas las empresas del plan.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { loadPortalConfig } from "@/lib/portal/config";
import { loadMatchStock, productLabel, proposeVisitPlan, zoneLabel } from "@/lib/portal/match";
import { planCompanyConCentro } from "@/lib/portal/match/schedule";
import { directionsLink } from "@/lib/portal/match/company";
import { direccionVisible } from "@/lib/portal/sunat/ubicacion";
import { requestStore } from "@/lib/portal/store/request-memo";
import type { Company } from "@/lib/portal/store/types";
import { canUseMatch, dayLabel, MATCH_PATH, MAX_PLAN, parsePlanPicks, planDayChoices, safeMatchBack, titleCase } from "@/lib/portal/ui/match";
import { addDays } from "@/lib/portal/ui/time";
import { Flash } from "../../_components/bits";
import { confirmPlan } from "../actions";
import "../match.css";

export const metadata = { title: "Planificar visitas · Portal 360 Tyres" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const all = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : []);
const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function PlanificarPage({ searchParams }: Props) {
  const user = await requireUser();
  if (!canUseMatch(user)) notFound();
  const sp = await searchParams;
  const back = safeMatchBack(str(sp.volver) ?? MATCH_PATH);
  const picks = parsePlanPicks(all(sp.v));
  const tooMany = picks.length >= MAX_PLAN;
  const store = await requestStore();
  const cfg = loadPortalConfig();
  const now = new Date();
  const companies = (await Promise.all(picks.map((p) => store.getCompany(p.companyId)))).filter((c): c is Company => !!c);
  const centros = new Map((await store.listPlacesFor(companies.map((c) => c.id)).catch(() => [])).filter((p) => p.centroPrincipal).map((p) => [p.companyId, p]));
  // un vendedor no planifica empresas de otro vendedor (no las ve en Match Venta)
  const visible = companies.filter((c) => user.rol !== "vendedor" || c.ownerUserId === null || c.ownerUserId === user.id);
  const codeOf = new Map(picks.map((p) => [p.companyId, p.code]));
  const { stock } = await loadMatchStock({ store, prices: null });
  const label = new Map(stock.map((s) => [s.code, productLabel(s)]));
  const sunat = new Map((await store.getSunatByRucs(visible.map((c) => c.ruc))).map((s) => [s.ruc, s]));
  const byId = new Map(visible.map((c) => [c.id, c]));
  const plan = proposeVisitPlan(
    visible.map((c) => planCompanyConCentro(c, sunat.get(c.ruc), codeOf.get(c.id), centros.get(c.id))),
    { start: addDays(now, 1), perDay: cfg.match.visitasPorDia, holidays: cfg.holidays },
  );
  /** La dirección de la visita (operación > fiscal) y su Cómo llegar. */
  const where = (companyId: number) => {
    const c = byId.get(companyId);
    if (!c) return null;
    const s = sunat.get(c.ruc) ?? null;
    return { dir: direccionVisible(c, s), link: directionsLink(c, s) };
  };
  const days = planDayChoices(now, cfg.holidays, 14);
  const dayKeys = new Set(days.map((d) => d.key));
  const extra = plan.map((d) => d.fecha).filter((k) => !dayKeys.has(k));
  const choices = [...days, ...extra.map((k) => ({ key: k, label: dayLabel(k) }))];

  return (
    <div className="pt-stack mv-page" style={{ maxWidth: 760 }}>
      <Link href={back} className="pt-small pt-muted">
        ← Volver a Match Venta
      </Link>
      <div>
        <h1 style={{ marginBottom: "0.2rem" }}>Planificar visitas</h1>
        <p className="pt-small pt-muted" style={{ margin: 0 }}>
          Reparto propuesto: {cfg.match.visitasPorDia} visitas por día, juntando las empresas de la misma zona (departamento y distrito). No calcula rutas. Mueve cada visita
          al día que quieras y ponle hora si ya la sabes (sin hora, 9:00); luego confirma.
        </p>
      </div>
      <Flash error={str(sp.error)} />
      {tooMany && <p className="pt-notice">Se planifican hasta {MAX_PLAN} empresas a la vez.</p>}
      {companies.length > visible.length && <p className="pt-notice">{companies.length - visible.length} empresas ya son de otro vendedor: no entran en tu plan.</p>}
      {!plan.length ? (
        <p className="pt-notice">
          No hay empresas marcadas. Vuelve a la lista, marca las que quieras visitar con «Planificar» y toca <b>Planificar visitas</b>.
        </p>
      ) : (
        <form action={confirmPlan} className="mv-plan">
          <input type="hidden" name="volver" value={`${MATCH_PATH}/planificar?${new URLSearchParams([...picks.map((p): [string, string] => ["v", `${p.companyId}:${p.code}`]), ["volver", back]]).toString()}`} />
          {plan.map((d) => (
            <section key={d.fecha} className="pt-card mv-plan-day" aria-label={dayLabel(d.fecha)}>
              <h2>{dayLabel(d.fecha)}</h2>
              <p className="pt-small pt-muted" style={{ margin: 0 }}>
                {d.zonas.map(titleCase).join(" · ")}
              </p>
              {d.visitas.map((v) => (
                <div key={v.companyId} className="mv-plan-item">
                  <input type="hidden" name="v" value={`${v.companyId}:${v.productCode}`} />
                  <div>
                    <strong>{v.razonSocial}</strong>
                    <div className="pt-small pt-muted">
                      {titleCase(zoneLabel(v))} · ofrecer {label.get(v.productCode ?? "") ?? v.productCode}
                    </div>
                    {(() => {
                      const w = where(v.companyId);
                      if (!w) return null;
                      return (
                        <div className="pt-small" style={{ overflowWrap: "anywhere" }}>
                          {centros.get(v.companyId) && <span className="pt-muted">Centro de compra · </span>}
                          {w.dir ? (
                            <>
                              📍 {w.dir.texto} <span className="pt-muted">({w.dir.fuente === "operacion" ? "de operación" : w.dir.segun?.replace(/^Según/, "según")})</span>{" "}
                            </>
                          ) : (
                            <span className="pt-muted">Sin dirección · </span>
                          )}
                          <a className="pt-dir-editlink" href={w.link.url} target="_blank" rel="noopener noreferrer">
                            Cómo llegar{w.link.aproximada ? " (aprox.)" : w.link.fuente === "centro" ? " (punto exacto)" : ""}
                          </a>
                        </div>
                      );
                    })()}
                  </div>
                  <div className="mv-plan-fields">
                    <label className="pt-field">
                      Día
                      <select name={`d${v.companyId}`} defaultValue={d.fecha}>
                        {choices.map((c) => (
                          <option key={c.key} value={c.key}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="pt-field">
                      Hora (opcional)
                      <input type="time" name={`h${v.companyId}`} step={900} />
                    </label>
                  </div>
                </div>
              ))}
            </section>
          ))}
          <div className="pt-row">
            <button type="submit" className="pt-btn pt-btn-primary">
              Confirmar {plan.reduce((n, d) => n + d.visitas.length, 0)} visitas
            </button>
            <Link className="pt-btn" href={back}>
              Cancelar
            </Link>
          </div>
          <p className="pt-small pt-muted" style={{ margin: 0 }}>
            Al confirmar, las empresas sin dueño quedan asignadas a ti y cada visita aparece en Hoy con su motivo.
          </p>
        </form>
      )}
    </div>
  );
}
