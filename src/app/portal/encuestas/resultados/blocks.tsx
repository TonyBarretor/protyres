/**
 * Corrida N — bloques de la pestaña Resultados de la encuesta de valor (presentación pura: reciben las métricas ya
 * calculadas). Sin JavaScript en el cliente. Con muestra insuficiente no muestran porcentajes ni puntajes.
 */
import type { ReactNode } from "react";
import type { AttributePerformance, ChoiceResult, Competition, NpsResult, Participation, SegmentRow, ValueScores, Zona } from "@/lib/portal/survey/valor/metrics";
import { ZONAS } from "@/lib/portal/survey/valor/metrics";
import { OPEN_SOURCE_LABEL, type OpenAnswer } from "@/lib/portal/survey/valor/themes";

const nf1 = new Intl.NumberFormat("es-PE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const fmtPct = (n: number | null) => (n === null ? "—" : `${Math.round(n)}%`);
export const fmtSigned = (n: number | null) => (n === null ? "—" : Math.round(n) > 0 ? `+${Math.round(n)}` : `${Math.round(n)}`);
export const fmtNota = (n: number | null) => (n === null ? "—" : nf1.format(n));
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function Insufficient({ n, min }: { n: number; min: number }) {
  return (
    <p className="vr-insuf">
      <b>Muestra insuficiente ({n})</b>: con menos de {min} respuestas completas no se muestran porcentajes ni puntajes.
    </p>
  );
}

export function Section({ id, title, aside, children }: { id: string; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="pt-card" id={id} aria-labelledby={`${id}-title`}>
      <div className="pt-section-head">
        <h2 id={`${id}-title`}>{title}</h2>
        {aside ? <span className="pt-muted pt-small">{aside}</span> : null}
      </div>
      {children}
    </section>
  );
}

// ── participación ──

function Kpi({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="vr-kpi">
      <div className="vr-kpi-label">{label}</div>
      <div className="vr-kpi-value">{value}</div>
      {sub ? <div className="vr-kpi-sub">{sub}</div> : null}
    </div>
  );
}

export function ParticipationBlock({ p }: { p: Participation }) {
  return (
    <>
      <div className="vr-kpis">
        <Kpi label="Empresas invitadas" value={p.invitados} sub={p.recordatorios ? `${p.recordatorios} con recordatorio` : undefined} />
        <Kpi label="Abrieron el enlace" value={p.abrieron} sub="empresas (enlace personal)" />
        <Kpi label="A medias" value={p.parciales} sub="personas" />
        <Kpi label="Completas" value={p.completas} sub={`personas de ${plural(p.empresasRespondieron, "empresa", "empresas")}`} />
        <Kpi label="Tasa de respuesta" value={fmtPct(p.tasa)} sub="invitadas que respondieron" />
      </div>
      {p.porCanal.length > 0 && (
        <>
          <h3 className="pt-small pt-muted" style={{ margin: "0.9rem 0 0.2rem" }}>
            Por canal (empresas)
          </h3>
          <ul className="vr-rows">
            {p.porCanal.map((c) => (
              <li key={c.canal} className="vr-rowline">
                <span className="vr-rowname">{c.label}</span>
                <span className="vr-rowval">{fmtPct(c.tasa)}</span>
                <span className="vr-rowsub">
                  {c.invitados} invitadas · {c.abrieron} abrieron · {c.parciales} a medias · {c.respondieron} respondieron
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="pt-small pt-muted" style={{ margin: "0.6rem 0 0" }}>
        Enlace general: {plural(p.general.completas, "completa", "completas")}, {p.general.parciales} a medias
        {p.general.sinEmpresa ? `; ${plural(p.general.sinEmpresa, "respuesta", "respuestas")} sin empresa reconocida (cuentan en el total y salen como «sin empresa»)` : ""}.
        {p.empresasVariasPersonas ? ` En ${plural(p.empresasVariasPersonas, "empresa", "empresas")} respondió más de una persona.` : ""}
      </p>
    </>
  );
}

// ── qué valoran ──

export function ValueBars({ s }: { s: ValueScores }) {
  return (
    <>
      <ul className="vr-rows">
        {s.atributos.map((a) => (
          <li key={a.id} className="vr-rowline">
            <span className="vr-rowname" title={a.label}>
              {a.corto}
            </span>
            <span className="vr-rowval">{fmtSigned(a.puntaje)}</span>
            <span className="vr-rowbar" aria-hidden="true">
              <span className="vr-div" style={{ display: "block" }}>
                {a.puntaje >= 0 ? <span className="vr-div-pos" style={{ width: `${Math.min(50, a.puntaje / 2)}%` }} /> : <span className="vr-div-neg" style={{ width: `${Math.min(50, -a.puntaje / 2)}%` }} />}
              </span>
            </span>
            <span className="vr-rowsub">
              {a.mas} lo eligieron entre lo más importante ({fmtPct(a.pctMas)}) · {a.menos} entre lo menos ({fmtPct(a.pctMenos)})
            </span>
          </li>
        ))}
      </ul>
      <div className="vr-scale" aria-hidden="true">
        <span>−100 menos importante</span>
        <span>0</span>
        <span>más importante +100</span>
      </div>
    </>
  );
}

// ── importancia frente a desempeño ──

export function QuadrantBlock({ atributos, minNotas }: { atributos: AttributePerformance[]; minNotas: number }) {
  const by = (z: Zona) => atributos.filter((a) => a.zona === z);
  const sin = atributos.filter((a) => a.zona === null);
  return (
    <>
      <div className="vr-quad">
        {ZONAS.map((z) => (
          <div key={z.id} className={`vr-zone vr-zone-${z.id}`}>
            <h3>{z.label}</h3>
            <p className="vr-zone-desc">{z.descripcion}</p>
            {by(z.id).length === 0 ? (
              <p className="pt-small pt-muted" style={{ margin: 0 }}>
                Ninguno.
              </p>
            ) : (
              <ul>
                {by(z.id).map((a) => (
                  <li key={a.id}>
                    <strong>{a.corto}</strong>{" "}
                    <span className="pt-muted">
                      importancia {fmtSigned(a.puntaje)} · nota {fmtNota(a.nota)} ({plural(a.notaN, "nota", "notas")})
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
      {sin.length > 0 && (
        <p className="vr-axis-note">
          Sin ubicar (menos de {minNotas} notas): {sin.map((a) => `${a.corto} (${a.notaN}${a.nota !== null ? `, nota ${fmtNota(a.nota)}` : ""})`).join(" · ")}.
        </p>
      )}
    </>
  );
}

// ── NPS ──

export function NpsBlock({ nps, empresaDe }: { nps: NpsResult; empresaDe: (responseId: number) => string }) {
  const max = Math.max(1, ...nps.distribucion);
  const color = (v: number) => (v >= 9 ? "var(--vr-good)" : v >= 7 ? "var(--vr-mid)" : "var(--vr-bad)");
  const w = (k: number) => `${(k / Math.max(1, nps.n)) * 100}%`;
  return (
    <>
      <div className="vr-nps-head">
        <span className="vr-big">{fmtSigned(nps.valor)}</span>
        <span className="pt-muted pt-small">
          {fmtPct((nps.promotores / nps.n) * 100)} promotores (9–10) − {fmtPct((nps.detractores / nps.n) * 100)} detractores (0–6) · {plural(nps.n, "respuesta", "respuestas")}
        </span>
      </div>
      <div className="vr-stack" style={{ marginTop: "0.5rem" }} aria-hidden="true">
        <span className="vr-bad" style={{ width: w(nps.detractores) }} />
        <span className="vr-mid" style={{ width: w(nps.pasivos) }} />
        <span className="vr-good" style={{ width: w(nps.promotores) }} />
      </div>
      <div className="vr-legend">
        <span>
          <i className="vr-key vr-bad" />
          Detractores {nps.detractores}
        </span>
        <span>
          <i className="vr-key vr-mid" />
          Pasivos {nps.pasivos}
        </span>
        <span>
          <i className="vr-key vr-good" />
          Promotores {nps.promotores}
        </span>
      </div>
      <div className="vr-dist" role="img" aria-label={`Distribución de notas: ${nps.distribucion.map((k, v) => `${v}: ${k}`).join(", ")}`}>
        {nps.distribucion.map((k, v) => (
          <div key={v} className="vr-dist-col">
            <span className="vr-dist-n">{k || ""}</span>
            <span className="vr-dist-bar" style={{ height: `${(k / max) * 70}px`, background: color(v) }} />
          </div>
        ))}
      </div>
      <div className="vr-dist-axis" aria-hidden="true">
        {nps.distribucion.map((_, v) => (
          <span key={v}>{v}</span>
        ))}
      </div>
      {nps.motivos.length > 0 && (
        <details style={{ marginTop: "0.8rem" }} open={nps.motivos.length <= 6}>
          <summary className="pt-small">
            <strong>Sus motivos</strong> ({nps.motivos.length})
          </summary>
          <ul className="vr-quotes" style={{ marginTop: "0.5rem" }}>
            {nps.motivos.map((m) => (
              <li key={m.responseId} className="vr-quote" style={{ borderLeftColor: color(m.nps) }}>
                <q>{m.texto}</q>
                <div className="vr-quote-who">
                  {m.nps}/10 · {empresaDe(m.responseId)}
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

// ── preguntas de opción ──

export function ChoiceBars({ title, c, note }: { title: string; c: ChoiceResult; note?: string }) {
  return (
    <div>
      <h3>{title}</h3>
      <p className="pt-small pt-muted" style={{ margin: "0 0 0.3rem" }}>
        {plural(c.n, "respuesta", "respuestas")}{note ? ` · ${note}` : ""}
      </p>
      <ul className="vr-rows">
        {c.opciones.map((o) => (
          <li key={o.id} className="vr-rowline">
            <span className="vr-rowname">{o.label}</span>
            <span className="vr-rowval">
              {fmtPct(o.pct)} <span className="pt-muted pt-small">({o.n})</span>
            </span>
            <span className="vr-rowbar" aria-hidden="true">
              <span className="vr-bar" style={{ display: "block" }}>
                <span className="vr-bar-fill" style={{ display: "block", width: `${o.pct}%` }} />
              </span>
            </span>
          </li>
        ))}
      </ul>
      {c.otros.length > 0 && (
        <p className="pt-small" style={{ margin: "0.4rem 0 0" }}>
          Otro: {c.otros.map((o) => `«${o.texto}»`).join(" · ")}
        </p>
      )}
    </div>
  );
}

// ── competencia ──

export function CompetitionBlock({ c, suficiente }: { c: Competition; suficiente: boolean }) {
  const w = (k: number, n: number) => `${(k / Math.max(1, n)) * 100}%`;
  return (
    <div className="vr-grid2">
      <div>
        <h3>360 Tyres frente a su otro proveedor</h3>
        {suficiente ? (
          <>
            <ul className="vr-rows">
              {c.filas.map((f) => (
                <li key={f.id} className="vr-rowline">
                  <span className="vr-rowname">{f.label}</span>
                  <span className="vr-rowval pt-small">
                    {f.n ? `${fmtPct((f.mejor / f.n) * 100)} mejor · ${fmtPct((f.peor / f.n) * 100)} peor` : "sin datos"}
                  </span>
                  <span className="vr-rowbar" aria-hidden="true">
                    <span className="vr-stack">
                      <span className="vr-good" style={{ width: w(f.mejor, f.n) }} />
                      <span className="vr-mid" style={{ width: w(f.igual, f.n) }} />
                      <span className="vr-bad" style={{ width: w(f.peor, f.n) }} />
                    </span>
                  </span>
                  <span className="vr-rowsub">
                    {f.mejor} mejor · {f.igual} igual · {f.peor} peor ({plural(f.n, "respuesta", "respuestas")})
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="pt-small pt-muted">Solo cantidades: {c.filas.map((f) => `${f.label} ${f.mejor} mejor / ${f.igual} igual / ${f.peor} peor`).join(" · ")}.</p>
        )}
      </div>
      <div>
        <h3>Marcas mencionadas</h3>
        {c.marcas.length ? (
          <ul className="vr-chips">
            {c.marcas.map((m) => (
              <li key={m.nombre}>
                {m.nombre} <span className="pt-muted">({m.veces})</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="pt-small pt-muted">Ninguna marca conocida.</p>
        )}
        <h3 style={{ marginTop: "0.8rem" }}>Otros proveedores</h3>
        {c.proveedores.length ? (
          <ul className="vr-chips">
            {c.proveedores.map((m) => (
              <li key={m.nombre}>
                {m.nombre} <span className="pt-muted">({m.veces})</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="pt-small pt-muted">Ninguno escrito.</p>
        )}
        <p className="pt-small pt-muted" style={{ margin: "0.4rem 0 0" }}>
          {c.conTexto === 1 ? "1 respuesta escribió a quién más le compra." : `${c.conTexto} respuestas escribieron a quién más le compran.`}
        </p>
      </div>
    </div>
  );
}

// ── por segmento ──

export function SegmentTable({ rows, min }: { rows: SegmentRow[]; min: number }) {
  if (!rows.length) return <p className="pt-muted">Sin respuestas.</p>;
  return (
    <>
      <ul className="vr-rows">
        {rows.map((r) => (
          <li key={r.value} className="vr-rowline">
            <span className="vr-rowname">
              <strong>{r.label}</strong>
            </span>
            <span className="vr-rowval">{r.suficiente ? `NPS ${fmtSigned(r.nps)}` : <span className="pt-muted">muestra insuficiente ({r.n})</span>}</span>
            <span className="vr-rowsub">
              {r.suficiente ? (
                <>
                  {plural(r.n, "respuesta", "respuestas")} · más valorado: <strong>{r.top?.corto ?? "—"}</strong> ({fmtSigned(r.top?.puntaje ?? null)})
                  {r.fortaleza ? (
                    <>
                      {" "}
                      · fortaleza: <strong>{r.fortaleza.corto}</strong> (nota {fmtNota(r.fortaleza.nota)})
                    </>
                  ) : null}
                </>
              ) : (
                `menos de ${min} respuestas completas`
              )}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

// ── en sus palabras ──

export function QuoteList({ answers }: { answers: OpenAnswer[] }) {
  return (
    <ul className="vr-quotes">
      {answers.map((a) => (
        <li key={a.id} className="vr-quote">
          <q>{a.texto}</q>
          <div className="vr-quote-who">
            {a.empresa} · {a.cargo} · {OPEN_SOURCE_LABEL[a.fuente]}
            {a.fuente === "nps_porque" && a.nps !== null ? ` (${a.nps}/10)` : ""}
          </div>
        </li>
      ))}
    </ul>
  );
}
