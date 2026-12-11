/**
 * Corrida M — lo que necesita la página Agenda (y el bot: `hoy` / `agenda`, `pendientes`, `sin paso`), dentro del
 * presupuesto de consultas de la corrida R (≤ 6 en serie; src/test-pg/presupuesto.pg.test.ts). Dos vueltas:
 *  1. a la vez: las tareas del vendedor (pendientes y cerradas de los últimos 30 días, una consulta), sus citas
 *     programadas (desde hace `diasFuiste` días), sus oportunidades, sus empresas y "Te falta para avanzar" (2 en serie);
 *  2. a la vez: las actividades recientes de las empresas de sus oportunidades (cotizaciones, OC, reportes), el historial
 *     de etapas de las que tienen cotización, los contactos de las empresas con tareas (enlaces) y los nombres que falten.
 * Después, selectAgenda (puro).
 */
import { loadPortalConfig } from "../config";
import type { Activity, Appointment, Company, Contact, NextAction, Opportunity, PortalStore, PortalUser, StageHistoryEntry } from "../store/types";
import { teFaltaParaAvanzar, type FaltaItem } from "../ui/avanzar";
import { addDays, limaStartOfDay } from "../ui/time";
import { selectAgenda, type AgendaSelection } from "./select";

const VENTANA_DIAS = 30;
const ACTIVIDADES_DIAS = 60;

export interface AgendaData extends AgendaSelection {
  now: Date;
  /** Nombres de todas las empresas que aparecen (para la UI). */
  companies: Map<number, Pick<Company, "id" | "razonSocial" | "ownerUserId">>;
}

export async function loadAgenda(store: PortalStore, user: Pick<PortalUser, "id" | "nombre" | "rol">, opts: { now?: Date; sugerencias?: boolean } = {}): Promise<AgendaData> {
  const now = opts.now ?? new Date();
  const portal = loadPortalConfig();
  const cfg = portal.proximaAccion;
  const today = limaStartOfDay(now);
  const [actions, appointments, opportunities, owned, falta] = await Promise.all([
    store.listNextActions({ userId: user.id, pendientesOCerradasDesde: addDays(today, -Math.max(VENTANA_DIAS, cfg.diasFuiste)) }).catch(() => [] as NextAction[]),
    store.listAppointments({ userId: user.id, estado: "programada", from: addDays(today, -cfg.diasFuiste) }),
    store.listOpportunities({ ownerId: user.id }),
    store.listOwnedCompanies(user.id),
    opts.sugerencias === false ? Promise.resolve({ items: [] as FaltaItem[] }) : teFaltaParaAvanzar(store, user, { limit: cfg.maxTareasSondeo + 5 }).catch(() => ({ items: [] as FaltaItem[] })),
  ]);
  const companies = new Map<number, Pick<Company, "id" | "razonSocial" | "ownerUserId">>(owned.map((c) => [c.id, { id: c.id, razonSocial: c.razonSocial, ownerUserId: c.ownerUserId }]));
  for (const f of falta.items) if (!companies.has(f.companyId)) companies.set(f.companyId, { id: f.companyId, razonSocial: f.razonSocial, ownerUserId: user.id });

  const oppCompanies = [...new Set(opportunities.map((o) => o.companyId))];
  const quoted = opportunities.filter((o) => o.quoteNumber && o.closedAt === null).map((o) => o.id);
  const taskCompanies = [
    ...new Set([...actions.filter((a) => a.estado === "pendiente").map((a) => a.companyId), ...appointments.map((a) => a.companyId), ...opportunities.filter((o) => o.closedAt === null).map((o) => o.companyId)].filter((x): x is number => x !== null)),
  ];
  const missing = [...new Set([...taskCompanies, ...actions.map((a) => a.companyId).filter((x): x is number => x !== null)])].filter((id) => !companies.has(id));
  const [activities, history, contacts, extra] = await Promise.all([
    oppCompanies.length ? store.listActivities({ companyIds: oppCompanies, since: addDays(today, -ACTIVIDADES_DIAS) }) : Promise.resolve([] as Activity[]),
    quoted.length ? store.stageHistoryFor(quoted) : Promise.resolve([] as StageHistoryEntry[]),
    taskCompanies.length ? store.listContactsFor(taskCompanies) : Promise.resolve([] as Contact[]),
    missing.length ? store.getCompaniesByIds(missing) : Promise.resolve([] as Company[]),
  ]);
  for (const c of extra) companies.set(c.id, { id: c.id, razonSocial: c.razonSocial, ownerUserId: c.ownerUserId });

  const sel = selectAgenda({
    now,
    userId: user.id,
    cfg,
    actions,
    appointments: appointments as Appointment[],
    opportunities: opportunities as Opportunity[],
    companies: [...companies.values()],
    activities,
    stageHistory: history,
    teFalta: falta.items,
    contacts,
    vendedor: user.nombre,
    followUpBusinessDays: portal.quotes.followUpBusinessDays,
    holidays: portal.holidays,
  });
  return { ...sel, now, companies };
}
