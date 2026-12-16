/**
 * Corrida S, parte 3 — tarjeta "Calendario" de Avisos: cómo llega la Agenda al calendario del usuario.
 *  - Suscripción (recomendada): una dirección privada que el calendario pide solo cada cierto tiempo; botones por
 *    proveedor (enlaces directos de suscripción donde existen), copiar la dirección, pasos escritos (también Outlook
 *    clásico de escritorio con calendario "Solo este PC") y los tiempos de refresco honestos de cada uno.
 *  - Invitaciones por correo: lo de siempre (llega al instante; se acepta cada una).
 *  - Ninguno.
 * Son excluyentes: suscripción e invitación son dos calendarios distintos y el mismo evento se vería dos veces.
 * Las server actions están en calendario-actions.ts; los textos y pasos en src/lib/portal/avisos/calendario/ui.ts.
 */
import type { AvisosConfig, AvisosPrefs } from "@/lib/portal/avisos/config";
import type { PortalUser } from "@/lib/portal/store/types";
import { requestStore } from "@/lib/portal/store/request-memo";
import { PortalAuthConfigError } from "@/lib/portal/auth/tokens";
import { feedTokenDe, feedUrls } from "@/lib/portal/avisos/calendario/token";
import { avisoCalendario, PROVEEDORES, REFRESCO } from "@/lib/portal/avisos/calendario/ui";
import { guardarCalendario, quitarDireccion, regenerarDireccion } from "./calendario-actions";
import { CopiarDireccion } from "./CopiarDireccion";
import "./calendario.css";

export interface AvisosCardProps {
  user: PortalUser;
  prefs: AvisosPrefs;
  generales: AvisosConfig;
  searchParams: Record<string, string | string[] | undefined>;
}

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export async function CalendarioCard({ user, prefs, generales, searchParams }: AvisosCardProps) {
  const aviso = avisoCalendario(first(searchParams.calendario));
  const suscripcion = prefs.calendario === "suscripcion";
  let token: string | null = null;
  let sinSecreto = false;
  if (suscripcion) {
    try {
      token = await feedTokenDe(await requestStore(), user.id);
    } catch (err) {
      if (!(err instanceof PortalAuthConfigError)) throw err;
      sinSecreto = true;
    }
  }
  const urls = token ? feedUrls(token, user.nombre) : null;
  const pasos = Object.fromEntries(PROVEEDORES.map((p) => [p.id, p]));

  return (
    <section className="pt-card cal-card" aria-labelledby="calendario" id="calendario-card">
      <h2 id="calendario">Calendario</h2>
      <p className="pt-muted">Tu Agenda dentro del calendario que ya usas (Outlook, Google o el del teléfono), con aviso antes de cada visita y llamada.</p>
      {aviso && (
        <p className={`pt-notice ${aviso.ok ? "pt-success" : "pt-error"}`} role={aviso.ok ? "status" : "alert"}>
          {aviso.texto}
        </p>
      )}

      <form action={guardarCalendario} className="cal-form">
        <fieldset className="cal-fieldset">
          <legend>Cómo llega a tu calendario</legend>
          <label className="cal-opcion">
            <input type="radio" name="calendario" value="suscripcion" defaultChecked={prefs.calendario === "suscripcion"} />
            <span>
              <b>Suscripción (recomendada)</b>
              <span className="pt-muted pt-small"> Agregas una dirección una sola vez y tu calendario se actualiza solo. Los cambios pueden tardar unas horas en verse.</span>
            </span>
          </label>
          <label className="cal-opcion">
            <input type="radio" name="calendario" value="invitaciones" defaultChecked={prefs.calendario === "invitaciones"} />
            <span>
              <b>Invitaciones por correo</b>
              <span className="pt-muted pt-small"> Te llega un correo por cada evento y lo aceptas. Llega al instante.</span>
            </span>
          </label>
          <label className="cal-opcion">
            <input type="radio" name="calendario" value="no" defaultChecked={prefs.calendario === "no"} />
            <span>
              <b>Ninguno</b>
              <span className="pt-muted pt-small"> Nada en tu calendario; solo la Agenda del portal.</span>
            </span>
          </label>
          <p className="pt-small pt-muted">Elige una sola vía: con las dos, cada evento saldría dos veces (son calendarios distintos).</p>
        </fieldset>

        <fieldset className="cal-fieldset">
          <legend>Qué entra</legend>
          <label className="cal-opcion">
            <input type="radio" name="calendarioAlcance" value="visitas" defaultChecked={prefs.calendarioAlcance === "visitas"} />
            <span>
              <b>Solo visitas</b> <span className="pt-muted pt-small">(aviso {generales.minutosAntesVisita} min antes)</span>
            </span>
          </label>
          <label className="cal-opcion">
            <input type="radio" name="calendarioAlcance" value="todo_con_hora" defaultChecked={prefs.calendarioAlcance === "todo_con_hora"} />
            <span>
              <b>Todo lo que tenga hora</b> <span className="pt-muted pt-small">(llamadas y tareas: aviso {generales.minutosAntes} min antes)</span>
            </span>
          </label>
          <label className="cal-opcion">
            <input type="checkbox" name="feedSinHora" value="1" defaultChecked={prefs.feedSinHora} />
            <span>
              Tareas sin hora como eventos de todo el día <span className="pt-muted pt-small">(solo en la suscripción)</span>
            </span>
          </label>
        </fieldset>
        <button type="submit" className="pt-btn pt-btn-primary">
          Guardar
        </button>
      </form>

      {suscripcion && sinSecreto && <p className="pt-notice pt-error">El portal aún no puede armar tu dirección: falta una configuración del servidor (avísale al administrador).</p>}

      {suscripcion && !sinSecreto && !urls && (
        <div className="cal-direccion">
          <p>Todavía no tienes dirección privada (o dejó de valer).</p>
          <form action={regenerarDireccion}>
            <button type="submit" className="pt-btn pt-btn-primary">
              Crear mi dirección
            </button>
          </form>
        </div>
      )}

      {urls && (
        <div className="cal-direccion">
          <h3>Tu dirección privada</h3>
          <p className="pt-small pt-muted">Solo lectura de tu Agenda. No la compartas: quien la tenga ve tus visitas y llamadas.</p>
          <CopiarDireccion url={urls.https} />
          <p className="pt-small pt-muted">
            Como webcal: <code className="cal-code">{urls.webcal}</code>
          </p>

          <div className="cal-botones">
            <a className="pt-btn" href={urls.google} target="_blank" rel="noopener noreferrer">
              Agregar a Google Calendar
            </a>
            <a className="pt-btn" href={urls.outlookPersonal} target="_blank" rel="noopener noreferrer">
              Agregar a Outlook (personal)
            </a>
            <a className="pt-btn" href={urls.outlookTrabajo} target="_blank" rel="noopener noreferrer">
              Agregar a Outlook (trabajo)
            </a>
            <a className="pt-btn" href={urls.webcal}>
              Agregar al iPhone
            </a>
          </div>

          {(["google", "outlook", "outlook_escritorio", "iphone"] as const).map((id) => (
            <details key={id} className="cal-pasos" open={id === "outlook_escritorio"}>
              <summary>{pasos[id].titulo}</summary>
              <ol>
                {pasos[id].pasos.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ol>
            </details>
          ))}

          <div className="pt-legend">
            <b>Cada cuánto se actualiza.</b> La dirección se revisa sola, pero cada calendario decide cuándo: {REFRESCO.outlook} {REFRESCO.google} {REFRESCO.iphone} Lo urgente, míralo en
            la Agenda del portal.
          </div>
          <p className="pt-small pt-muted">
            Las visitas que ya aceptaste antes por invitación siguen en tu calendario: bórralas a mano para no verlas dos veces.
          </p>

          <h3>Regenerar dirección</h3>
          <p className="pt-small pt-muted">
            Si la compartiste por error o perdiste un equipo: se crea una dirección nueva y la anterior deja de funcionar al instante. Tendrás que agregar la nueva en tu calendario y
            quitar la vieja. Escribir <b>cerrar portal</b> al bot también la anula.
          </p>
          <div className="cal-botones">
            <form action={regenerarDireccion}>
              <button type="submit" className="pt-btn">
                Regenerar dirección
              </button>
            </form>
            <form action={quitarDireccion}>
              <button type="submit" className="pt-btn pt-btn-danger">
                Quitar dirección
              </button>
            </form>
          </div>
        </div>
      )}

      {!suscripcion && (
        <p className="pt-small pt-muted cal-nota">
          {prefs.calendario === "invitaciones"
            ? "Con invitaciones, cada visita (y, si eliges «Todo lo que tenga hora», cada llamada con hora) te llega por correo: ábrela y pulsa Aceptar. Si la tarea cambia, llega la actualización; si se completa o se cancela, la cancelación."
            : "Sin calendario: tus tareas siguen en la Agenda del portal."}{" "}
          La suscripción es la recomendada: no tienes que aceptar nada y tu calendario se mantiene al día solo.
        </p>
      )}
    </section>
  );
}
