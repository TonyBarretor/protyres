/**
 * Corrida N — resumen imprimible de la encuesta de valor: los 5 hallazgos principales en lenguaje llano y SIN nombres de
 * clientes (por reglas, findings.ts), para el "resumen de resultados" prometido a los clientes. Respeta el alcance por rol
 * y los mismos filtros de segmento que la pestaña Resultados; con muestra insuficiente no hay hallazgos.
 * Para imprimir: el botón (con JavaScript) o el menú del navegador; el CSS de impresión oculta la barra del portal.
 */
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { getPortalStore } from "@/lib/portal/store";
import { loadValorConfig } from "@/lib/portal/survey/valor/config";
import { loadValorDataset } from "@/lib/portal/survey/valor/dataset";
import { canUseValueInvites } from "@/lib/portal/survey/valor/invites";
import { buildFindings } from "@/lib/portal/survey/valor/findings";
import { computeValorResults } from "@/lib/portal/survey/valor/metrics";
import { applySegment, parseSegment, SEGMENT_DIM_LABEL, SEGMENT_DIMS, segmentActive, segmentQuery, segmentValueLabel } from "@/lib/portal/survey/valor/segments";
import { formatLimaDay } from "@/lib/portal/ui/time";
import { PrintButton } from "./PrintButton";
import "../resultados/resultados.css";

export const metadata = { title: "Resumen de la encuesta de valor · Portal 360 Tyres" };
export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function ResumenPage({ searchParams }: Props) {
  const user = await requireUser();
  if (!canUseValueInvites(user)) notFound();
  const store = await getPortalStore();
  const cfg = loadValorConfig();
  const ds = await loadValorDataset(store, user);
  const seg = parseSegment(await searchParams);
  if (ds.scope === "propio") delete seg.vendedor;
  const res = computeValorResults(applySegment(ds.items, seg), cfg);
  const findings = buildFindings(res, cfg);
  const ctx = { cfg, users: ds.users };
  const filtros = SEGMENT_DIMS.filter((d) => seg[d]).map((d) => `${SEGMENT_DIM_LABEL[d].toLowerCase()}: ${segmentValueLabel(d, seg[d]!, ctx)}`);

  return (
    <article className="pt-card vr vr-print">
      <div className="pt-row vr-noprint" style={{ justifyContent: "space-between", marginBottom: "0.8rem" }}>
        <a href={`/portal/encuestas${segmentQuery(seg)}`}>← Volver a los resultados</a>
        <PrintButton />
      </div>
      <p className="pt-small pt-muted" style={{ margin: 0 }}>
        360 Tyres · {formatLimaDay(new Date())}
      </p>
      <h1>Lo que nos dijeron nuestros clientes</h1>
      <p className="pt-muted" style={{ marginTop: "0.3rem" }}>
        Encuesta a {res.n} clientes{segmentActive(seg) ? ` (${filtros.join("; ")})` : ""}. Gracias a todos los que respondieron.
      </p>
      {findings.length === 0 ? (
        <p className="vr-insuf">
          <b>Muestra insuficiente ({res.n})</b>: con menos de {cfg.resultados.minSegmento} respuestas completas no se sacan conclusiones.
        </p>
      ) : (
        <ol className="vr-findings">
          {findings.map((f) => (
            <li key={f.titulo}>
              <h2>{f.titulo}</h2>
              <p>{f.texto}</p>
            </li>
          ))}
        </ol>
      )}
      <p className="pt-small pt-muted" style={{ marginTop: "1.2rem" }}>
        Las respuestas se usan solo para mejorar el servicio de 360 Tyres; este resumen no incluye nombres de clientes.
      </p>
    </article>
  );
}
