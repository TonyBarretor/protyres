/**
 * Corrida U — "Últimos avisos": los 20 más recientes (el administrador puede ver los de todos con ?avisos=todos): qué era,
 * cuándo debía salir (hora de Lima), por qué canal, y si se mostró / se abrió en el teléfono, o por qué no salió.
 */
import { ultimosAvisos } from "@/lib/portal/avisos/diagnostico";
import type { AvisosConfig } from "@/lib/portal/avisos/config";
import { requestStore } from "@/lib/portal/store/request-memo";
import type { PortalUser } from "@/lib/portal/store/types";
import { formatLimaDateTime } from "@/lib/portal/ui/time";
import "./avisos-u.css";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const TONO: Record<string, string> = { ok: "pt-estado-hecha", aviso: "pt-estado-hoy", no: "pt-estado-atrasada", neutro: "pt-estado-proxima" };

export async function UltimosAvisosCard({ user, generales, searchParams }: { user: PortalUser; generales: AvisosConfig; searchParams: Record<string, string | string[] | undefined> }) {
  const store = await requestStore();
  const admin = user.rol === "admin";
  const todos = admin && one(searchParams.avisos) === "todos";
  const lista = await ultimosAvisos(store, user, { todos, generales });
  return (
    <section className="pt-card av-ultimos" id="ultimos" aria-labelledby="ultimos-title">
      <h2 id="ultimos-title">Últimos avisos</h2>
      <p className="pt-small pt-muted">
        {todos ? "Los 20 más recientes de todos." : "Tus 20 avisos más recientes."} Horas de Lima. “Mostrado” lo confirma el teléfono; si a los 3 minutos no lo confirma, va el respaldo por correo.
      </p>
      {admin && (
        <p className="pt-row">
          <a className="pt-btn av-toggle" href={todos ? "/portal/avisos#ultimos" : "/portal/avisos?avisos=todos#ultimos"}>
            {todos ? "Ver solo los míos" : "Ver los de todos"}
          </a>
        </p>
      )}
      {lista.length === 0 ? (
        <p className="pt-small pt-muted">Todavía no hay avisos.</p>
      ) : (
        <ul className="av-ultimos-lista">
          {lista.map((a) => (
            <li key={a.id}>
              <div className="av-ultimos-que">
                {a.usuario && <b>{a.usuario} · </b>}
                {a.que}
              </div>
              <div className="pt-small pt-muted">
                Debía salir {formatLimaDateTime(a.debiaSalir)} · {a.canal}
              </div>
              <div className="pt-small">
                <span className={`pt-estado ${TONO[a.tono] ?? ""}`}>{a.estado}</span>
                {a.detalle && <span className="av-ultimos-detalle"> {a.detalle}</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
