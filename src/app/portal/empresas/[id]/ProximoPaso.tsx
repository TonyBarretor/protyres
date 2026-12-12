/**
 * Corrida M, puntos 2, 3 y 8 — "Próximo paso" en la ficha: las tareas pendientes de la empresa como tarjetas de la
 * Agenda (ejecutar, ¿Cómo te fue?, y en la visita Realizada · No fui · Reprogramar) y el botón "Agendar" (la hoja
 * inferior; dice "Reemplaza: …" si ya hay un paso pendiente). Llega después (Suspense): tres lecturas a la vez (tareas,
 * citas programadas y contactos de la empresa), fuera del contenido principal de la ficha.
 * Solo lo ve quien puede agendar en esta empresa (su dueño, supervisor o admin, o cualquiera si no tiene dueño).
 */
import { canSeeAll } from "@/lib/portal/auth/permissions";
import { agendaConfig } from "@/lib/portal/agenda/settings";
import { selectAgenda } from "@/lib/portal/agenda/select";
import { actionShort } from "@/lib/portal/agenda/schedule";
import type { Company, PortalStore, PortalUser } from "@/lib/portal/store/types";
import { AgendarBoton } from "../../_components/Agendar";
import { Tareas } from "../../agenda/views";
import "../../agenda/agenda.css";

export function puedeAgendar(user: PortalUser, company: Pick<Company, "ownerUserId">): boolean {
  return user.rol !== "tecnico" && (company.ownerUserId === null || company.ownerUserId === user.id || canSeeAll(user));
}

export async function ProximoPaso({ store, user, company, now = new Date() }: { store: PortalStore; user: PortalUser; company: Company; now?: Date }) {
  if (!puedeAgendar(user, company)) return null;
  const cfg = agendaConfig();
  const [actions, appointments, contacts] = await Promise.all([
    store.listNextActions({ companyId: company.id, estado: "pendiente" }),
    store.listAppointments({ companyId: company.id, estado: "programada" }),
    store.listContacts(company.id),
  ]);
  const owner = company.ownerUserId ?? user.id;
  const sel = selectAgenda({ now, userId: owner, cfg, actions, appointments, opportunities: [], companies: [company], contacts, vendedor: user.nombre });
  const tareas = sel.pendientes;
  const paso = actions.find((a) => a.esPaso);
  return (
    <section className="pt-card" id="agendar" aria-labelledby="paso-title">
      <div className="pt-section-head">
        <h2 id="paso-title" style={{ margin: 0 }}>
          Próximo paso
        </h2>
        <AgendarBoton destino={{ companyId: company.id, razonSocial: company.razonSocial, origen: "ficha", reemplaza: paso ? actionShort(cfg, paso) : null }} />
      </div>
      {tareas.length === 0 ? (
        <p className="pt-muted" style={{ margin: "0.4rem 0 0" }}>
          <span className="pt-estado pt-estado-no">Sin próximo paso</span> Agenda el siguiente contacto para que no se quede sin seguimiento.
        </p>
      ) : (
        <div style={{ marginTop: "0.6rem" }}>
          <Tareas tareas={tareas} cfg={cfg} now={now} />
        </div>
      )}
    </section>
  );
}
