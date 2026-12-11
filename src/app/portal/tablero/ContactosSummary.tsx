/**
 * Corrida M, puntos 6 y 8 — Tablero: contactos y visitas por vendedor y por semana, tasa de contacto efectivo, empresas
 * sin próximo paso, atrasadas y el embudo. Solo pinta: las cifras (y sus definiciones) están en
 * src/lib/portal/dashboard/contactos.ts. Indicadores en tarjetas con número grande, barras simples, "muestra pequeña"
 * con pocos datos; a 390 px sin tablas ni desplazamiento lateral.
 */
import Link from "next/link";
import type { ContactosDashboard } from "@/lib/portal/dashboard/contactos-load";
import { TIPO_CONTACTO_LABEL, TIPOS_CONTACTO, type ContactosSemana, type Tasa, type VisitasSemana } from "@/lib/portal/dashboard/contactos";
import { HBar } from "./charts";
import "./contactos.css";

const dm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/** Enlaces del Tablero que conservan el vendedor elegido y el filtro de tipo. */
export interface TableroQuery {
  vendedor?: number | null;
  tipo?: string | null;
}

function href(q: TableroQuery, extra: Record<string, string | number | null>): string {
  const p = new URLSearchParams();
  if (q.vendedor) p.set("vendedor", String(q.vendedor));
  if (q.tipo && q.tipo !== "todos") p.set("tipo", q.tipo);
  for (const [k, v] of Object.entries(extra)) if (v !== null) p.set(k, String(v));
  const s = p.toString();
  return `/portal/tablero${s ? `?${s}` : ""}#contactos-title`;
}

function TasaValor({ t }: { t: Tasa }) {
  return <>{t.pct === null ? "—" : `${t.pct} %`}</>;
}

function Muestra({ n }: { n: number }) {
  return <span className="pt-tag ct-small-tag">muestra pequeña ({n})</span>;
}

function TipoRows({ s }: { s: ContactosSemana }) {
  const max = Math.max(1, ...TIPOS_CONTACTO.map((t) => Math.max(s.porTipo[t].programados, s.porTipo[t].hechos)));
  return (
    <ul className="ct-rows">
      {TIPOS_CONTACTO.map((t) => {
        const x = s.porTipo[t];
        return (
          <li key={t}>
            <span className="ct-row-label">{TIPO_CONTACTO_LABEL[t]}</span>
            <span className="ct-row-bar">
              <HBar value={x.hechos} max={max} title={`${TIPO_CONTACTO_LABEL[t]}: ${x.hechos} hechos de ${x.programados} programados`} />
            </span>
            <span className="ct-row-num">
              <b>{x.hechos}</b> <span className="pt-muted">de {x.programados}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function VisitasBlock({ v }: { v: VisitasSemana }) {
  const items: { label: string; n: number; cls: string }[] = [
    { label: "Realizadas", n: v.realizadas, cls: "ct-ok" },
    { label: "No realizadas", n: v.noRealizadas, cls: "ct-bad" },
    { label: "Reprogramadas", n: v.reprogramadas, cls: "ct-warn" },
    { label: "Sin registrar", n: v.sinRegistrar, cls: "ct-warn" },
    { label: "Por venir", n: v.porVenir, cls: "" },
  ];
  return (
    <div className="ct-visitas">
      <h3>
        Visitas <span className="pt-muted pt-small">· {v.programadas} programadas</span>
      </h3>
      {v.programadas === 0 ? (
        <p className="pt-small pt-muted">Sin visitas programadas esta semana.</p>
      ) : (
        <>
          <ul className="ct-rows">
            {items.map((i) => (
              <li key={i.label}>
                <span className={`ct-row-label ct-state ${i.cls}`}>{i.label}</span>
                <span className="ct-row-bar">
                  <HBar value={i.n} max={v.programadas} title={`${i.label}: ${i.n} de ${v.programadas}`} />
                </span>
                <span className="ct-row-num">
                  <b>{i.n}</b>
                </span>
              </li>
            ))}
          </ul>
          {v.porMotivo.length > 0 && (
            <p className="pt-small pt-muted ct-motivos">
              No realizadas por motivo: {v.porMotivo.map((m) => `${m.etiqueta} ${m.n}`).join(" · ")}
            </p>
          )}
        </>
      )}
    </div>
  );
}

export function ContactosSummary({ d, q }: { d: ContactosDashboard; q: TableroQuery }) {
  const s = d.semanas[d.elegida];
  const equipo = d.scope.kind === "equipo";
  const maxEmbudo = Math.max(1, d.embudo[0].empresas);
  const maxSemana = Math.max(1, ...d.semanas.map((w) => Math.max(w.programados, w.hechos)));
  const actual = d.elegida === d.semanas.length - 1;
  return (
    <section className="pt-card ct" aria-labelledby="contactos-title">
      <div className="pt-section-head">
        <h2 id="contactos-title" style={{ margin: 0 }}>
          Contactos y visitas
        </h2>
        <Link className="pt-small" href="/portal/agenda">
          Abrir Agenda
        </Link>
      </div>
      <form className="tb-picker pt-row ct-week" method="get" action="/portal/tablero#contactos-title">
        {q.vendedor ? <input type="hidden" name="vendedor" value={String(q.vendedor)} /> : null}
        {q.tipo && q.tipo !== "todos" ? <input type="hidden" name="tipo" value={q.tipo} /> : null}
        <label className="pt-small" htmlFor="ct-semana">
          Semana
        </label>
        <select id="ct-semana" name="semana" defaultValue={s.start}>
          {[...d.semanas].reverse().map((w, i) => (
            <option key={w.start} value={w.start}>
              {dm(w.start)} – {dm(w.end)}
              {i === 0 ? " (en curso)" : ""}
            </option>
          ))}
        </select>
        <button className="pt-btn pt-btn-sm" type="submit">
          Ver
        </button>
      </form>

      <div className="pt-kpis ct-kpis">
        <div className="pt-kpi">
          <div className="pt-kpi-label">Contactos hechos</div>
          <div className="pt-kpi-value">{s.hechos}</div>
          <div className="pt-kpi-sub">de {s.programados} programados</div>
        </div>
        <div className="pt-kpi">
          <div className="pt-kpi-label">Contacto efectivo {s.tasa.intentos > 0 && s.tasa.muestraPequena && <Muestra n={s.tasa.intentos} />}</div>
          <div className="pt-kpi-value">
            <TasaValor t={s.tasa} />
          </div>
          <div className="pt-kpi-sub">{s.tasa.intentos ? `${s.tasa.efectivos} de ${s.tasa.intentos} intentos` : "sin intentos registrados"}</div>
        </div>
        <div className={`pt-kpi ${d.sinProximoPaso.length ? "ct-kpi-warn" : ""}`}>
          <div className="pt-kpi-label">Sin próximo paso</div>
          <div className="pt-kpi-value">{d.sinProximoPaso.length}</div>
          <div className="pt-kpi-sub">empresas, hoy</div>
        </div>
        <div className={`pt-kpi ${d.atrasadas ? "ct-kpi-bad" : ""}`}>
          <div className="pt-kpi-label">Atrasadas</div>
          <div className="pt-kpi-value">{d.atrasadas}</div>
          <div className="pt-kpi-sub">tareas, hoy</div>
        </div>
      </div>
      <p className="pt-small pt-muted ct-note">
        Semana del {dm(s.start)} al {dm(s.end)}
        {actual ? " (en curso)" : ""}. Efectivo: contestó o respondió, sobre las llamadas, WhatsApp y correos con resultado.
      </p>

      <div className="tb-grid2 ct-grid">
        <div>
          <h3>Por tipo</h3>
          <TipoRows s={s} />
          <p className="pt-small pt-muted">Hechos de programados.</p>
        </div>
        <VisitasBlock v={s.visitas} />
      </div>

      {equipo && d.vendedores.length > 0 && (
        <>
          <h3>Por vendedor</h3>
          <div className="tb-vendors">
            {d.vendedores.map((v) => (
              <Link key={v.user.id} className="tb-vendor" href={href({ ...q, vendedor: v.user.id }, { semana: actual ? null : s.start })}>
                <div className="tb-vendor-head">
                  <strong>{v.user.nombre}</strong>
                  <span className="pt-row" style={{ gap: "0.3rem" }}>
                    {v.atrasadas > 0 && <span className="pt-tag ct-tag-bad">{v.atrasadas === 1 ? "1 atrasada" : `${v.atrasadas} atrasadas`}</span>}
                    {v.sinProximoPaso > 0 && <span className="pt-tag ct-tag-warn">{v.sinProximoPaso} sin paso</span>}
                  </span>
                </div>
                <div className="ct-vendor-nums">
                  <span>
                    <b>{v.semana.hechos}</b> <span className="pt-muted">de {v.semana.programados} contactos</span>
                  </span>
                  <span>
                    <b>
                      <TasaValor t={v.semana.tasa} />
                    </b>{" "}
                    <span className="pt-muted">efectivo{v.semana.tasa.intentos > 0 && v.semana.tasa.muestraPequena ? ` (muestra pequeña: ${v.semana.tasa.intentos})` : ""}</span>
                  </span>
                  <span>
                    <b>{v.semana.visitas.realizadas}</b> <span className="pt-muted">de {v.semana.visitas.programadas} visitas</span>
                  </span>
                </div>
                <div className="pt-small pt-muted">
                  {TIPOS_CONTACTO.filter((t) => t !== "visita")
                    .map((t) => `${TIPO_CONTACTO_LABEL[t]} ${v.semana.porTipo[t].hechos}/${v.semana.porTipo[t].programados}`)
                    .join(" · ")}
                  {v.semana.visitas.noRealizadas > 0 && ` · ${v.semana.visitas.noRealizadas === 1 ? "1 visita no realizada" : `${v.semana.visitas.noRealizadas} visitas no realizadas`}`}
                  {v.semana.visitas.reprogramadas > 0 && ` · ${v.semana.visitas.reprogramadas === 1 ? "1 reprogramada" : `${v.semana.visitas.reprogramadas} reprogramadas`}`}
                </div>
              </Link>
            ))}
          </div>
        </>
      )}

      <h3>Últimas 8 semanas</h3>
      <ul className="ct-rows ct-weeks">
        {[...d.semanas].reverse().map((w) => (
          <li key={w.start} className={w.start === s.start ? "ct-current" : undefined}>
            <Link className="ct-row-label" href={href(q, { semana: w === d.semanas[d.semanas.length - 1] ? null : w.start })}>
              {dm(w.start)}
            </Link>
            <span className="ct-row-bar">
              <HBar value={w.hechos} max={maxSemana} title={`Semana del ${dm(w.start)}: ${w.hechos} hechos de ${w.programados} programados`} />
            </span>
            <span className="ct-row-num">
              <b>{w.hechos}</b> <span className="pt-muted">de {w.programados}</span>
              {w.tasa.pct !== null && <span className="pt-muted"> · {w.tasa.pct} %</span>}
            </span>
          </li>
        ))}
      </ul>

      <h3>
        Embudo <span className="pt-muted pt-small">· 8 semanas, empresas</span> {d.embudoMuestraPequena && d.embudo[0].empresas > 0 && <Muestra n={d.embudo[0].empresas} />}
      </h3>
      {d.embudo[0].empresas === 0 ? (
        <p className="pt-small pt-muted">Aún no hay contactos registrados. Se registran desde la Agenda con «¿Cómo te fue?».</p>
      ) : (
        <ol className="ct-rows ct-funnel">
          {d.embudo.map((e) => (
            <li key={e.id}>
              <span className="ct-row-label">{e.etiqueta}</span>
              <span className="ct-row-bar">
                <HBar value={e.empresas} max={maxEmbudo} title={`${e.etiqueta}: ${e.empresas}`} />
              </span>
              <span className="ct-row-num">
                <b>{e.empresas}</b>
                {e.pctAnterior !== null && !d.embudoMuestraPequena && <span className="pt-muted"> · {e.pctAnterior} %</span>}
              </span>
            </li>
          ))}
        </ol>
      )}
      <p className="pt-small pt-muted">Cada paso cuenta las empresas que llegaron al menos hasta ahí{d.embudoMuestraPequena ? "" : "; el % es sobre el paso anterior"}.</p>

      {d.sinProximoPaso.length > 0 && (
        <details className="pt-small ct-sinpaso">
          <summary>Empresas sin próximo paso ({d.sinProximoPaso.length})</summary>
          <ul className="pt-list">
            {d.sinProximoPaso.slice(0, 20).map((c) => (
              <li key={c.companyId}>
                <Link className="pt-company-link" href={`/portal/empresas/${c.companyId}`}>
                  {c.razonSocial}
                </Link>
                {equipo && <span className="pt-muted"> · {d.vendedores.find((v) => v.user.id === c.userId)?.user.nombre ?? ""}</span>}
              </li>
            ))}
            {d.sinProximoPaso.length > 20 && <li className="pt-muted">…y {d.sinProximoPaso.length - 20} más</li>}
          </ul>
        </details>
      )}
    </section>
  );
}
