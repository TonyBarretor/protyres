/**
 * Corrida U (rendimiento) — señales de la etapa (companies/etapa.ts) y de "Sin contactar" (cartera/sin-contacto.ts).
 *
 * Postgres las saca en UNA consulta (pg-portal-store.ts listEtapaSenales / listSinContactoDatos) con estas mismas listas;
 * aquí está la versión con las lecturas de siempre (tareas, actividades, citas, OC y oportunidades), que usa el store
 * JSON y Postgres antes de migrar (sin la tabla next_actions). Es la semántica de referencia: las dos tienen que dar lo mismo
 * (src/test-pg/senales.pg.test.ts).
 */
import type { Company, EtapaSenales, PortalStore, SinContactoSenales } from "./types";

/** Actividades que cuentan como una acción hecha con la empresa (las deja "¿Cómo te fue?" y el reporte de visita). */
export const ETAPA_CONTACTO = ["llamada", "whatsapp", "correo", "visita"] as const;
export const ETAPA_COTIZACION = ["cotizacion", "cotizacion_enviada"] as const;
/** Estados de cita que no la dejan agendada (como processFacts y `estado`). */
export const CITA_FUERA = ["cancelada", "reprogramada", "no_realizada", "realizada"] as const;

const has = (list: readonly string[], v: string | null | undefined) => list.includes(v as string);

type EtapaLecturas = Pick<PortalStore, "listNextActions" | "listActivities" | "listAppointments" | "listPurchaseOrders" | "listOpportunities">;

export async function etapaSenalesPorLecturas(store: EtapaLecturas, companyIds: number[]): Promise<EtapaSenales[]> {
  const ids = [...new Set(companyIds)].sort((a, b) => a - b);
  if (!ids.length) return [];
  const [tareas, acts, citas, ocs, opps] = await Promise.all([
    store.listNextActions({ companyIds: ids, estado: ["pendiente", "hecha"] }),
    store.listActivities({ companyIds: ids }),
    store.listAppointments({ companyIds: ids }),
    store.listPurchaseOrders({ companyIds: ids }),
    store.listOpportunities({ companyIds: ids }),
  ]);
  const out = new Map<number, EtapaSenales>(ids.map((id) => [id, { companyId: id, pendiente: false, contactada: false, visita: false, cotizacion: false, pedido: false, oportunidad: null }]));
  for (const t of tareas) {
    const d = t.companyId !== null ? out.get(t.companyId) : undefined;
    if (!d) continue;
    if (t.estado === "pendiente") d.pendiente = true;
    else if (t.esPaso) d.contactada = true;
  }
  for (const a of acts) {
    const d = out.get(a.companyId);
    if (!d) continue;
    if (has(ETAPA_CONTACTO, a.tipo)) d.contactada = true;
    if (a.tipo === "visita") d.visita = true;
    if (has(ETAPA_COTIZACION, a.tipo)) d.cotizacion = true;
  }
  for (const c of citas) {
    const d = out.get(c.companyId);
    if (!d) continue;
    if (c.estado === "realizada") d.contactada = d.visita = true;
    else if (!has(CITA_FUERA, c.estado)) d.pendiente = true;
  }
  for (const o of ocs) {
    const d = out.get(o.companyId);
    if (d && o.status !== "cancelada") d.pedido = true;
  }
  const ultima = new Map<number, (typeof opps)[number]>();
  for (const o of opps) if (!ultima.has(o.companyId) || ultima.get(o.companyId)!.id < o.id) ultima.set(o.companyId, o);
  for (const [id, o] of ultima) {
    const d = out.get(id);
    if (d) d.oportunidad = { etapa: o.etapa, closedAt: o.closedAt, quoteNumber: o.quoteNumber ?? null };
  }
  return [...out.values()];
}

type SinContactoLecturas = Pick<PortalStore, "listOwnedCompanies" | "getCompaniesByIds" | "listActivities" | "listNextActions" | "listAppointments" | "listOpportunities">;

export async function sinContactoDatosPorLecturas(
  store: SinContactoLecturas,
  opts: { since: Date; ownerUserId?: number; companyIds?: number[] },
): Promise<{ companies: Company[]; senales: SinContactoSenales[] }> {
  const companies = opts.companyIds ? (await store.getCompaniesByIds([...new Set(opts.companyIds)])).sort((a, b) => a.id - b.id) : await store.listOwnedCompanies(opts.ownerUserId);
  if (!companies.length) return { companies, senales: [] };
  const ids = companies.map((c) => c.id);
  const [activities, actions, appointments, opps] = await Promise.all([
    store.listActivities({ companyIds: ids, since: opts.since }),
    store.listNextActions({ companyIds: ids, pendientesOCerradasDesde: opts.since }),
    store.listAppointments({ companyIds: ids, estado: "programada" }),
    store.listOpportunities(opts.ownerUserId !== undefined ? { ownerId: opts.ownerUserId } : {}),
  ]);
  const out = new Map<number, SinContactoSenales>(ids.map((id) => [id, { companyId: id, activities: [], pendiente: false, ultimaHecha: null, perdida: false }]));
  for (const a of activities) out.get(a.companyId)?.activities.push({ companyId: a.companyId, tipo: a.tipo, texto: a.texto, data: a.data, occurredAt: a.occurredAt });
  for (const a of actions) {
    const d = a.companyId !== null ? out.get(a.companyId) : undefined;
    if (!d) continue;
    if (a.estado === "pendiente") d.pendiente = true;
    else if ((a.estado === "hecha" || a.estado === "no_realizada") && a.doneAt && (!d.ultimaHecha || a.doneAt.getTime() > d.ultimaHecha.getTime())) d.ultimaHecha = a.doneAt;
  }
  for (const a of appointments) {
    const d = out.get(a.companyId);
    if (d) d.pendiente = true;
  }
  // la última oportunidad por empresa (updated_at más reciente; a la par, el id mayor)
  const last = new Map<number, (typeof opps)[number]>();
  for (const o of opps) {
    const cur = last.get(o.companyId);
    if (!cur || o.updatedAt.getTime() > cur.updatedAt.getTime() || (o.updatedAt.getTime() === cur.updatedAt.getTime() && o.id > cur.id)) last.set(o.companyId, o);
  }
  for (const o of last.values()) {
    const d = out.get(o.companyId);
    if (d && o.etapa === "cerrado_perdido") d.perdida = true;
  }
  return { companies, senales: [...out.values()] };
}
