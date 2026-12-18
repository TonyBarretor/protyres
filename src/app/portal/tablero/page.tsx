/**
 * Tablero de cumplimiento y proyección (bloque C2). El vendedor ve lo suyo; supervisor y admin ven el equipo (total y una
 * fila por vendedor) y pueden abrir el de cada vendedor con ?vendedor=<id>. Cifras: src/lib/portal/dashboard/*.
 * "DEMO" donde intervienen ventas demo; "Meta de ejemplo" mientras config/portal.json tenga goals._ejemplo = true.
 * Corrida M: bloque "Contactos y visitas" (ContactosSummary, ?semana=AAAA-MM-DD) con el mismo alcance.
 */
import Link from "next/link";
import { cache, Suspense } from "react";
import { canSeeAll, requireUser } from "@/lib/portal/auth/session";
import { canSeeUsage } from "@/lib/portal/auth/permissions";
import type { PortalUser, SurveyFilter } from "@/lib/portal/store/types";
import { canSeeRankingReport } from "@/lib/portal/ui/permissions";
import { listUsersOnce } from "@/lib/portal/ui/request-users";
import type { ComplianceFigure } from "@/lib/portal/dashboard/compliance";
import { formatInt, formatMoney, formatPct, monthName } from "@/lib/portal/dashboard/format";
import { loadDashboard, type DashboardScope } from "@/lib/portal/dashboard/load";
import { parseTipoFiltro, tipoFiltroOpciones } from "@/lib/portal/dashboard/tipo-filtro";
import { loadRankingForDashboard } from "@/lib/portal/dashboard/ranking";
import { loadUsageForDashboard } from "@/lib/portal/dashboard/usage";
import { getPortalStore } from "@/lib/portal/store";
import { loadSurveySummary } from "@/lib/portal/survey/summary";
import { DemoTag } from "../_components/bits";
import { HBar, Legend, ProgressBar, WeekBars } from "./charts";
import { RankingSummary } from "./RankingSummary";
import { MatchSummary } from "./MatchSummary";
import { ModelosSummary } from "./ModelosSummary";
import { modelStats } from "@/lib/portal/vehiculo/model-stats";
import { loadMatchProgress } from "@/lib/portal/ui/match-progress";
import { SurveySummary } from "./SurveySummary";
import { AtencionBlock } from "../encuestas/EntregaBlocks";
import { loadAtencionByQuarter } from "@/lib/portal/survey/atencion";
import "../encuestas/encuestas.css";
import { UsageSummary } from "./UsageSummary";
import { ContactosSummary, type TableroQuery } from "./ContactosSummary";
import { loadContactosDashboard } from "@/lib/portal/dashboard/contactos-load";
import { loadMedicionAvisos } from "@/lib/portal/avisos/correos/medicion";
import { RecordatoriosSummary } from "./RecordatoriosSummary";
import { SinContactarSummary } from "./SinContactarSummary";
import { cargarSinContacto, porVendedor } from "@/lib/portal/cartera/sin-contacto";
import { loadPortalConfig } from "@/lib/portal/config";
import "./tablero.css";

export const metadata = { title: "Tablero · Portal 360 Tyres" };

const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function ExampleTag() {
  return (
    <span className="pt-tag tb-tag-example" title="Valores de ejemplo en config/portal.json (goals): reemplazar por las metas reales">
      Meta de ejemplo
    </span>
  );
}

function shortDate(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

function ComplianceBlock({ title, f, currency, ejemplo }: { title: string; f: ComplianceFigure; currency: string; ejemplo: boolean }) {
  const label = `${title}: vendido ${formatMoney(f.vendido.monto, currency)}${f.meta !== null ? ` de una meta de ${formatMoney(f.meta, currency)}; esperado a la fecha ${formatMoney(f.esperado ?? 0, currency)}` : ""}`;
  return (
    <div className="tb-compliance">
      <div className="tb-compliance-head">
        <h3>{title}</h3>
        <span className="pt-row" style={{ gap: "0.3rem" }}>
          {f.vendido.demo && <DemoTag />}
          {f.meta !== null && ejemplo && <ExampleTag />}
        </span>
      </div>
      <div className="tb-figure">
        <span className="tb-figure-value">{formatMoney(f.vendido.monto, currency)}</span>
        <span className="pt-muted">{f.meta !== null ? `de ${formatMoney(f.meta, currency)}` : "sin meta definida"}</span>
      </div>
      <ProgressBar real={f.vendido.monto} esperado={f.esperado} meta={f.meta} label={label} />
      <dl className="tb-dl pt-small">
        <div>
          <dt>Avance real</dt>
          <dd>{formatPct(f.avanceReal)}</dd>
        </div>
        <div>
          <dt>Esperado a la fecha</dt>
          <dd>
            {formatPct(f.progress.ratio)}
            {f.esperado !== null && <span className="pt-muted"> · {formatMoney(f.esperado, currency)}</span>}
          </dd>
        </div>
        <div>
          <dt>Días hábiles</dt>
          <dd>
            {f.progress.elapsed} de {f.progress.total}
          </dd>
        </div>
        <div>
          <dt>Neumáticos</dt>
          <dd>{formatInt(f.vendido.cantidad)}</dd>
        </div>
      </dl>
      {f.vendido.sinMonto > 0 && <p className="pt-small pt-muted">{f.vendido.sinMonto} venta(s) sin total ni precio: no suman al monto.</p>}
    </div>
  );
}

export default async function TableroPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const store = await getPortalStore();
  const sp = await searchParams;
  const all = canSeeAll(user);

  // corrida R: los usuarios una vez por petición (la lista, el vendedor elegido, las cifras y el consumo los comparten)
  // (el vendedor no elige a nadie: sus cifras no esperan a la lista)
  const usersP = listUsersOnce();
  const allUsers = all ? await usersP : [];
  const users = allUsers.filter((u) => u.activo && u.rol === "vendedor");
  const wanted = Number(str(sp.vendedor));
  const picked = all && Number.isInteger(wanted) ? (allUsers.find((u) => u.id === wanted) ?? null) : null;
  const scope: DashboardScope = !all ? { kind: "usuario", userId: user.id } : picked ? { kind: "usuario", userId: picked.id } : { kind: "equipo" };
  // corrida P: filtro por tipo de cliente de la participación (por defecto todos, como antes)
  const tipoFiltro = parseTipoFiltro(sp, "todos");
  const d = await loadDashboard(store, { scope, now: new Date(), tipoFiltro, users: usersP });
  if (picked && !users.some((u) => u.id === picked.id)) users.push(picked);

  const { compliance, projection, goal } = d.figures;
  const cur = d.currency;
  const mes = monthName(d.today);
  const scopeName = d.user ? d.user.nombre : "Equipo";
  const maxPond = Math.max(0, ...projection.porEtapa.map((s) => s.ponderado));
  const maxPart = Math.max(0, ...d.participacion.map((p) => p.cantidad));
  const anyDemo = compliance.anio.vendido.demo || projection.demo || d.participacion.some((p) => p.demo);

  return (
    <div className="pt-stack tb">
      <div className="pt-page-head" style={{ marginBottom: 0 }}>
        <h1>Tablero · {scopeName}</h1>
        <span className="pt-muted pt-small">
          Al {shortDate(d.today)} (Lima) · montos en {cur} sin IGV
        </span>
      </div>

      {/* Corrida P: tablero de los pasos 1 y 2 (centro de compra y sondeo). */}
      <Link className="pt-card tb-centro-link" href={`/portal/tablero/centro${picked ? `?vendedor=${picked.id}` : ""}`}>
        <strong>Centro de compra y sondeo</strong>
        <span className="pt-small pt-muted">Oficina visitada, centro ubicado, decisor y sondeo: por vendedor y por semana, y proveedores de la competencia.</span>
      </Link>

      {all && (
        <form className="tb-picker pt-row" method="get">
          {tipoFiltro.valor !== "todos" && <input type="hidden" name="tipo" value={tipoFiltro.valor} />}
          <label className="pt-small" htmlFor="tb-vendedor">
            Ver
          </label>
          <select id="tb-vendedor" name="vendedor" defaultValue={picked ? String(picked.id) : ""}>
            <option value="">Equipo (total)</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.nombre}
              </option>
            ))}
          </select>
          <button className="pt-btn pt-btn-sm" type="submit">
            Ver
          </button>
        </form>
      )}

      {anyDemo && (
        <p className="pt-notice tb-demo-note">
          <DemoTag /> Las cifras marcadas incluyen ventas de demostración. Para borrarlas al cargar las ventas reales, contacta al administrador.
        </p>
      )}

      {/* ── Cumplimiento ── */}
      <section className="pt-card" aria-labelledby="cumplimiento-title">
        <h2 id="cumplimiento-title">Cumplimiento</h2>
        <div className="tb-grid2">
          <ComplianceBlock title={`Mes (${mes})`} f={compliance.mes} currency={cur} ejemplo={d.ejemplo} />
          <ComplianceBlock title={`Año ${d.today.slice(0, 4)}`} f={compliance.anio} currency={cur} ejemplo={d.ejemplo} />
        </div>
        <Legend>
          <span className="tb-key tb-key-fill" /> Vendido <span className="tb-key tb-key-mark" /> Esperado a la fecha (proporción de días hábiles lun–vie transcurridos)
        </Legend>
        {d.sinVendedor && d.sinVendedor.monto > 0 && (
          <p className="pt-small pt-muted">
            Incluye {formatMoney(d.sinVendedor.monto, cur)} vendidos este mes sin vendedor identificado {d.sinVendedor.demo && <DemoTag />}
          </p>
        )}
      </section>

      {d.metasAmbiguas.length > 0 && (
        <p className="pt-notice pt-small">
          Metas sin asignar en config/portal.json (goals.users): {d.metasAmbiguas.map((m) => `«${m.clave}» coincide con ${m.usuarios.join(", ")}`).join("; ")}. Usa el WhatsApp o el nombre completo.
        </p>
      )}

      {/* ── Equipo: una fila por vendedor ── */}
      {d.scope.kind === "equipo" && d.vendedores.length > 0 && (
        <section className="pt-card" aria-labelledby="vendedores-title">
          <h2 id="vendedores-title">Por vendedor ({mes})</h2>
          <div className="tb-vendors">
            {d.vendedores.map(({ user: u, figures: f }) => (
              <Link key={u.id} className="tb-vendor" href={`/portal/tablero?vendedor=${u.id}`}>
                <div className="tb-vendor-head">
                  <strong>{u.nombre}</strong>
                  <span className="pt-row" style={{ gap: "0.3rem" }}>
                    {f.compliance.mes.vendido.demo && <DemoTag />}
                    {f.goal?.monthly != null && d.ejemplo && <ExampleTag />}
                  </span>
                </div>
                <ProgressBar real={f.compliance.mes.vendido.monto} esperado={f.compliance.mes.esperado} meta={f.compliance.mes.meta} label={`${u.nombre}: vendido ${formatMoney(f.compliance.mes.vendido.monto, cur)}`} />
                <div className="pt-small tb-vendor-nums">
                  <span>Vendido {formatMoney(f.compliance.mes.vendido.monto, cur)}</span>
                  <span>Meta {f.compliance.mes.meta !== null ? formatMoney(f.compliance.mes.meta, cur) : "—"}</span>
                  <span>
                    Avance {formatPct(f.compliance.mes.avanceReal)} (esperado {formatPct(f.compliance.mes.progress.ratio)})
                  </span>
                  <span>Proyección {formatMoney(f.projection.proyeccion, cur)}</span>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Corrida M: contactos y visitas por vendedor y semana, efectivo, sin próximo paso, atrasadas y embudo (llega después). */}
      <Suspense fallback={<BlockLoading title="Contactos y visitas" />}>
        <ContactosBlock scope={scope} users={all ? usersP : []} semana={str(sp.semana) ?? null} q={{ vendedor: picked?.id ?? null, tipo: tipoFiltro.valor }} />
      </Suspense>

      {/* Corrida S: recordatorios enviados, resueltas desde el correo y antes/después de activarlos (llega después). */}
      <Suspense fallback={null}>
        <RecordatoriosBlock scope={scope} equipo={all} />
      </Suspense>

      {/* Corrida U: empresas asignadas sin contactar por vendedor y enlace a Reparto de cartera (supervisor y admin; llega después). */}
      {all && (
        <Suspense fallback={<BlockLoading title="Sin contactar" />}>
          <SinContactarBlock users={usersP} />
        </Suspense>
      )}

      {/* ── Proyección ── */}
      <section className="pt-card" aria-labelledby="proyeccion-title">
        <h2 id="proyeccion-title">Proyección del mes ({mes})</h2>
        <div className="pt-kpis">
          <div className="pt-kpi">
            <div className="pt-kpi-label">Vendido {projection.demo && <DemoTag />}</div>
            <div className="pt-kpi-value">{formatMoney(projection.vendido.monto, cur)}</div>
          </div>
          <div className="pt-kpi">
            <div className="pt-kpi-label">+ Pipeline ponderado</div>
            <div className="pt-kpi-value">{formatMoney(projection.ponderado, cur)}</div>
            <div className="pt-kpi-sub">cierre esperado en {mes}</div>
          </div>
          <div className="pt-kpi">
            <div className="pt-kpi-label">= Proyección {projection.demo && <DemoTag />}</div>
            <div className="pt-kpi-value">{formatMoney(projection.proyeccion, cur)}</div>
            <div className="pt-kpi-sub">
              {goal?.monthly != null ? (
                <>
                  {formatPct(goal.monthly ? projection.proyeccion / goal.monthly : null)} de la meta {d.ejemplo && <ExampleTag />}
                </>
              ) : (
                "sin meta definida"
              )}
            </div>
          </div>
        </div>
        <h3 style={{ marginTop: "1rem" }}>Desglose por etapa</h3>
        <div className="tb-stages">
          <div className="tb-stage tb-stage-head pt-small pt-muted">
            <span>Etapa</span>
            <span className="pt-num">Opor.</span>
            <span className="pt-num">Monto</span>
            <span className="pt-num">Ponderado</span>
          </div>
          {projection.porEtapa.map((s) => (
            <div key={s.etapa} className="tb-stage">
              <span>
                {s.label} <span className="pt-muted pt-small">{s.probabilidad} %</span>
              </span>
              <span className="pt-num">{s.n}</span>
              <span className="pt-num">{formatMoney(s.monto, cur)}</span>
              <span className="pt-num">{formatMoney(s.ponderado, cur)}</span>
              <div className="tb-stage-bar">
                <HBar value={s.ponderado} max={maxPond} title={`${s.label}: ${formatMoney(s.ponderado, cur)} ponderado`} />
              </div>
            </div>
          ))}
        </div>
        <ul className="pt-small pt-muted tb-notes">
          <li>Ponderado = monto estimado × probabilidad de la etapa. Cerrado ganado no suma: su venta real entra por las ventas cargadas.</li>
          {projection.sinFecha > 0 && <li>{projection.sinFecha} oportunidad(es) abierta(s) sin fecha de cierre: no se cuentan.</li>}
          {projection.cierreVencido > 0 && <li>{projection.cierreVencido} con cierre esperado ya pasado: actualiza la fecha para que cuenten.</li>}
          {projection.sinMonto > 0 && <li>{projection.sinMonto} con cierre en {mes} sin monto estimado: no suman.</li>}
        </ul>
      </section>

      {/* ── Actividad y tiempos ── */}
      <section className="pt-card" aria-labelledby="actividad-title">
        <h2 id="actividad-title">Actividad y tiempos</h2>
        <p className="pt-small pt-muted">Últimas 8 semanas (lunes a domingo, hora de Lima); la última está en curso.</p>
        <div className="tb-grid3">
          <WeekBars weeks={d.weeks} field="visitas" title="Visitas" />
          <WeekBars weeks={d.weeks} field="llamadas" title="Llamadas" />
          <WeekBars weeks={d.weeks} field="cotizaciones" title="Cotizaciones" />
        </div>
        <details className="pt-small">
          <summary>Ver tabla por semana</summary>
          <table className="pt-table tb-table">
            <thead>
              <tr>
                <th>Semana</th>
                <th className="pt-num">Visitas</th>
                <th className="pt-num">Llamadas</th>
                <th className="pt-num">Cotiz.</th>
              </tr>
            </thead>
            <tbody>
              {d.weeks.map((w) => (
                <tr key={w.start}>
                  <td>
                    {w.start.slice(8, 10)}/{w.start.slice(5, 7)} – {w.end.slice(8, 10)}/{w.end.slice(5, 7)}
                  </td>
                  <td className="pt-num">{w.visitas}</td>
                  <td className="pt-num">{w.llamadas}</td>
                  <td className="pt-num">{w.cotizaciones}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>

        <div className="tb-grid2" style={{ marginTop: "1rem" }}>
          <div>
            <h3>Días promedio por etapa</h3>
            <ul className="tb-kvlist pt-small">
              {d.stageAvg.map((s) => (
                <li key={s.etapa}>
                  <span>{s.label}</span>
                  <span className="pt-num">{s.dias === null ? "—" : `${s.dias.toLocaleString("es-PE")} d`}</span>
                </li>
              ))}
            </ul>
            <p className="pt-small pt-muted">Solo estancias terminadas (la etapa actual no cuenta hasta que se mueve).</p>
          </div>
          <div>
            <h3>Asignación → primera llamada</h3>
            <p className="tb-figure-value">{d.asignacionLlamada.dias === null ? "—" : `${d.asignacionLlamada.dias.toLocaleString("es-PE")} días`}</p>
            <p className="pt-small pt-muted">
              Promedio de {d.asignacionLlamada.n} oportunidad(es) de los últimos 12 meses con asignación y llamada registradas.
            </p>
            <h3 style={{ marginTop: "0.8rem" }}>Cotizaciones sin respuesta ({d.sinRespuesta.length})</h3>
            {d.sinRespuesta.length === 0 ? (
              <p className="pt-small pt-muted">Ninguna cotización enlazada espera respuesta.</p>
            ) : (
              <ul className="pt-list pt-small">
                {d.sinRespuesta.slice(0, 10).map((q) => (
                  <li key={q.opportunityId}>
                    <Link className="pt-company-link" href={`/portal/empresas/${q.companyId}`}>
                      {q.razonSocial}
                    </Link>{" "}
                    <span className="pt-muted">
                      · {q.quoteNumber} · {q.businessDays} días hábiles
                    </span>
                  </li>
                ))}
                {d.sinRespuesta.length > 10 && <li className="pt-muted">…y {d.sinRespuesta.length - 10} más</li>}
              </ul>
            )}
          </div>
        </div>
      </section>

      {/* ── Participación ── */}
      <section className="pt-card" aria-labelledby="participacion-title">
        <h2 id="participacion-title">Participación: top 10 por neumáticos vendidos</h2>
        <p className="pt-small pt-muted">
          Del {shortDate(d.participacionVentana.start)} al {shortDate(d.participacionVentana.end)}. Llantas en piso: padrón MTC.
          {tipoFiltro.tipos && ` Solo clientes de tipo ${tipoFiltro.label.toLowerCase()}.`}
        </p>
        <form className="tb-picker pt-row" method="get" action="/portal/tablero#participacion-title">
          {picked && <input type="hidden" name="vendedor" value={String(picked.id)} />}
          <label className="pt-small" htmlFor="tb-tipo">
            Tipo de cliente
          </label>
          <select id="tb-tipo" name="tipo" defaultValue={tipoFiltro.valor}>
            {tipoFiltroOpciones("todos").map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <button className="pt-btn pt-btn-sm" type="submit">
            Ver
          </button>
        </form>
        {d.participacion.length === 0 ? (
          <p className="pt-muted">{tipoFiltro.tipos ? "Sin ventas a clientes de este tipo en los últimos 12 meses." : "Sin ventas en los últimos 12 meses."}</p>
        ) : (
          <ol className="tb-part">
            <li className="tb-part-row tb-part-head pt-small pt-muted" aria-hidden="true">
              <span>Empresa</span>
              <span />
              <span className="pt-num">Vendidos</span>
              <span className="pt-num">En piso</span>
            </li>
            {d.participacion.map((p) => (
              <li key={p.ruc} className="tb-part-row">
                <span className="tb-part-name">
                  {p.companyId ? (
                    <Link className="pt-company-link" href={`/portal/empresas/${p.companyId}`}>
                      {p.razonSocial}
                    </Link>
                  ) : (
                    p.razonSocial
                  )}{" "}
                  {p.demo && <DemoTag />}
                </span>
                <span className="tb-part-bar">
                  <HBar value={p.cantidad} max={maxPart} title={`${p.razonSocial}: ${p.cantidad} neumáticos`} />
                </span>
                <span className="pt-num">{formatInt(p.cantidad)}</span>
                <span className="pt-num">
                  {p.llantasPiso === null ? <span className="pt-muted" title="No está en el padrón importado">—</span> : formatInt(p.llantasPiso)}
                  {p.ratio !== null && <span className="pt-muted pt-small"> ({formatPct(p.ratio)})</span>}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>

      {/* Corrida R: los bloques secundarios llegan después (Suspense); las cifras de arriba no los esperan. */}
      {/* Corrida K: avance de Match Venta por producto prioritario (supervisor y admin; nada sin productos). */}
      {all && (
        <Suspense fallback={<BlockLoading title="Match Venta" />}>
          <MatchBlock />
        </Suspense>
      )}

      {/* Corrida M: modelos de vehículo (flotas con modelo, acierto de la inferencia; nada sin modelos). */}
      {all && (
        <Suspense fallback={null}>
          <ModelosBlock />
        </Suspense>
      )}

      {/* C3: resumen de encuestas (no renderiza nada sin datos). Vendedor: sus empresas; supervisor: todas o las del elegido. */}
      <Suspense fallback={null}>
        <SurveyBlock ownerUserId={scope.kind === "usuario" ? scope.userId : undefined} />
      </Suspense>

      {/* Corrida M: atención del vendedor por vendedor y por trimestre (encuestas; solo supervisor y administrador). */}
      {all && (
        <Suspense fallback={<BlockLoading title="Atención del vendedor" />}>
          <AtencionTableroBlock />
        </Suspense>
      )}

      {/* Corrida E: consumo del asistente (solo admin; no renderiza nada para los demás). */}
      {canSeeUsage(user) && (
        <Suspense fallback={<BlockLoading title="Consumo del asistente" />}>
          <UsageBlock user={user} />
        </Suspense>
      )}

      {/* Corrida G: validación del ranking con los vendedores (solo admin; no renderiza nada para los demás). */}
      {canSeeRankingReport(user) && (
        <Suspense fallback={<BlockLoading title="Validación del ranking" />}>
          <RankingBlock user={user} />
        </Suspense>
      )}
    </div>
  );
}

function BlockLoading({ title }: { title: string }) {
  return (
    <section className="pt-card tb-block-loading" aria-busy="true" aria-label={`${title}: cargando`}>
      <h2>{title}</h2>
      <p className="pt-small pt-muted">Cargando…</p>
    </section>
  );
}

async function MatchBlock() {
  return <MatchSummary rows={await loadMatchProgress(await getPortalStore()).catch(() => null)} />;
}

/**
 * Corrida M: las respuestas de encuesta del equipo (últimos 12 meses) se leen una vez por petición y las comparten el
 * resumen de encuestas y la atención del vendedor (presupuesto de consultas del tablero).
 */
const teamSurveyResponses = cache(async () => {
  const since = new Date();
  since.setUTCMonth(since.getUTCMonth() - 13);
  return (await getPortalStore()).listSurveyResponses({ since });
});

async function surveyStore(ownerUserId?: number) {
  const store = await getPortalStore();
  if (ownerUserId !== undefined) return store;
  return {
    getCompaniesByIds: store.getCompaniesByIds.bind(store),
    listValueResponses: store.listValueResponses.bind(store),
    listSurveyResponses: async (f: SurveyFilter = {}) => (await teamSurveyResponses()).filter((r) => (!f.since || r.createdAt >= f.since) && (f.companyId === undefined || r.companyId === f.companyId)),
  };
}

async function ModelosBlock() {
  const data = await (await getPortalStore()).modelStatsData().catch(() => null);
  return <ModelosSummary s={data ? modelStats(data) : null} />;
}

async function ContactosBlock({ scope, users, semana, q }: { scope: DashboardScope; users: PortalUser[] | Promise<PortalUser[]>; semana: string | null; q: TableroQuery }) {
  const d = await loadContactosDashboard(await getPortalStore(), { scope, users, semana }).catch(() => null);
  return d ? <ContactosSummary d={d} q={q} /> : null;
}

/** Corrida S: 1 consulta si nunca se envió un recordatorio; si hay, 1 + una tanda de 4 (avisos/correos/medicion.ts). */
async function RecordatoriosBlock({ scope, equipo }: { scope: DashboardScope; equipo: boolean }) {
  const m = await loadMedicionAvisos(await getPortalStore(), { scope }).catch(() => null);
  return <RecordatoriosSummary m={m} equipo={equipo} />;
}

async function SinContactarBlock({ users }: { users: PortalUser[] | Promise<PortalUser[]> }) {
  const store = await getPortalStore();
  const cfg = loadPortalConfig().cartera.sinContacto;
  const [list, us] = await Promise.all([cargarSinContacto(store, { now: new Date(), cfg }).catch(() => []), users]);
  const por = porVendedor(list);
  const filas = us.filter((u) => por.has(u.id)).map((u) => ({ user: u, empresas: por.get(u.id)!.empresas }));
  return <SinContactarSummary filas={filas} dias={{ asignacion: cfg.diasDesdeAsignacion, actividad: cfg.diasSinActividad, liberar: cfg.diasSugerirLiberar }} />;
}

async function SurveyBlock({ ownerUserId }: { ownerUserId?: number }) {
  return <SurveySummary data={await loadSurveySummary(await surveyStore(ownerUserId), { ownerUserId })} />;
}

async function AtencionTableroBlock() {
  const [quarters, users] = await Promise.all([loadAtencionByQuarter(await surveyStore()).catch(() => []), listUsersOnce()]);
  if (!quarters.length) return null;
  const nombre = (id: number | null) => (id === null ? "Sin vendedor" : (users.find((u) => u.id === id)?.nombre ?? `usuario ${id}`));
  return (
    <section className="pt-card" aria-labelledby="tb-atencion">
      <div className="pt-section-head">
        <h2 id="tb-atencion">Atención del vendedor</h2>
        <span className="pt-muted pt-small">encuestas · por trimestre</span>
      </div>
      {quarters.map((q) => (
        <div key={q.trimestre}>
          <h3 className="pt-small pt-muted" style={{ margin: "0.6rem 0 0" }}>
            {q.trimestre.replace("-T", " · trimestre ")}
          </h3>
          <AtencionBlock sellers={q.sellers} nombre={nombre} detalle />
        </div>
      ))}
    </section>
  );
}

async function UsageBlock({ user }: { user: PortalUser }) {
  return <UsageSummary data={await loadUsageForDashboard(user, { listUsers: listUsersOnce })} />;
}

async function RankingBlock({ user }: { user: PortalUser }) {
  const store = await getPortalStore();
  const data = await loadRankingForDashboard(user, {
    listRankingValidations: () => store.listRankingValidations(),
    getCompaniesByIds: (ids) => store.getCompaniesByIds(ids),
    listUsers: listUsersOnce,
  });
  return <RankingSummary data={data} />;
}
