/**
 * Corrida M — bloques de presentación de la encuesta de entrega (puros, sin JavaScript): indicadores en tarjetas, barras de
 * "lo más valorado", comentarios con empresa y fecha, respuestas nuevas, atención del vendedor y tasa por firma.
 * Mismo lenguaje que los resultados de la encuesta de valor: número grande, etiqueta corta, contexto en gris, barras
 * simples y "muestra pequeña (n)" con pocos datos.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import type { AtencionSeller } from "@/lib/portal/survey/atencion";
import type { SurveyNoticeItem } from "@/lib/portal/survey/seen";
import { surveyNoticeText } from "@/lib/portal/survey/seen";
import type { EntregaResults, FirmaRate } from "@/lib/portal/survey/summary";
import { formatLimaShort } from "@/lib/portal/ui/time";

const nf1 = new Intl.NumberFormat("es-PE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const signed = (n: number) => (n > 0 ? `+${n}` : `${n}`);

export function Muestra({ n, min = 5 }: { n: number; min?: number }) {
  if (n >= min) return null;
  return <span className="en-muestra">muestra pequeña ({n})</span>;
}

function Kpi({ label, value, sub, children }: { label: string; value: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="en-kpi">
      <div className="en-kpi-value">{value}</div>
      <div className="en-kpi-label">{label}</div>
      {sub ? <div className="en-kpi-sub">{sub}</div> : null}
      {children}
    </div>
  );
}

/** Respuestas · Recomendación (NPS con su barra) · Satisfacción con la entrega · Autorizan ser referencia. */
export function EntregaKpis({ r }: { r: EntregaResults }) {
  const s = r.summary;
  const n = s.respuestas;
  const w = (k: number) => `${(k / Math.max(1, n)) * 100}%`;
  return (
    <div className="en-kpis" aria-label="Indicadores de la encuesta de entrega">
      <Kpi label="Respuestas" value={n} sub={r.tasa !== null ? `${r.tasa}% de ${plural(r.enviadas, "enviada", "enviadas")}` : "sin encuestas enviadas"} />
      <Kpi label="Recomendación (NPS)" value={s.nps === null ? "—" : signed(s.nps)} sub={n ? `${s.promotores} promotores · ${s.pasivos} pasivos · ${s.detractores} detractores` : "sin respuestas"}>
        {n > 0 && (
          <div className="en-stack" aria-hidden="true">
            <span className="en-bad" style={{ width: w(s.detractores) }} />
            <span className="en-mid" style={{ width: w(s.pasivos) }} />
            <span className="en-good" style={{ width: w(s.promotores) }} />
          </div>
        )}
        <Muestra n={n} />
      </Kpi>
      <Kpi label="Satisfacción con la entrega" value={s.satisfaccion === null ? "—" : `${nf1.format(s.satisfaccion)}/5`} sub="promedio">
        <Muestra n={n} />
      </Kpi>
      <Kpi label="Autorizan ser referencia" value={r.pctReferencia === null ? "—" : `${r.pctReferencia}%`} sub={n ? `${s.referencias} de ${n}` : undefined}>
        <Muestra n={n} />
      </Kpi>
    </div>
  );
}

export function ValoradoBars({ r }: { r: EntregaResults }) {
  const n = r.summary.respuestas;
  if (!r.summary.valorado.length) return <p className="pt-muted pt-small">Aún nadie eligió qué valora más.</p>;
  return (
    <ul className="en-bars">
      {r.summary.valorado.map((v) => (
        <li key={v.id} className="en-bar-row">
          <span>{v.opcion}</span>
          <span className="pt-small pt-muted">
            {v.veces} de {n}
          </span>
          <span className="en-bar" aria-hidden="true">
            <span style={{ width: `${(v.veces / Math.max(1, n)) * 100}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

export function Comentarios({ items }: { items: { texto: string; empresa: string; companyId: number; fecha: Date }[] }) {
  if (!items.length) return <p className="pt-muted pt-small">Sin comentarios todavía.</p>;
  return (
    <ul className="en-list">
      {items.map((c, i) => (
        <li key={i}>
          <div>«{c.texto}»</div>
          <div className="en-meta">
            <Link href={`/portal/empresas/${c.companyId}#encuestas`}>{c.empresa}</Link> · {formatLimaShort(c.fecha)}
          </div>
        </li>
      ))}
    </ul>
  );
}

const GRUPO_LABEL = { promotor: "Promotor", pasivo: "Pasivo", detractor: "Detractor" } as const;

export function NuevasList({ items, max = 8 }: { items: SurveyNoticeItem[]; max?: number }) {
  return (
    <ul className="en-list">
      {items.slice(0, max).map((i) => (
        <li key={`${i.kind}:${i.responseId}`} className="en-nueva">
          <div style={{ minWidth: 0 }}>
            <div>
              {i.atenderHoy && <span className="en-tag en-tag-hoy">Atender hoy</span>}
              {i.grupo && <span className={`en-tag en-tag-${i.grupo}`}>{GRUPO_LABEL[i.grupo]}</span>}
            </div>
            <div>{surveyNoticeText(i)}</div>
            <div className="en-meta">{formatLimaShort(i.at)}</div>
          </div>
          {i.companyId !== null && (
            <Link className="pt-btn pt-btn-sm" href={`/portal/empresas/${i.companyId}#encuestas`}>
              Ver
            </Link>
          )}
        </li>
      ))}
      {items.length > max && <li className="pt-small pt-muted">…y {items.length - max} más</li>}
    </ul>
  );
}

/**
 * Atención del vendedor. Supervisor/administrador: una fila por vendedor con promedio, n, temas y comentarios. Vendedor:
 * solo su promedio y los temas agregados (sin clientes ni comentarios).
 */
export function AtencionBlock({ sellers, nombre, detalle }: { sellers: AtencionSeller[]; nombre: (id: number | null) => string; detalle: boolean }) {
  if (!sellers.length) return <p className="pt-muted pt-small">{detalle ? "Aún no hay calificaciones de la atención." : "Aún no hay calificaciones de tu atención."}</p>;
  return (
    <ul className="en-list">
      {sellers.map((s) => (
        <li key={String(s.userId)}>
          <div className="en-nueva">
            <strong>{detalle ? nombre(s.userId) : "Tu atención"}</strong>
            <span>
              <span className="en-kpi-value" style={{ fontSize: "1.3rem" }}>
                {nf1.format(s.promedio)}
              </span>
              <span className="pt-muted pt-small">/5 · {plural(s.n, "respuesta", "respuestas")}</span>
            </span>
          </div>
          <Muestra n={s.n} />
          {s.destaca.length > 0 && <div className="pt-small">Destacan: {s.destaca.map((t) => `${t.label} (${t.veces})`).join(", ")}</div>}
          {s.mejorar.length > 0 && <div className="pt-small">Piden mejorar: {s.mejorar.map((t) => `${t.label} (${t.veces})`).join(", ")}</div>}
          {detalle && s.comentarios.length > 0 && (
            <ul className="pt-small" style={{ margin: "0.3rem 0 0", paddingLeft: "1.1rem" }}>
              {s.comentarios.slice(0, 5).map((c, i) => (
                <li key={i}>
                  «{c.texto}» <span className="pt-muted">{formatLimaShort(c.at)}</span>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

export function FirmaRates({ rows }: { rows: FirmaRate[] }) {
  if (!rows.length) return null;
  return (
    <ul className="en-bars">
      {rows.map((f) => (
        <li key={f.firma} className="en-bar-row">
          <span>{f.firma}</span>
          <span className="pt-small pt-muted">
            {f.tasa === null ? "—" : `${f.tasa}%`} · {f.respondidas} de {f.enviadas}
          </span>
          <span className="en-bar" aria-hidden="true">
            <span style={{ width: `${f.tasa ?? 0}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}
