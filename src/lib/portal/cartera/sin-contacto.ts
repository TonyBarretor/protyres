/**
 * Corrida U, sección 6 — clientes asignados sin contacto.
 *
 * "Sin contacto" = empresa con dueño que no tiene NINGUNA acción registrada (llamada, WhatsApp, correo, visita, tarea
 * hecha, cotización, pedido, nota del vendedor…) ni agendada (tarea pendiente o cita programada):
 *   - "nueva": nunca contactada desde su (última) asignación y ya pasaron `diasDesdeAsignacion` (7) días;
 *   - "inactiva": ya contactada, y la última actividad tiene `diasSinActividad` (30) días o más.
 * A los `diasSugerirLiberar` (60) días sin actividad se SUGIERE al supervisor liberarla: nunca se libera sola.
 *
 * No cuentan como contacto: la asignación (data.evento "asignacion" o el texto "asignó la empresa"), liberar o soltar la
 * empresa, deshacer un reparto, las fusiones automáticas y las notas administrativas de sector o tipo de cliente
 * (data.evento "sector" / "tipo_cliente": confirmar el sector no es contactar al cliente). Sin registro de la asignación (empresas asignadas antes de
 * que se registrara), cuenta desde que se creó la empresa. Las empresas cuya última oportunidad está en Cerrado perdido
 * no entran (como "Sin próximo paso" de la Agenda).
 *
 * `sinContacto` es puro; `cargarSinContacto` lee del store en una vuelta (empresas con dueño y luego, a la vez,
 * actividades de la ventana, tareas, citas y oportunidades).
 */
import { isAssignment } from "../metrics/timeline";
import type { Activity, Company, NextAction, Opportunity, PortalStore } from "../store/types";
import { addDays } from "../ui/time";
import type { SinContactoConfig } from "./config";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Eventos del sistema (no son trabajo del vendedor con el cliente). */
const EVENTOS_SISTEMA = new Set(["asignacion", "soltar", "liberar", "reparto", "reparto_deshecho", "fusion_padron", "fusion_lugar", "fusion_persona", "sector", "tipo_cliente"]);
const LIBERAR_TEXT = /liber[oó] la empresa|solt[oó] la empresa|deshizo el reparto/i;

export type SinContactoActividad = Pick<Activity, "companyId" | "tipo" | "texto" | "data" | "occurredAt">;

/** ¿Esta actividad es un contacto (o trabajo) con la empresa? */
export function esContacto(a: Pick<Activity, "tipo" | "texto" | "data">): boolean {
  const ev = (a.data as { evento?: unknown } | null)?.evento;
  if (typeof ev === "string" && EVENTOS_SISTEMA.has(ev)) return false;
  if (isAssignment({ ...a, occurredAt: new Date(0) })) return false;
  return !(a.tipo === "nota" && LIBERAR_TEXT.test(a.texto ?? ""));
}

export interface SinContactoEmpresa {
  companyId: number;
  razonSocial: string;
  ownerUserId: number;
  /** nueva: nunca contactada desde la asignación; inactiva: contactada, pero hace tiempo. */
  motivo: "nueva" | "inactiva";
  /** Días desde la asignación (nueva) o desde la última actividad (inactiva). */
  dias: number;
  desde: Date;
  /** Lleva `diasSugerirLiberar` días o más sin actividad: se sugiere liberarla al supervisor. */
  sugerirLiberar: boolean;
}

export interface SinContactoInput {
  now: Date;
  cfg: SinContactoConfig;
  companies: Pick<Company, "id" | "razonSocial" | "ownerUserId" | "createdAt">[];
  /** Actividades de esas empresas (las de la ventana bastan: lo más viejo se toma como "antes de la ventana"). */
  activities: SinContactoActividad[];
  /** Empresas con algo agendado (tarea pendiente o cita programada). */
  pendientes: Set<number>;
  /** Tareas cerradas (hecha / no realizada) con su fecha: también son actividad. */
  hechas?: Pick<NextAction, "companyId" | "doneAt">[];
  /** Empresas cuya última oportunidad está en Cerrado perdido. */
  perdidas?: Set<number>;
}

const diasEntre = (from: Date, to: Date) => Math.floor((to.getTime() - from.getTime()) / DAY_MS);

export function sinContacto(input: SinContactoInput): SinContactoEmpresa[] {
  const { now, cfg } = input;
  const asignada = new Map<number, Date>();
  const ultima = new Map<number, Date>();
  const later = (m: Map<number, Date>, id: number, d: Date) => {
    const cur = m.get(id);
    if (!cur || d.getTime() > cur.getTime()) m.set(id, d);
  };
  for (const a of input.activities) {
    if (isAssignment(a)) later(asignada, a.companyId, a.occurredAt);
    else if (esContacto(a)) later(ultima, a.companyId, a.occurredAt);
  }
  for (const h of input.hechas ?? []) if (h.companyId !== null && h.doneAt) later(ultima, h.companyId, h.doneAt);

  const out: SinContactoEmpresa[] = [];
  for (const c of input.companies) {
    if (c.ownerUserId === null || input.pendientes.has(c.id) || input.perdidas?.has(c.id)) continue;
    const desdeAsig = asignada.get(c.id) ?? c.createdAt;
    const u = ultima.get(c.id);
    // un contacto anterior a la última asignación no cuenta (es de otro dueño o de antes de reasignarla)
    const contacto = u && u.getTime() >= desdeAsig.getTime() ? u : null;
    const desde = contacto ?? desdeAsig;
    const dias = diasEntre(desde, now);
    const umbral = contacto ? cfg.diasSinActividad : cfg.diasDesdeAsignacion;
    if (dias < umbral) continue;
    out.push({ companyId: c.id, razonSocial: c.razonSocial, ownerUserId: c.ownerUserId, motivo: contacto ? "inactiva" : "nueva", dias, desde, sugerirLiberar: dias >= cfg.diasSugerirLiberar });
  }
  return out.sort((a, b) => b.dias - a.dias || a.razonSocial.localeCompare(b.razonSocial, "es") || a.companyId - b.companyId);
}

const pl = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

/** "Asignada hace 9 días, sin ningún contacto" / "Sin actividad hace 34 días". */
export function sinContactoTexto(e: Pick<SinContactoEmpresa, "motivo" | "dias">): string {
  return e.motivo === "nueva" ? `Asignada hace ${pl(e.dias, "día", "días")}, sin ningún contacto` : `Sin actividad hace ${pl(e.dias, "día", "días")}`;
}

/** Última oportunidad por empresa (la de updated_at más reciente). */
function perdidasDe(opps: Pick<Opportunity, "companyId" | "etapa" | "updatedAt" | "id">[]): Set<number> {
  const last = new Map<number, Pick<Opportunity, "companyId" | "etapa" | "updatedAt" | "id">>();
  for (const o of opps) {
    const cur = last.get(o.companyId);
    if (!cur || o.updatedAt.getTime() > cur.updatedAt.getTime() || (o.updatedAt.getTime() === cur.updatedAt.getTime() && o.id > cur.id)) last.set(o.companyId, o);
  }
  return new Set([...last.values()].filter((o) => o.etapa === "cerrado_perdido").map((o) => o.companyId));
}

/**
 * Las empresas sin contacto de un vendedor (`ownerUserId`) o de todos. Lee las actividades de los últimos
 * `diasSugerirLiberar` + 1 días: con eso alcanza para las tres reglas.
 */
export async function cargarSinContacto(store: PortalStore, opts: { now: Date; cfg: SinContactoConfig; ownerUserId?: number; companies?: Company[] }): Promise<SinContactoEmpresa[]> {
  const companies = opts.companies ?? (await store.listOwnedCompanies(opts.ownerUserId));
  if (!companies.length) return [];
  const ids = companies.map((c) => c.id);
  const since = addDays(opts.now, -(Math.max(opts.cfg.diasSugerirLiberar, opts.cfg.diasSinActividad, opts.cfg.diasDesdeAsignacion) + 1));
  const [activities, actions, appointments, opps] = await Promise.all([
    store.listActivities({ companyIds: ids, since }),
    store.listNextActions({ companyIds: ids, pendientesOCerradasDesde: since }),
    store.listAppointments({ companyIds: ids, estado: "programada" }),
    store.listOpportunities(opts.ownerUserId !== undefined ? { ownerId: opts.ownerUserId } : {}),
  ]);
  const pendientes = new Set<number>([...actions.filter((a) => a.estado === "pendiente" && a.companyId !== null).map((a) => a.companyId!), ...appointments.map((a) => a.companyId)]);
  const hechas = actions.filter((a) => a.estado === "hecha" || a.estado === "no_realizada");
  return sinContacto({ now: opts.now, cfg: opts.cfg, companies, activities, pendientes, hechas, perdidas: perdidasDe(opps) });
}

/** Cuántas por vendedor (Tablero, Reparto, correo semanal). */
export function porVendedor(list: SinContactoEmpresa[]): Map<number, { total: number; liberar: number; empresas: SinContactoEmpresa[] }> {
  const m = new Map<number, { total: number; liberar: number; empresas: SinContactoEmpresa[] }>();
  for (const e of list) {
    const cur = m.get(e.ownerUserId) ?? { total: 0, liberar: 0, empresas: [] };
    cur.total++;
    if (e.sugerirLiberar) cur.liberar++;
    cur.empresas.push(e);
    m.set(e.ownerUserId, cur);
  }
  return m;
}
