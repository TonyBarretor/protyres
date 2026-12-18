/**
 * Corrida U (parte A) — etapa de la empresa en el proceso: la etiqueta principal, la que va junto al nombre en Prospectos,
 * Match Venta, la ficha, el Pipeline y el bot. Antes la única etiqueta de las listas era el avance del centro de compra
 * ("Sin ubicar" en rojo), que se leía como "no tiene dirección"; ahora el centro de compra es una etiqueta secundaria con
 * su nombre delante (centro/avance.ts) y esta dice dónde está la empresa:
 *
 *   Sin asignar (gris) → Asignada · sin agendar (ámbar) → Agendada → Contactada → Visita realizada → Cotización enviada →
 *   Negociación → Cerrado ganado / Cerrado perdido.
 *
 * No es un segundo proceso: se DERIVA de lo registrado, con los mismos hechos que `estado <empresa>` (bot/progress.ts) y
 * las etapas del pipeline (stages.ts) desde Visita realizada:
 *  - Sin asignar: la empresa no tiene dueño (todo empieza con la asignación).
 *  - Asignada · sin agendar: tiene dueño y ninguna acción pendiente ni hecha.
 *  - Agendada: una acción pendiente (llamada, WhatsApp, correo, visita o tarea), una cita programada, o la oportunidad
 *    abierta en Cita agendada.
 *  - Contactada: alguna acción hecha (una llamada, WhatsApp, correo o visita registrados, o un paso cerrado como hecho),
 *    aunque haya otra pendiente.
 *  - Visita realizada / Cotización enviada / Negociación: por lo registrado (visita, cotización) o la etapa de la
 *    oportunidad abierta, la más alta.
 *  - Cerrado ganado: una orden de compra (no cancelada) o la oportunidad más reciente ganada. Cerrado perdido: la más
 *    reciente perdida (y sin OC).
 * Los ids no se guardan en ninguna parte: cambiar una etiqueta o un color no toca datos.
 *
 * `etapaDe` es puro; `etapasPorEmpresa` lee en lote (una ronda de consultas para toda la página, nada por fila).
 */
import { stageIndex, stageLabel, type StageId } from "../stages";
import type { Company, PortalStore } from "../store/types";

export const ETAPAS = ["sin_asignar", "asignada_sin_agendar", "agendada", "contactada", "visita_realizada", "cotizacion_enviada", "negociacion", "cerrado_ganado", "cerrado_perdido"] as const;
export type EtapaId = (typeof ETAPAS)[number];

/** Colores de la etiqueta (match.css: .pv-etapa-<tono>). Nunca rojo: ninguna etapa es un error. */
export type EtapaTono = "gris" | "ambar" | "azul" | "verde";

export interface Etapa {
  id: EtapaId;
  label: string;
  tono: EtapaTono;
}

export const ETAPA_LABEL: Record<EtapaId, string> = {
  sin_asignar: "Sin asignar",
  asignada_sin_agendar: "Asignada · sin agendar",
  agendada: "Agendada",
  contactada: "Contactada",
  visita_realizada: stageLabel("visita_realizada"),
  cotizacion_enviada: stageLabel("cotizacion_enviada"),
  negociacion: stageLabel("negociacion"),
  cerrado_ganado: stageLabel("cerrado_ganado"),
  cerrado_perdido: stageLabel("cerrado_perdido"),
};

export const ETAPA_TONO: Record<EtapaId, EtapaTono> = {
  sin_asignar: "gris",
  asignada_sin_agendar: "ambar",
  agendada: "azul",
  contactada: "azul",
  visita_realizada: "verde",
  cotizacion_enviada: "verde",
  negociacion: "verde",
  cerrado_ganado: "verde",
  cerrado_perdido: "gris",
};

/** Qué significa cada etapa (title de la etiqueta y glosario). */
export const ETAPA_AYUDA: Record<EtapaId, string> = {
  sin_asignar: "Nadie la tiene asignada todavía",
  asignada_sin_agendar: "Tiene dueño, pero ninguna llamada, WhatsApp, correo ni visita agendada ni hecha",
  agendada: "Tiene una llamada, WhatsApp, correo o visita pendiente",
  contactada: "Ya se le llamó, escribió o visitó",
  visita_realizada: "Ya se la visitó",
  cotizacion_enviada: "Tiene una cotización enviada",
  negociacion: "La oportunidad está en negociación",
  cerrado_ganado: "Compró (orden de compra registrada u oportunidad ganada)",
  cerrado_perdido: "Su última oportunidad se cerró como perdida",
};

export function etapaInfo(id: EtapaId): Etapa {
  return { id, label: ETAPA_LABEL[id], tono: ETAPA_TONO[id] };
}

export function parseEtapa(v: string | null | undefined): EtapaId | null {
  return (ETAPAS as readonly string[]).includes(v ?? "") ? (v as EtapaId) : null;
}

/** Lo que decide la etapa de una empresa (ver el encabezado). */
export interface EtapaDatos {
  owned: boolean;
  /** Una acción pendiente (cualquier tarea de la Agenda) o una cita programada. */
  pendiente: boolean;
  /** Alguna acción hecha: llamada, WhatsApp, correo o visita registrados, o un paso cerrado como hecho. */
  contactada: boolean;
  visita: boolean;
  /** Cotización enlazada o enviada (actividad o quote_number en la oportunidad). */
  cotizacion: boolean;
  /** Una orden de compra no cancelada. */
  pedido: boolean;
  /** La oportunidad más reciente (abierta o no). */
  oportunidad: { etapa: string; closedAt: Date | null; quoteNumber?: string | null } | null;
}

/** La etapa de una empresa. Puro. */
export function etapaDe(d: EtapaDatos): Etapa {
  if (!d.owned) return etapaInfo("sin_asignar");
  const opp = d.oportunidad;
  if (d.pedido || (opp && opp.etapa === "cerrado_ganado")) return etapaInfo("cerrado_ganado");
  if (opp && opp.etapa === "cerrado_perdido") return etapaInfo("cerrado_perdido");
  const abierta = opp && !opp.closedAt ? stageIndex(opp.etapa) : -1;
  if (abierta >= stageIndex("negociacion")) return etapaInfo("negociacion");
  if (d.cotizacion || !!opp?.quoteNumber || abierta >= stageIndex("cotizacion_enviada")) return etapaInfo("cotizacion_enviada");
  if (d.visita || abierta >= stageIndex("visita_realizada")) return etapaInfo("visita_realizada");
  if (d.contactada) return etapaInfo("contactada");
  if (d.pendiente || abierta >= stageIndex("cita_agendada")) return etapaInfo("agendada");
  return etapaInfo("asignada_sin_agendar");
}

/** Actividades que cuentan como una acción hecha con la empresa (las deja "¿Cómo te fue?" y el reporte de visita). */
const CONTACTO = new Set(["llamada", "whatsapp", "correo", "visita"]);
const COTIZACION = new Set(["cotizacion", "cotizacion_enviada"]);
/** Estados de cita que no la dejan agendada (como processFacts y `estado`). */
const CITA_FUERA = new Set(["cancelada", "reprogramada", "no_realizada", "realizada"]);

/**
 * La etapa de cada empresa (las que no tienen dueño, sin leer nada). Una ronda de consultas en paralelo para todas: tareas,
 * actividades, citas, OC y oportunidades de esas empresas. `now` no cambia el resultado hoy (una cita programada atrasada
 * sigue agendada); queda para quien lo pase.
 */
export async function etapasPorEmpresa(store: PortalStore, companies: Pick<Company, "id" | "ownerUserId">[], _opts: { now?: Date } = {}): Promise<Map<number, Etapa>> {
  const out = new Map<number, Etapa>();
  const ids = [...new Set(companies.filter((c) => c.ownerUserId !== null).map((c) => c.id))];
  for (const c of companies) if (c.ownerUserId === null) out.set(c.id, etapaInfo("sin_asignar"));
  if (!ids.length) return out;
  const [tareas, acts, citas, ocs, opps] = await Promise.all([
    store.listNextActions({ companyIds: ids, estado: ["pendiente", "hecha"] }),
    store.listActivities({ companyIds: ids }),
    store.listAppointments({ companyIds: ids }),
    store.listPurchaseOrders({ companyIds: ids }),
    store.listOpportunities({ companyIds: ids }),
  ]);
  const datos = new Map<number, EtapaDatos>(ids.map((id) => [id, { owned: true, pendiente: false, contactada: false, visita: false, cotizacion: false, pedido: false, oportunidad: null }]));
  for (const t of tareas) {
    const d = t.companyId !== null ? datos.get(t.companyId) : undefined;
    if (!d) continue;
    if (t.estado === "pendiente") d.pendiente = true;
    else if (t.esPaso) d.contactada = true;
  }
  for (const a of acts) {
    const d = datos.get(a.companyId);
    if (!d) continue;
    if (CONTACTO.has(a.tipo)) d.contactada = true;
    if (a.tipo === "visita") d.visita = true;
    if (COTIZACION.has(a.tipo)) d.cotizacion = true;
  }
  for (const c of citas) {
    const d = datos.get(c.companyId);
    if (!d) continue;
    if (c.estado === "realizada") d.contactada = d.visita = true;
    else if (!CITA_FUERA.has(c.estado)) d.pendiente = true;
  }
  for (const o of ocs) {
    const d = datos.get(o.companyId);
    if (d && o.status !== "cancelada") d.pedido = true;
  }
  const ultima = new Map<number, (typeof opps)[number]>();
  for (const o of opps) if (!ultima.has(o.companyId) || ultima.get(o.companyId)!.id < o.id) ultima.set(o.companyId, o);
  for (const [id, o] of ultima) {
    const d = datos.get(id);
    if (d) d.oportunidad = { etapa: o.etapa as StageId, closedAt: o.closedAt, quoteNumber: o.quoteNumber };
  }
  for (const [id, d] of datos) out.set(id, etapaDe(d));
  return out;
}

/** La etapa de una empresa (bot `estado`, la ficha). */
export async function etapaDeEmpresa(store: PortalStore, company: Pick<Company, "id" | "ownerUserId">, opts: { now?: Date } = {}): Promise<Etapa> {
  return (await etapasPorEmpresa(store, [company], opts)).get(company.id) ?? etapaInfo("sin_asignar");
}
