/**
 * Corrida M — pregunta "¿Cómo califica la atención de su asesor comercial?" (1–5, opcional) con sus ramas: 4–5 "¿Qué
 * destaca?" y 1–3 "¿Qué debería mejorar?" + una línea libre. Sin el nombre del asesor (la encuesta la firma Postventa).
 * Las ramas se muestran con CSS :has (encuesta.css); funciona sin JavaScript. La usan la encuesta de entrega y el cierre
 * de la encuesta de valor.
 */
import {
  ATENCION_COMENTARIO_PREGUNTA,
  ATENCION_DESTACA,
  ATENCION_DESTACA_PREGUNTA,
  ATENCION_LABELS,
  ATENCION_MEJORAR,
  ATENCION_MEJORAR_PREGUNTA,
  ATENCION_PREGUNTA,
  MAX_ATENCION_COMENTARIO,
} from "@/lib/portal/survey/atencion";

export interface AtencionDefaults {
  atencion?: number | null;
  destaca?: string[];
  mejorar?: string[];
  comentario?: string | null;
}

export function AtencionQuestion({ num, defaults = {}, legendClass }: { num?: number; defaults?: AtencionDefaults; legendClass?: string }) {
  return (
    <fieldset className="sv-q sv-at">
      <legend className={legendClass}>
        {num !== undefined && <span className="sv-num">{num}</span>}
        {ATENCION_PREGUNTA} <span className="sv-muted sv-small">(opcional)</span>
      </legend>
      <div className="sv-scale sv-scale-5">
        {[1, 2, 3, 4, 5].map((n) => (
          <label className="sv-opt" key={n}>
            <input type="radio" name="atencion" value={n} defaultChecked={defaults.atencion === n} aria-label={`${n} · ${ATENCION_LABELS[n]}`} />
            <span>{n}</span>
          </label>
        ))}
      </div>
      <div className="sv-scale-ends">
        <span>1 · {ATENCION_LABELS[1]}</span>
        <span>5 · {ATENCION_LABELS[5]}</span>
      </div>
      <div className="sv-at-rama sv-at-destaca">
        <p className="sv-at-sub">{ATENCION_DESTACA_PREGUNTA}</p>
        <div className="sv-checks" data-max="2">
          {ATENCION_DESTACA.map((o) => (
            <label className="sv-check" key={o.id}>
              <input type="checkbox" name="atencionDestaca" value={o.id} defaultChecked={defaults.destaca?.includes(o.id)} />
              {o.label}
            </label>
          ))}
        </div>
      </div>
      <div className="sv-at-rama sv-at-mejorar">
        <p className="sv-at-sub">{ATENCION_MEJORAR_PREGUNTA}</p>
        <div className="sv-checks" data-max="2">
          {ATENCION_MEJORAR.map((o) => (
            <label className="sv-check" key={o.id}>
              <input type="checkbox" name="atencionMejorar" value={o.id} defaultChecked={defaults.mejorar?.includes(o.id)} />
              {o.label}
            </label>
          ))}
        </div>
        <label className="sv-small sv-muted" style={{ display: "block", marginTop: "0.6rem" }}>
          {ATENCION_COMENTARIO_PREGUNTA}
          <input type="text" name="atencionComentario" maxLength={MAX_ATENCION_COMENTARIO} defaultValue={defaults.comentario ?? ""} />
        </label>
      </div>
    </fieldset>
  );
}
