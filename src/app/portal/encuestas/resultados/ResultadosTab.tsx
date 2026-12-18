/**
 * Corrida N — pestaña "Resultados" de /portal/encuestas (encuesta de valor). Contrato entre la página (pestañas) y los
 * resultados: la página la monta con el usuario y los parámetros de la URL; el filtrado por vendedor lo hace esta pestaña
 * (supervisor y administrador ven todo; el vendedor, sus clientes).
 *
 * Filtros de segmento por parámetros de la URL (formulario GET: funciona sin JavaScript). Los demás parámetros de la página
 * (p. ej. la pestaña) se conservan. Avisos de las acciones en `raviso` / `rerror`.
 */
import type { ReactNode } from "react";
import { getPortalStore } from "@/lib/portal/store";
import type { PortalUser } from "@/lib/portal/store/types";
import { llmAvailable } from "@/lib/llm/available";
import { loadValorConfig } from "@/lib/portal/survey/valor/config";
import { canSeeValorCompany, loadValorDataset } from "@/lib/portal/survey/valor/dataset";
import { computeValorResults, participation, segmentBreakdown } from "@/lib/portal/survey/valor/metrics";
import { canActOnValor, defaultInspectionDate, listValorOpportunities, notedFollowUps, OPPORTUNITY_KINDS, OPPORTUNITY_LABEL, type ValorOpportunity } from "@/lib/portal/survey/valor/opportunities";
import {
  applySegment,
  parseSegment,
  SEGMENT_DIM_LABEL,
  SEGMENT_DIMS,
  segmentActive,
  segmentOptions,
  segmentQuery,
  segmentValueLabel,
  type Segment,
  type SegmentDim,
} from "@/lib/portal/survey/valor/segments";
import { empresaDe, loadSavedThemes, openAnswers, type OpenAnswer } from "@/lib/portal/survey/valor/themes";
import { formatLimaDateTime, toLimaLocalInput } from "@/lib/portal/ui/time";
import { Flash } from "../../_components/bits";
import { HoraLimaNota } from "../../_components/HoraLima";
import { groupThemesAction, scheduleInspectionAction, valueFollowUpAction } from "./actions";
import { ChoiceBars, CompetitionBlock, Insufficient, NpsBlock, ParticipationBlock, QuadrantBlock, QuoteList, Section, SegmentTable, ValueBars } from "./blocks";
import "./resultados.css";

export interface ResultadosTabProps {
  user: PortalUser;
  searchParams: Record<string, string | string[] | undefined>;
}

const BASE = "/portal/encuestas";
const OWN_KEYS = new Set<string>([...SEGMENT_DIMS, "por", "raviso", "rerror"]);
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Parámetros de la página que no son de esta pestaña (p. ej. la pestaña elegida): se conservan en filtros y enlaces. */
function foreignParams(sp: ResultadosTabProps["searchParams"]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(sp)) {
    const s = first(v);
    if (!OWN_KEYS.has(k) && s !== undefined && s.length <= 100) out[k] = s;
  }
  return out;
}

function href(params: Record<string, string>, hash = ""): string {
  const q = new URLSearchParams(params).toString();
  return `${BASE}${q ? `?${q}` : ""}${hash}`;
}

export async function ResultadosTab({ user, searchParams }: ResultadosTabProps) {
  const store = await getPortalStore();
  const cfg = loadValorConfig();
  const ds = await loadValorDataset(store, user);
  const seg: Segment = parseSegment(searchParams);
  if (ds.scope === "propio") delete seg.vendedor;
  const items = applySegment(ds.items, seg);
  const res = computeValorResults(items, cfg);
  const part = participation(ds);
  const min = cfg.resultados.minSegmento;
  const dims = SEGMENT_DIMS.filter((d) => d !== "vendedor" || ds.scope === "todo");
  const porRaw = first(searchParams.por) as SegmentDim | undefined;
  const por: SegmentDim = porRaw && dims.includes(porRaw) ? porRaw : "cargo";
  const breakdown = segmentBreakdown(ds.items, por, cfg, ds.users);
  const ctx = { cfg, users: ds.users };

  const keep = foreignParams(searchParams);
  const segParams: Record<string, string> = {};
  for (const d of SEGMENT_DIMS) if (seg[d]) segParams[d] = seg[d]!;
  const current = href({ ...keep, ...segParams, ...(porRaw ? { por } : {}) });
  const byId = new Map(ds.items.map((x) => [x.r.id, x]));
  const empresaOf = (id: number) => {
    const it = byId.get(id);
    return it ? empresaDe(it) : "—";
  };

  // en sus palabras: el agrupado guardado es del conjunto completo del usuario; aquí se muestra lo del segmento
  const allOpen = openAnswers(ds.items, cfg);
  const visible = openAnswers(items, cfg);
  const visibleIds = new Set(visible.map((a) => a.id));
  const openById = new Map(allOpen.map((a) => [a.id, a]));

  // oportunidades y cuáles ya se anotaron
  const opps = listValorOpportunities(items, cfg);
  const oppCompanies = new Set<number>();
  for (const k of OPPORTUNITY_KINDS) for (const o of opps[k]) if (o.companyId !== null) oppCompanies.add(o.companyId);
  // corrida R: los temas guardados y las actividades de todas esas empresas, a la vez y en una consulta cada uno
  const [saved, acts] = await Promise.all([loadSavedThemes(store, allOpen), oppCompanies.size ? store.listActivities({ companyIds: [...oppCompanies] }) : []]);
  const noted = notedFollowUps(acts);
  const now = new Date();
  const defaultAt = toLimaLocalInput(defaultInspectionDate(now));

  const exportHref = `${BASE}/exportar${segmentQuery(seg)}`;
  const resumenHref = `${BASE}/resumen${segmentQuery(seg)}`;
  const total = ds.items.length;

  return (
    <div className="pt-stack vr">
      <Flash aviso={first(searchParams.raviso)} error={first(searchParams.rerror)} />

      <section className="pt-card vr-noprint" aria-labelledby="vr-filtros-title">
        <div className="pt-section-head">
          <h2 id="vr-filtros-title">Encuesta de valor: resultados</h2>
          <span className="pt-muted pt-small">{ds.scope === "todo" ? "Todas las empresas" : "Tus clientes"}</span>
        </div>
        <form method="get" action={BASE} className="vr-filters">
          {Object.entries(keep).map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          {porRaw && <input type="hidden" name="por" value={por} />}
          <div className="vr-filters-grid">
            {dims.map((d) => (
              <label key={d} className="pt-field">
                {SEGMENT_DIM_LABEL[d]}
                <select name={d} defaultValue={seg[d] ?? ""}>
                  <option value="">Todos</option>
                  {segmentOptions(ds.items, d, ctx).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label} ({o.n})
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <div className="pt-row">
            <button className="pt-btn pt-btn-primary" type="submit">
              Filtrar
            </button>
            {segmentActive(seg) && (
              <a className="pt-btn" href={href({ ...keep, ...(porRaw ? { por } : {}) })}>
                Quitar filtros
              </a>
            )}
            <a className="pt-btn" href={resumenHref}>
              Resumen para compartir
            </a>
            <a className="pt-btn" href={exportHref}>
              Descargar Excel
            </a>
          </div>
        </form>
        {segmentActive(seg) && (
          <div className="vr-active" style={{ marginTop: "0.6rem" }}>
            <span className="pt-small pt-muted">Filtrado por:</span>
            {SEGMENT_DIMS.filter((d) => seg[d]).map((d) => {
              const rest = { ...segParams };
              delete rest[d];
              return (
                <a key={d} className="vr-pill" href={href({ ...keep, ...rest, ...(porRaw ? { por } : {}) })} title="Quitar este filtro">
                  {SEGMENT_DIM_LABEL[d]}: {segmentValueLabel(d, seg[d]!, ctx)} ✕
                </a>
              );
            })}
            <span className="pt-small pt-muted">
              {res.n} respuestas completas de {ds.items.filter((x) => x.r.estado === "completa").length}
            </span>
          </div>
        )}
      </section>

      <Section id="participacion" title="Participación" aside="sin filtros de segmento">
        <ParticipationBlock p={part} />
      </Section>

      {total === 0 ? (
        <section className="pt-card">
          <p className="pt-muted" style={{ margin: 0 }}>
            Aún no hay respuestas{ds.scope === "propio" ? " de tus clientes" : ""}. Los resultados aparecen aquí apenas responda la primera persona.
          </p>
        </section>
      ) : (
        <>
          <Section id="valoran" title="Qué valoran" aside={`${res.scores.n} respuestas completas`}>
            {res.suficiente ? (
              <>
                <p className="pt-small pt-muted" style={{ marginTop: 0 }}>
                  Puntaje = % que lo eligió entre lo más importante − % que lo eligió entre lo menos importante.
                </p>
                <ValueBars s={res.scores} />
              </>
            ) : (
              <Insufficient n={res.n} min={min} />
            )}
          </Section>

          <Section id="desempeno" title="Importancia frente a desempeño">
            {res.suficiente ? (
              <>
                <p className="pt-small pt-muted" style={{ marginTop: 0 }}>
                  Importante = puntaje de {cfg.resultados.corteImportancia} o más; bien evaluado = nota media de {cfg.resultados.corteNota} o más (pregunta 4, de 1 a 5, solo de
                  quienes lo eligieron).
                </p>
                <QuadrantBlock atributos={res.desempeno.atributos} minNotas={min} />
              </>
            ) : (
              <Insufficient n={res.n} min={min} />
            )}
          </Section>

          <Section id="nps" title="Recomendación (NPS)">
            {res.suficiente && res.nps.n ? <NpsBlock nps={res.nps} empresaDe={empresaOf} /> : <Insufficient n={res.n} min={min} />}
          </Section>

          <Section id="compra" title="Por qué nos eligieron y qué falta para venderles más">
            {res.suficiente ? (
              <div className="vr-grid2">
                <ChoiceBars title="Por qué nos compró la primera vez" c={res.primeraVez} />
                <ChoiceBars title="Parte de su compra que nos da" c={res.participacion} />
                <ChoiceBars title="Qué tendría que pasar para que nos compre más" c={res.masCompra} note="hasta 2 por persona" />
              </div>
            ) : (
              <Insufficient n={res.n} min={min} />
            )}
          </Section>

          <Section id="competencia" title="Frente a la competencia">
            <CompetitionBlock c={res.competencia} suficiente={res.suficiente} />
          </Section>

          <Section id="segmentos" title="Por segmento" aside="qué diferencia a 360 Tyres en cada grupo">
            <nav className="vr-tabs" aria-label="Ver por">
              {dims.map((d) => (
                <a key={d} className="vr-tab" aria-current={d === por ? "true" : undefined} href={href({ ...keep, ...segParams, por: d }, "#segmentos")}>
                  {SEGMENT_DIM_LABEL[d]}
                </a>
              ))}
            </nav>
            <SegmentTable rows={breakdown} min={min} />
          </Section>

          <Section id="palabras" title="En sus palabras" aside={`${visible.length} respuestas abiertas`}>
            <ThemesPart allOpen={allOpen} visibleIds={visibleIds} saved={saved} openById={openById} current={current} />
            {visible.length > 0 ? (
              <details open={!saved}>
                <summary className="pt-small">
                  <strong>Todas las respuestas</strong> ({visible.length})
                </summary>
                <div style={{ marginTop: "0.5rem" }}>
                  <QuoteList answers={visible} />
                </div>
              </details>
            ) : (
              <p className="pt-muted">Sin respuestas abiertas.</p>
            )}
          </Section>

          <Section id="oportunidades" title="Oportunidades">
            <div className="pt-stack">
              {OPPORTUNITY_KINDS.map((k) => (
                <div key={k}>
                  <h3 style={{ margin: "0 0 0.4rem" }}>
                    {OPPORTUNITY_LABEL[k]} <span className="pt-muted pt-small">({opps[k].length})</span>
                  </h3>
                  {opps[k].length === 0 ? (
                    <p className="pt-small pt-muted" style={{ margin: 0 }}>
                      Ninguno.
                    </p>
                  ) : (
                    <ul className="vr-opps">
                      {opps[k].map((o) => (
                        <OppItem key={`${o.responseId}:${k}`} o={o} user={user} ds={ds} noted={noted.has(`${o.responseId}:${k}`)} current={current} defaultAt={defaultAt} />
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          </Section>
        </>
      )}
    </div>
  );
}

function ThemesPart({
  allOpen,
  visibleIds,
  saved,
  openById,
  current,
}: {
  allOpen: OpenAnswer[];
  visibleIds: Set<string>;
  saved: Awaited<ReturnType<typeof loadSavedThemes>>;
  openById: Map<string, OpenAnswer>;
  current: string;
}): ReactNode {
  if (saved) {
    const temas = saved.themes.temas.map((t) => ({ ...t, ids: t.ids.filter((id) => visibleIds.has(id) && openById.has(id)) })).filter((t) => t.ids.length);
    return (
      <div style={{ marginBottom: "0.8rem" }}>
        <p className="pt-small pt-muted" style={{ marginTop: 0 }}>
          Agrupado por temas el {formatLimaDateTime(saved.createdAt)} (modelo de lenguaje; se guarda y no se vuelve a pedir en cada carga).
        </p>
        {temas.map((t) => (
          <details key={t.nombre} className="vr-theme">
            <summary>
              {t.nombre} <span className="pt-muted pt-small">({t.ids.length})</span>
            </summary>
            {t.resumen && <p className="pt-small pt-muted">{t.resumen}</p>}
            <QuoteList answers={t.ids.map((id) => openById.get(id)!)} />
          </details>
        ))}
      </div>
    );
  }
  if (allOpen.length < 3) return null;
  return (
    <form action={groupThemesAction} className="pt-row vr-noprint" style={{ marginBottom: "0.8rem" }}>
      <input type="hidden" name="back" value={current} />
      <button className="pt-btn" type="submit" disabled={!llmAvailable()}>
        Agrupar por temas
      </button>
      <span className="pt-small pt-muted">
        {llmAvailable()
          ? `Usa el modelo una vez para las ${allOpen.length} respuestas y guarda el resultado (cuenta en el tope diario).`
          : "Sin modelo de lenguaje por ahora: se muestra la lista simple."}
      </span>
    </form>
  );
}

function OppItem({ o, user, ds, noted, current, defaultAt }: { o: ValorOpportunity; user: PortalUser; ds: Awaited<ReturnType<typeof loadValorDataset>>; noted: boolean; current: string; defaultAt: string }) {
  const company = o.companyId !== null ? (ds.companies.get(o.companyId) ?? null) : null;
  const can = company ? canActOnValor(user, company) && canSeeValorCompany(user, company) : false;
  return (
    <li className="vr-opp">
      <div className="vr-opp-head">
        <span className="vr-opp-name">{company ? <a href={`/portal/empresas/${company.id}`}>{o.empresa}</a> : o.empresa}</span>
        <span className="pt-small pt-muted">
          {o.cargo}
          {o.estado === "parcial" ? " · a medias" : ""}
        </span>
      </div>
      {o.kind === "inspeccion" && (
        <div className="pt-small">
          {[o.nombre, o.celular].filter(Boolean).join(" · ") || "Sin nombre ni celular"}
          {o.horario ? ` · mejor horario: ${o.horario}` : ""}
        </div>
      )}
      {o.kind === "detractor" && (
        <div className="pt-small">
          Recomendación <strong>{o.nps}/10</strong>
          {o.porque ? ` · «${o.porque}»` : ""}
        </div>
      )}
      {o.kind === "menos_mitad" && (
        <div className="pt-small">
          Nos compra {o.participacion?.toLowerCase()}
          {o.masCompra.length ? ` · para comprar más: ${o.masCompra.join(", ").toLowerCase()}` : ""}
        </div>
      )}
      {noted ? (
        <span className="vr-done">✓ {o.kind === "inspeccion" ? "Ya agendada o anotada" : "Próxima acción anotada"}</span>
      ) : !company ? (
        <span className="pt-small pt-muted">Respuesta del enlace general sin empresa: enlázala a una empresa para crear la acción.</span>
      ) : !can ? (
        <span className="pt-small pt-muted">Es de otro vendedor.</span>
      ) : o.kind === "inspeccion" ? (
        <form action={scheduleInspectionAction}>
          <input type="hidden" name="back" value={current} />
          <input type="hidden" name="responseId" value={o.responseId} />
          <label className="pt-field">
            <span>
              Fecha y hora de la inspección <HoraLimaNota fecha={null} hora="" />
            </span>
            <input type="datetime-local" name="startsAt" defaultValue={defaultAt} required />
          </label>
          <button className="pt-btn pt-btn-primary" type="submit">
            Agendar
          </button>
        </form>
      ) : (
        <form action={valueFollowUpAction}>
          <input type="hidden" name="back" value={current} />
          <input type="hidden" name="responseId" value={o.responseId} />
          <input type="hidden" name="kind" value={o.kind} />
          <button className="pt-btn pt-btn-sm" type="submit" title={o.accion}>
            Anotar próxima acción
          </button>
        </form>
      )}
    </li>
  );
}
