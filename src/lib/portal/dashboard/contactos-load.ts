/**
 * Corrida M (Tablero) — lee en UNA tanda (todo a la vez: 1 consulta en serie) lo que necesitan los contactos y visitas
 * por vendedor y semana, el embudo, "sin próximo paso" y atrasadas, y lo arma con contactos.ts (puro):
 * tareas (pendientes y cerradas desde el inicio de la ventana), citas, actividades, oportunidades, empresas con dueño y
 * órdenes de compra. Los usuarios llegan de la página (los de la petición).
 *
 * Alcance (los mismos permisos del Tablero): el vendedor, lo suyo; supervisor y administrador, el equipo (con una fila por
 * vendedor) o un vendedor con ?vendedor=.
 */
import { agendaConfig } from "../agenda/settings";
import type { ProximaAccionConfig } from "../agenda/config";
import type { PortalStore, PortalUser } from "../store/types";
import { resumenContactos, type ContactosResumen } from "./contactos";
import type { DashboardScope } from "./load";
import { lastWeeks } from "./period";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Margen para las tareas de la ventana que se cerraron antes de empezarla (hechas por adelantado). */
const MARGEN_DIAS = 30;
/** Días de actividades que mira la Agenda para sus tareas derivadas (agenda/load.ts). */
const ACTIVIDADES_AGENDA_DIAS = 60;

export interface ContactosDashboard extends ContactosResumen {
  scope: DashboardScope;
}

export async function loadContactosDashboard(
  store: PortalStore,
  opts: { scope: DashboardScope; users: PortalUser[] | Promise<PortalUser[]>; now?: Date; semana?: string | null; semanas?: number; cfg?: ProximaAccionConfig },
): Promise<ContactosDashboard> {
  const now = opts.now ?? new Date();
  const cfg = opts.cfg ?? agendaConfig();
  const userId = opts.scope.kind === "usuario" ? opts.scope.userId : null;
  const weeks = lastWeeks(now, opts.semanas ?? 8);
  const from = weeks[0].from;
  const apptFrom = new Date(Math.min(from.getTime(), now.getTime() - cfg.diasFuiste * DAY_MS));
  const actSince = new Date(Math.min(from.getTime(), now.getTime() - ACTIVIDADES_AGENDA_DIAS * DAY_MS));
  const u = userId === null ? {} : { userId };
  const [actions, appointments, activities, opportunities, companies, orders, users] = await Promise.all([
    store.listNextActions({ ...u, pendientesOCerradasDesde: new Date(from.getTime() - MARGEN_DIAS * DAY_MS) }),
    store.listAppointments({ ...u, from: apptFrom }),
    store.listActivities({ ...u, since: actSince }),
    store.listOpportunities(userId === null ? {} : { ownerId: userId }),
    store.listOwnedCompanies(userId ?? undefined),
    store.listPurchaseOrders(),
    opts.users,
  ]);
  const resumen = resumenContactos({ now, weeks, semana: opts.semana ?? null, cfg, userId, users, actions, appointments, activities, opportunities, companies, orders });
  return { ...resumen, scope: opts.scope };
}
