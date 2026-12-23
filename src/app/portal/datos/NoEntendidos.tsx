/**
 * Corrida T (parte C, 2e) — "Lo que el bot no entendió" en /portal/datos (solo el administrador): los mensajes más
 * frecuentes de los últimos 30 días con lo que hizo el bot y la acción "Enseñar" (frase = significado, va al vocabulario
 * aprendido). Los dictados que parecen un error de transcripción (Deepgram oyó otro nombre) van aparte.
 */
import type { GrupoNoEntendido, PantallaNoEntendidos } from "@/lib/portal/bot/interprete/aprender";
import { terminoDe } from "@/lib/portal/bot/interprete/aprender";
import type { NoEntendidoResolucion } from "@/lib/portal/store/types";
import { formatLimaShort, formatLimaTime } from "@/lib/portal/ui/time";
import { ensenarNoEntendidoAction } from "./no-entendidos-actions";

const QUE_HIZO: Record<NoEntendidoResolucion, string> = {
  comando: "El asistente lo interpretó",
  respuesta: "Lo tomó como respuesta a su pregunta",
  aclaracion: "Preguntó qué quería hacer",
  fuera_de_tema: "Fuera de tema",
  sugerencias: "Ofreció opciones parecidas",
  aprendido: "Lo entendió con lo enseñado",
  nada: "No lo entendió",
};

function Grupo({ g, transcripcion }: { g: GrupoNoEntendido; transcripcion: boolean }) {
  const confirm = [g.confirmados ? `${g.confirmados} confirmado${g.confirmados === 1 ? "" : "s"}` : "", g.rechazados ? `${g.rechazados} rechazado${g.rechazados === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
  return (
    <li className="dt-ne-item">
      <p className="dt-detalle">«{g.texto}»</p>
      <p className="dt-nota">
        {g.veces} {g.veces === 1 ? "vez" : "veces"} · {g.vendedores} {g.vendedores === 1 ? "persona" : "personas"} · última {formatLimaShort(g.ultimo)} {formatLimaTime(g.ultimo)}
        {g.voz ? " · por voz" : ""}
      </p>
      <p className="dt-nota">
        {QUE_HIZO[g.resolucion]}
        {confirm ? ` (${confirm})` : ""}.{g.ensenadoComo ? ` Enseñado: «${g.ensenadoComo}».` : ""}
      </p>
      <form action={ensenarNoEntendidoAction} className="dt-form dt-ne-form">
        <input type="hidden" name="ids" value={g.ids.join(",")} />
        <label className="dt-ne-field">
          <span className="pt-small">{transcripcion ? "Lo que oyó" : "Frase"}</span>
          <input name="termino" defaultValue={terminoDe(g.texto)} maxLength={80} required />
        </label>
        <label className="dt-ne-field">
          <span className="pt-small">Significa</span>
          <input name="significado" defaultValue={g.ensenadoComo ?? ""} placeholder={transcripcion ? "el nombre bien escrito" : "por ejemplo: agenda"} maxLength={120} required />
        </label>
        <button className="pt-btn" style={{ minHeight: 44 }} type="submit">
          Enseñar
        </button>
      </form>
    </li>
  );
}

export function NoEntendidosCard({ data }: { data: PantallaNoEntendidos }) {
  const estado = data.escritos.length || data.transcripcion.length ? "desactualizado" : "al_dia";
  return (
    <article className="pt-card dt-card dt-ne" id="no-entendidos" data-estado={estado} aria-labelledby="dt-no-entendidos">
      <div className="dt-head">
        <h3 id="dt-no-entendidos">Lo que el bot no entendió</h3>
        <span className="dt-badge" data-estado={estado}>
          {data.total ? `${data.total} en 30 días` : "Nada en 30 días"}
        </span>
      </div>
      <p className="dt-que">
        Los mensajes que las reglas del bot no entendieron, los más frecuentes primero. «Enseñar» le dice al bot qué significa esa frase (por ejemplo «agenda»)
        y la próxima vez la entiende solo.
      </p>
      {data.escritos.length > 0 ? (
        <ul className="dt-ne-list">
          {data.escritos.map((g) => (
            <Grupo key={g.clave} g={g} transcripcion={false} />
          ))}
        </ul>
      ) : (
        <p className="dt-nota">No hay mensajes sin entender.</p>
      )}
      <h4 className="dt-ne-sub">Posibles errores de transcripción (voz)</h4>
      <p className="dt-que">Notas de voz donde se oyó un nombre parecido a una empresa. Enseña cómo se oye y cómo se escribe (por ejemplo «septa bus» = «ZBUSS»).</p>
      {data.transcripcion.length > 0 ? (
        <ul className="dt-ne-list">
          {data.transcripcion.map((g) => (
            <Grupo key={g.clave} g={g} transcripcion />
          ))}
        </ul>
      ) : (
        <p className="dt-nota">Ninguno.</p>
      )}
    </article>
  );
}
