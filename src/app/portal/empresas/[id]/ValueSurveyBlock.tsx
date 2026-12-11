/**
 * Corrida N — "Encuesta de valor" en la ficha de la empresa: su respuesta resumida (qué valora y cómo nos evalúa, NPS,
 * qué le falta para comprar más, otros proveedores y marcas, parte de la compra), una por persona si respondieron
 * varias. Sin respuestas no se muestra. Sin las de prueba. El detalle lo ven el vendedor dueño, supervisor y
 * administrador (y cualquiera si la empresa no tiene dueño); el resto ve solo cuántas respuestas hay.
 * Como SalesHistory y MatchBlock: la página carga los datos (loadValueSurveyBlock) y el bloque es síncrono.
 */
import type { Company, PortalStore, PortalUser, ValueSurveyResponse } from "@/lib/portal/store/types";
import { npsGroup } from "@/lib/portal/survey/summary";
import { atributoLabel, loadValorConfig, opcionLabel } from "@/lib/portal/survey/valor/config";
import { parseCompetitors } from "@/lib/portal/survey/valor/competitors";
import { canSeeValorCompany } from "@/lib/portal/survey/valor/dataset";
import { cargoDe } from "@/lib/portal/survey/valor/themes";
import { formatLimaShort } from "@/lib/portal/ui/time";
import { ATENCION_LABELS, canSeeAtencionDetail, destacaLabel, mejorarLabel, stripValorAtencion } from "@/lib/portal/survey/atencion";
import "../../encuestas/resultados/resultados.css";

const GROUP = { promotor: "promotor", pasivo: "pasivo", detractor: "detractor" };

export interface ValueSurveyBlockData {
  company: Company;
  responses: ValueSurveyResponse[];
  /** false: solo cuántas respuestas hay. */
  detalle: boolean;
  /** Corrida M: cuándo se invitó a la empresa (la primera invitación registrada), y si ve la atención del asesor. */
  invitadaAt?: Date | null;
  atencion?: boolean;
}

/** null si la empresa no tiene respuestas reales (las de prueba no cuentan). */
export async function loadValueSurveyBlock(store: Pick<PortalStore, "listValueResponses" | "listValueInvites">, company: Company, user: PortalUser): Promise<ValueSurveyBlockData | null> {
  const [raw, invites] = await Promise.all([store.listValueResponses({ companyId: company.id }), store.listValueInvites({ companyIds: [company.id] }).catch(() => [])]);
  if (!raw.length) return null;
  // corrida M: la atención del asesor de cada respuesta solo la ven supervisor y administrador
  const atencion = canSeeAtencionDetail(user);
  const responses = atencion ? raw : raw.map((r) => ({ ...r, answers: stripValorAtencion(r.answers) }));
  return { company, responses, detalle: canSeeValorCompany(user, company) || company.ownerUserId === null, invitadaAt: invites[0]?.createdAt ?? null, atencion };
}

export function ValueSurveyBlock({ data }: { data: ValueSurveyBlockData | null }) {
  if (!data) return null;
  const { company, responses } = data;
  const cfg = loadValorConfig();
  const completas = responses.filter((r) => r.estado === "completa").length;
  const head = (
    <div className="pt-section-head">
      <h2 id="encuesta-valor-title">Encuesta de valor</h2>
      <span className="pt-muted pt-small">
        {data.invitadaAt ? `Invitada el ${formatLimaShort(data.invitadaAt)} · ` : ""}
        {responses.length} persona{responses.length === 1 ? "" : "s"} · {completas} completa{completas === 1 ? "" : "s"}
      </span>
    </div>
  );
  if (!data.detalle) {
    return (
      <section className="pt-card vr" id="encuesta-valor" aria-labelledby="encuesta-valor-title">
        {head}
        <p className="pt-small pt-muted">El detalle lo ven el vendedor de la empresa y el supervisor.</p>
      </section>
    );
  }
  return (
    <section className="pt-card vr" id="encuesta-valor" aria-labelledby="encuesta-valor-title">
      {head}
      {responses.map((r) => {
        const a = r.answers;
        const comp = a.competidores?.trim() ? parseCompetitors(a.competidores) : null;
        const falta = (a.masCompra ?? []).map((id) => (id === "otro" && a.masCompraOtro?.trim() ? a.masCompraOtro.trim() : opcionLabel("masCompra", id, cfg)));
        return (
          <div key={r.id} className="vr-person">
            <div>
              <strong>{cargoDe({ r, company }, cfg)}</strong>{" "}
              <span className="pt-muted pt-small">
                {r.estado === "completa" ? `respondió el ${formatLimaShort(r.completedAt ?? r.updatedAt)}` : `a medias (${formatLimaShort(r.updatedAt)})`}
              </span>
            </div>
            <dl>
              {a.mas?.length ? (
                <>
                  <dt>Qué valora</dt>
                  <dd>{a.mas.map((id) => `${atributoLabel(id, cfg)}${typeof a.notas?.[id] === "number" ? ` (nos da ${a.notas[id]}/5)` : ""}`).join(" · ")}</dd>
                </>
              ) : null}
              {a.menos?.length ? (
                <>
                  <dt>Le importa menos</dt>
                  <dd>{a.menos.map((id) => atributoLabel(id, cfg)).join(" · ")}</dd>
                </>
              ) : null}
              {data.atencion && typeof a.atencion === "number" ? (
                <>
                  <dt>Atención del asesor</dt>
                  <dd>
                    <strong>{a.atencion}/5</strong> ({ATENCION_LABELS[a.atencion]})
                    {a.atencionDestaca?.length ? ` · destaca: ${a.atencionDestaca.map(destacaLabel).join(", ")}` : ""}
                    {a.atencionMejorar?.length ? ` · debería mejorar: ${a.atencionMejorar.map(mejorarLabel).join(", ")}` : ""}
                    {a.atencionComentario ? ` · «${a.atencionComentario}»` : ""}
                  </dd>
                </>
              ) : null}
              {typeof a.nps === "number" ? (
                <>
                  <dt>Recomendación</dt>
                  <dd>
                    <strong>{a.nps}/10</strong> <span className="pt-muted">({GROUP[npsGroup(a.nps)]})</span>
                    {a.npsPorque ? ` · «${a.npsPorque}»` : ""}
                  </dd>
                </>
              ) : null}
              {falta.length ? (
                <>
                  <dt>Para comprar más</dt>
                  <dd>{falta.join(" · ")}</dd>
                </>
              ) : null}
              {a.participacion ? (
                <>
                  <dt>Parte de su compra</dt>
                  <dd>{opcionLabel("participacion", a.participacion, cfg)}</dd>
                </>
              ) : null}
              {comp ? (
                <>
                  <dt>Otros proveedores</dt>
                  <dd>
                    «{a.competidores!.trim()}»
                    {comp.marcas.length ? <span className="pt-muted"> · marcas: {comp.marcas.join(", ")}</span> : null}
                  </dd>
                </>
              ) : null}
              {a.extranaria ? (
                <>
                  <dt>Extrañaría</dt>
                  <dd>«{a.extranaria}»</dd>
                </>
              ) : null}
              {a.inspeccion === "si" ? (
                <>
                  <dt>Inspección gratuita</dt>
                  <dd>
                    <strong>La pidió</strong>
                    {[a.inspeccionNombre, a.inspeccionCelular, a.inspeccionHorario].filter(Boolean).length ? `: ${[a.inspeccionNombre, a.inspeccionCelular, a.inspeccionHorario].filter(Boolean).join(" · ")}` : ""}
                  </dd>
                </>
              ) : null}
            </dl>
          </div>
        );
      })}
    </section>
  );
}
