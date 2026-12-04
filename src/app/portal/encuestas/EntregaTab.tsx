/**
 * Corrida N, punto 5 — pestaña "Después de cada entrega": la encuesta de satisfacción que ya existía (tipo `entrega`), sin
 * cambiar su comportamiento. Resultados con loadSurveySummary y el bloque del tablero (vendedor: sus empresas; supervisor y
 * admin: todas) y el estado del envío automático (SURVEY_AUTO), qué lo dispara y por qué canal sale hoy.
 */
import { canSeeAll } from "@/lib/portal/auth/permissions";
import { getPortalStore } from "@/lib/portal/store";
import type { PortalUser } from "@/lib/portal/store/types";
import { loadSurveySummary } from "@/lib/portal/survey/summary";
import { deliverySurveyStatus } from "@/lib/portal/survey/valor/invites-entrega";
import { SurveySummary } from "../tablero/SurveySummary";

export async function EntregaTab({ user }: { user: PortalUser }) {
  const store = await getPortalStore();
  const ownerUserId = canSeeAll(user) ? undefined : user.id;
  const summary = await loadSurveySummary(store, { ownerUserId, months: 12, maxComentarios: 10 });
  const since = new Date();
  since.setUTCMonth(since.getUTCMonth() - 12);
  const surveys = await store.listSurveys({ ownerUserId, since });
  const enviadas = surveys.filter((s) => s.enviadaAt).length;
  const respondidas = surveys.filter((s) => s.respondidaAt).length;
  const st = deliverySurveyStatus();
  return (
    <div className="pt-stack">
      <p className="pt-small pt-muted">
        Encuesta corta de satisfacción con la última entrega (5 preguntas, un enlace por envío que vence). {canSeeAll(user) ? "Todas las empresas." : "Sus empresas."} Últimos 12
        meses: {enviadas} enviada{enviadas === 1 ? "" : "s"}, {respondidas} respondida{respondidas === 1 ? "" : "s"}.
      </p>
      {summary.respuestas > 0 ? <SurveySummary data={summary} /> : <p className="pt-card pt-muted">Aún no hay respuestas de esta encuesta en los últimos 12 meses.</p>}
      <section className={`pt-card inv-card${st.auto ? "" : " inv-off"}`} aria-labelledby="entrega-estado">
        <h3 id="entrega-estado">Envío automático: {st.auto ? "encendido" : "apagado"}</h3>
        <ul className="pt-small inv-status">
          {st.lineas.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
        {st.falta.length > 0 && (
          <>
            <p className="pt-small">
              <b>Para encenderla:</b>
            </p>
            <ol className="pt-small inv-status">
              {st.falta.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ol>
          </>
        )}
      </section>
    </div>
  );
}
