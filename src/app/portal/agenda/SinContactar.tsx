/**
 * Corrida U, sección 6 — grupo "Sin contactar" de la Agenda (pestaña Hoy): las empresas asignadas al vendedor sin
 * ninguna acción registrada ni agendada (7 días desde la asignación; 30 sin actividad si ya se contactó), cada una con
 * Agendar (la hoja de siempre) y "Agendar varias" (una llamada por empresa respetando el tope diario).
 */
import Link from "next/link";
import type { SinContactoEmpresa } from "@/lib/portal/cartera/sin-contacto";
import { sinContactoTexto } from "@/lib/portal/cartera/sin-contacto";
import { AgendarBoton } from "../_components/Agendar";
import { agendarVariasAction } from "./sin-contactar-actions";

export function SinContactar({ empresas, topeDiario }: { empresas: SinContactoEmpresa[]; topeDiario: number }) {
  if (!empresas.length) return null;
  return (
    <section className="pt-agenda-sec" id="sin-contactar" aria-labelledby="sincontactar-title">
      <h2 id="sincontactar-title" className="pt-agenda-h">
        Sin contactar <span className="pt-agenda-n">{empresas.length}</span>
      </h2>
      <p className="pt-small pt-muted pt-agenda-sub">Asignadas a ti y sin ningún contacto ni nada agendado. Agéndales el primero.</p>
      {empresas.length > 1 && (
        <form action={agendarVariasAction} className="pt-row" style={{ margin: "0 0 0.5rem" }}>
          <button type="submit" className="pt-btn pt-btn-dark" style={{ minHeight: 44 }}>
            Agendar varias ({empresas.length} llamadas)
          </button>
          <span className="pt-small pt-muted">Desde mañana, hasta {topeDiario} por día contando lo que ya tienes.</span>
        </form>
      )}
      <ul className="pt-tasks">
        {empresas.map((c) => (
          <li key={c.companyId} className="pt-task pt-task-sinpaso">
            <div className="pt-task-top">
              <div className="pt-task-body">
                <div className="pt-task-title">
                  <Link className="pt-task-emp" href={`/portal/empresas/${c.companyId}`}>
                    {c.razonSocial}
                  </Link>
                </div>
                <div className="pt-task-meta">
                  <span className="pt-estado pt-estado-no">{sinContactoTexto(c)}</span>
                </div>
              </div>
              <AgendarBoton destino={{ companyId: c.companyId, razonSocial: c.razonSocial, origen: "agenda" }} className="pt-btn pt-btn-primary pt-task-side" />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
