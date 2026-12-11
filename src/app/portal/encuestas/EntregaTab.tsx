/**
 * Corrida N, punto 5 — pestaña "Después de cada entrega": la encuesta de satisfacción (tipo `entrega`).
 *
 * Corrida M: responde "¿cómo vamos?" con indicadores, no con párrafos: tarjetas (Respuestas y tasa sobre enviadas ·
 * Recomendación con su barra · Satisfacción con la entrega · Autorizan ser referencia), "Lo más valorado" en barras y los
 * comentarios con empresa y fecha; con menos de 5 respuestas, "muestra pequeña (n)". Atención del vendedor (supervisor y administrador: por vendedor con comentarios; vendedor: solo su promedio y
 * los temas, sin clientes). Tasa de respuesta por firma. El administrador edita la firma (con vista previa) y ve, plegado,
 * el estado del envío automático.
 *
 * Consultas: una tanda en paralelo (encuestas, respuestas, respuestas de valor, usuarios) + las empresas de los
 * comentarios; la firma (administrador) llega aparte.
 */
import { Suspense } from "react";
import { canSeeAll } from "@/lib/portal/auth/permissions";
import { getPortalStore } from "@/lib/portal/store";
import type { PortalUser } from "@/lib/portal/store/types";
import { atencionFor, atencionRowsFromEntrega, atencionRowsFromValor } from "@/lib/portal/survey/atencion";
import { FIRMA_MAX, firmaLine, firmaSubject, loadSurveyFirma } from "@/lib/portal/survey/encuestas-config";
import { forwardText, invitationSubject } from "@/lib/portal/survey/messages";
import { entregaResults } from "@/lib/portal/survey/summary";
import { deliverySurveyStatus } from "@/lib/portal/survey/valor/invites-entrega";
import { addDays } from "@/lib/portal/ui/time";
import { Flash } from "../_components/bits";
import { saveFirmaAction } from "./entrega-actions";
import { AtencionBlock, Comentarios, EntregaKpis, FirmaRates, ValoradoBars } from "./EntregaBlocks";

type Sp = Record<string, string | string[] | undefined>;
const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export async function EntregaTab({ user, searchParams = {} }: { user: PortalUser; searchParams?: Sp }) {
  const store = await getPortalStore();
  const all = canSeeAll(user);
  const admin = user.activo && user.rol === "admin";
  const ownerUserId = all ? undefined : user.id;
  const now = new Date();
  const since = new Date(now.getTime());
  since.setUTCMonth(since.getUTCMonth() - 12);
  const [surveys, responses, valor, users] = await Promise.all([
    store.listSurveys({ ownerUserId, since }),
    store.listSurveyResponses({ ownerUserId, since }),
    store.listValueResponses({ ...(all ? {} : { ownerUserId: user.id }), estado: "completa" }),
    store.listUsers(),
  ]);
  const r = entregaResults(surveys, responses, { maxComentarios: 10 });
  const ids = [...new Set(r.summary.comentarios.map((c) => c.companyId))];
  const names = new Map((ids.length ? await store.getCompaniesByIds(ids) : []).map((c) => [c.id, c.razonSocial]));
  const comentarios = r.summary.comentarios.map((c) => ({ ...c, empresa: names.get(c.companyId) ?? `empresa ${c.companyId}` }));
  const atencion = atencionFor(user, [...atencionRowsFromEntrega(responses), ...atencionRowsFromValor(valor.filter((v) => (v.completedAt ?? v.updatedAt) >= since))]);
  const nombre = (id: number | null) => (id === null ? "Sin vendedor" : (users.find((u) => u.id === id)?.nombre ?? `usuario ${id}`));
  const st = deliverySurveyStatus();

  return (
    <div className="pt-stack">
      <Flash aviso={str(searchParams.aviso)} error={str(searchParams.error)} />

      <section className="pt-card" aria-labelledby="enc-como-vamos">
        <div className="pt-section-head">
          <h2 id="enc-como-vamos">¿Cómo vamos?</h2>
          <span className="pt-muted pt-small">Últimos 12 meses · {all ? "todas las empresas" : "tus empresas"}</span>
        </div>
        <EntregaKpis r={r} />
      </section>

      <section className="pt-card" aria-labelledby="enc-valorado">
        <h2 id="enc-valorado">Lo más valorado</h2>
        <ValoradoBars r={r} />
      </section>

      <section className="pt-card" aria-labelledby="enc-comentarios">
        <h2 id="enc-comentarios">Comentarios</h2>
        <Comentarios items={comentarios} />
      </section>

      <section className="pt-card" aria-labelledby="enc-atencion">
        <div className="pt-section-head">
          <h2 id="enc-atencion">Atención del vendedor</h2>
          <span className="pt-muted pt-small">{all ? "por vendedor" : "solo tú la ves; no se muestra qué cliente puso cada nota"}</span>
        </div>
        <AtencionBlock sellers={atencion} nombre={nombre} detalle={all} />
      </section>

      {all && r.porFirma.length > 0 && (
        <section className="pt-card" aria-labelledby="enc-firmas">
          <h2 id="enc-firmas">Tasa de respuesta por firma</h2>
          <FirmaRates rows={r.porFirma} />
        </section>
      )}

      {/* la firma llega aparte (Suspense): no suma al contenido principal */}
      {admin && (
        <Suspense fallback={null}>
          <FirmaEditor />
        </Suspense>
      )}

      {admin && (
        <details className={`pt-card inv-card en-fold${st.auto ? "" : " inv-off"}`}>
          <summary>Envío automático: {st.auto ? "encendido" : "apagado"}</summary>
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
        </details>
      )}
    </div>
  );
}

/** Firma de las encuestas (solo el administrador): editable sin desplegar, con vista previa del mensaje, el asunto y el remitente. */
export async function FirmaEditor() {
  const firma = await loadSurveyFirma(await getPortalStore());
  const preview = forwardText({ razonSocial: "TRANSPORTES EJEMPLO S.A.C.", url: "https://…/encuesta/…", expiresAt: addDays(new Date(), 30), contactName: "Ana", firma });
  return (
    <section className="pt-card" id="firma" aria-labelledby="enc-firma">
      <h2 id="enc-firma">Firma de las encuestas</h2>
      <p className="pt-small pt-muted">Va en el mensaje de WhatsApp, el correo, el asunto y la página de la encuesta. Nunca el nombre del vendedor.</p>
      <form action={saveFirmaAction} className="pt-stack" style={{ gap: "0.5rem" }}>
        <label className="pt-field">
          Nombre de la firma
          <input name="nombre" defaultValue={firma.nombre} maxLength={FIRMA_MAX} required />
        </label>
        <label className="pt-field">
          Cargo o área
          <input name="area" defaultValue={firma.area} maxLength={FIRMA_MAX} />
        </label>
        <label className="pt-field">
          Nombre visible del remitente del correo
          <input name="remitente" defaultValue={firma.remitente} maxLength={FIRMA_MAX} required />
        </label>
        <div className="pt-small pt-muted">Vista previa (firma guardada): {firmaLine(firma)}</div>
        <div className="pt-small pt-muted">Asunto: {invitationSubject(firma)}</div>
        <div className="pt-small pt-muted">Remitente: {firma.remitente}</div>
        <pre className="en-firma-prev">{preview}</pre>
        <div className="pt-small pt-muted">Encuesta de valor, asunto: {firmaSubject(firma, "3 minutos para ayudarnos a atenderlo mejor")}</div>
        <div>
          <button className="pt-btn pt-btn-primary" type="submit">
            Guardar firma
          </button>
        </div>
      </form>
    </section>
  );
}
