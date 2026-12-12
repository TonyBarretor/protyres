/**
 * Corrida M, puntos 4 y 7 — la Agenda: lo que el vendedor tiene que hacer, como lista de tareas. Puro (load.ts lee).
 *
 * Pestañas:
 *  - Hoy (por defecto): arriba "Atrasadas" (con cuántos días llevan), luego las de hoy agrupadas por tipo (Llamadas,
 *    WhatsApp, Correos, Visitas, Tareas) con su avance ("Llamadas: 3 de 8" = hechas hoy de hechas hoy + pendientes de
 *    hoy) y, dentro, primero las que tienen hora (por hora) y luego las sin hora; al final "Para avanzar" (sondeo y
 *    centro de compra, tope maxTareasSondeo).
 *  - Atrasadas: sin hora = de un día anterior a hoy; con hora = la hora ya pasó. Una visita con cita cuya hora pasó sin
 *    registro pregunta "¿Fuiste?" (`fuiste`), hasta `diasFuiste` días atrás si no tiene fila.
 *  - Esta semana: las pendientes de mañana a hoy+7, por día.
 *  - Hechas: cerradas como hechas o no realizadas en los últimos 7 días, la más reciente primero.
 *  - Sin próximo paso: empresas del vendedor sin paso pendiente (ni cita programada ni próxima acción antigua), salvo las
 *    que tienen su última oportunidad perdida.
 *
 * Tareas derivadas (sin fila en next_actions; al completarlas, posponerlas o reprogramarlas se crea la fila: complete.ts,
 * reschedule.ts). Reglas, con los datos que existen:
 *  - cita: cita `programada` del vendedor sin ninguna fila ligada (citas de antes de la corrida M).
 *  - oportunidad: oportunidad abierta del vendedor con próxima acción (texto o fecha) y sin paso pendiente en su empresa
 *    (lo escrito antes de la corrida M); el tipo sale del texto (inferTipo); sin fecha = hoy sin hora. Si es "Visita" y la
 *    empresa ya tiene la cita derivada, no se repite.
 *  - seguimiento_cotizacion: la regla del aviso de cotización sin respuesta (quotes/reminders.ts: cotización enlazada,
 *    `quotes.followUpBusinessDays` días hábiles sin actividad de la empresa ni cambio de etapa), aunque el aviso ya se
 *    haya mandado; vence hoy. No se repite si ya hay una fila de ese tipo con esa cotización (origenRef).
 *  - cotizacion (cotización pendiente, "prometida y aún no enviada"): el último reporte de visita o llamada (30 días) dijo
 *    medidas de interés, la oportunidad abierta no tiene cotización ni pasó de Visita realizada y no hay cotización
 *    enlazada después del reporte. Vence el día del reporte. origenRef = "act:<id del reporte>".
 *  - pedido (pedido por registrar): oportunidad Cerrado ganado en los últimos 30 días sin OC registrada (actividad `oc`)
 *    desde que se abrió. Vence el día del cierre. origenRef = "opp:<id>".
 *  - sondeo: "Te falta para avanzar" (ui/avanzar.ts): ubicar el centro de compra, identificar al decisor o completar las
 *    claves del sondeo, sin fecha (hoy), en "Para avanzar".
 */
import { stageIndex } from "../stages";
import type { Activity, Appointment, Company, Contact, NextAction, NextActionTipo, Opportunity, StageHistoryEntry } from "../store/types";
import { ACT_QUOTE } from "../quotes/link";
import { selectQuoteFollowUps, ACT_FOLLOW_UP } from "../quotes/reminders";
import type { FaltaItem } from "../ui/avanzar";
import { addDays, limaDateKey, limaStartOfDay } from "../ui/time";
import { tipoLabel, type ProximaAccionConfig } from "./config";
import { dueAtFor, inferTipo, limaDaysBetween } from "./fechas";
import { contactLink, type ContactLink } from "./links";

export type AgendaGrupoId = "llamadas" | "whatsapp" | "correos" | "visitas" | "tareas";
export type Derivada = "cita" | "oportunidad" | "cotizacion" | "seguimiento_cotizacion" | "pedido" | "sondeo";

export const GRUPOS: { id: AgendaGrupoId; etiqueta: string }[] = [
  { id: "llamadas", etiqueta: "Llamadas" },
  { id: "whatsapp", etiqueta: "WhatsApp" },
  { id: "correos", etiqueta: "Correos" },
  { id: "visitas", etiqueta: "Visitas" },
  { id: "tareas", etiqueta: "Tareas" },
];

export function grupoDe(tipo: string): AgendaGrupoId {
  if (tipo === "llamar" || tipo === "encuesta") return "llamadas";
  if (tipo === "whatsapp") return "whatsapp";
  if (tipo === "correo") return "correos";
  if (tipo === "visita") return "visitas";
  return "tareas";
}

export interface AgendaTask {
  /** "na:<id>" (fila) o "<derivada>:<ref>". */
  key: string;
  actionId: number | null;
  derivada: Derivada | null;
  tipo: NextActionTipo;
  grupo: AgendaGrupoId;
  companyId: number | null;
  razonSocial: string | null;
  opportunityId: number | null;
  appointmentId: number | null;
  contactId: number | null;
  /** "Llamar", "Enviar cotización"… */
  titulo: string;
  nota: string | null;
  dueAt: Date;
  conHora: boolean;
  atrasada: boolean;
  /** Días de atraso (0 = hoy, con hora ya pasada). */
  diasAtraso: number;
  /** Visita con la hora ya pasada sin registro: "¿Fuiste?" (Realizada · No fui · Reprogramar). */
  fuiste: boolean;
  intento: number;
  estado: NextAction["estado"];
  resultado: string | null;
  motivo: string | null;
  doneAt: Date | null;
  origen: string;
  origenRef: string | null;
  /** A dónde lleva la tarjeta (ficha, bloque de la ficha). */
  href: string | null;
  /** El botón que ejecuta (tel:, wa.me, mailto:) o lo que falta ("Agregar contacto"). */
  link: ContactLink | null;
}

export interface AgendaGrupo {
  id: AgendaGrupoId;
  etiqueta: string;
  tareas: AgendaTask[];
  /** Hechas hoy de ese grupo. */
  hechas: number;
  /** Hechas hoy + pendientes de hoy. */
  total: number;
  /** "Llamadas: 3 de 8" */
  avance: string;
}

export interface SemanaDia {
  /** "AAAA-MM-DD" (Lima). */
  day: string;
  tareas: AgendaTask[];
}

export interface SinPaso {
  companyId: number;
  razonSocial: string;
}

export interface AgendaSelection {
  hoy: { atrasadas: AgendaTask[]; grupos: AgendaGrupo[]; paraAvanzar: AgendaTask[] };
  atrasadas: AgendaTask[];
  semana: SemanaDia[];
  hechas: AgendaTask[];
  sinProximoPaso: SinPaso[];
  /** Todas las pendientes (filas y derivadas), por fecha, sin el corte de la semana (bloque "Próximo paso" de la ficha). */
  pendientes: AgendaTask[];
  counts: { hoy: number; atrasadas: number; semana: number; hechas: number; sinProximoPaso: number };
}

export interface AgendaInput {
  now: Date;
  userId: number;
  cfg: ProximaAccionConfig;
  /** Filas del vendedor: pendientes y cerradas recientes (load: pendientesOCerradasDesde). */
  actions: NextAction[];
  /** Citas programadas del vendedor (desde hace `diasFuiste` días). */
  appointments: Appointment[];
  /** Oportunidades del vendedor (abiertas y cerradas). */
  opportunities: Opportunity[];
  /** Empresas: las del vendedor (sin próximo paso) y las que aparecen en tareas (nombres). */
  companies: Pick<Company, "id" | "razonSocial" | "ownerUserId">[];
  /** Actividades recientes de las empresas de sus oportunidades (cotización, OC, reportes). */
  activities?: Activity[];
  stageHistory?: StageHistoryEntry[];
  /** "Te falta para avanzar" (ui/avanzar.ts). */
  teFalta?: FaltaItem[];
  /** Contactos de las empresas con tareas (enlaces tel:/wa.me/mailto:). */
  contacts?: Contact[];
  vendedor?: string | null;
  /** Para el seguimiento de cotización (por defecto 3) y feriados. */
  followUpBusinessDays?: number;
  holidays?: string[];
}

const HECHAS_DIAS = 7;
const SEMANA_DIAS = 7;
const DERIVADAS_DIAS = 30;
const CERRADO = new Set(["hecha", "no_realizada"]);

const byDue = (a: AgendaTask, b: AgendaTask) => a.dueAt.getTime() - b.dueAt.getTime() || a.key.localeCompare(b.key);
/** Dentro de un grupo: con hora por hora, luego sin hora. */
const byHora = (a: AgendaTask, b: AgendaTask) => Number(!a.conHora) - Number(!b.conHora) || byDue(a, b);

export function selectAgenda(input: AgendaInput): AgendaSelection {
  const { now, cfg } = input;
  const today = limaDateKey(now);
  const startToday = limaStartOfDay(now);
  const names = new Map(input.companies.map((c) => [c.id, c.razonSocial]));
  const contactsBy = new Map<number, Contact[]>();
  for (const c of input.contacts ?? []) {
    const l = contactsBy.get(c.companyId);
    if (l) l.push(c);
    else contactsBy.set(c.companyId, [c]);
  }
  const ficha = (id: number | null) => (id === null ? null : `/portal/empresas/${id}`);
  const linkFor = (tipo: string, companyId: number | null, contactId: number | null): ContactLink | null =>
    companyId !== null && ["llamar", "whatsapp", "correo", "encuesta"].includes(tipo) ? contactLink(tipo, contactsBy.get(companyId) ?? [], { contactId, vendedor: input.vendedor, now }) : null;

  const timing = (dueAt: Date, conHora: boolean, tipo: string, hasAppt: boolean) => {
    const atrasada = conHora ? dueAt.getTime() < now.getTime() : limaDateKey(dueAt) < today;
    return { atrasada, diasAtraso: atrasada ? Math.max(0, limaDaysBetween(dueAt, now)) : 0, fuiste: atrasada && tipo === "visita" && hasAppt };
  };

  const fromRow = (a: NextAction): AgendaTask => ({
    key: `na:${a.id}`,
    actionId: a.id,
    derivada: null,
    tipo: a.tipo,
    grupo: grupoDe(a.tipo),
    companyId: a.companyId,
    razonSocial: a.companyId !== null ? (names.get(a.companyId) ?? null) : null,
    opportunityId: a.opportunityId,
    appointmentId: a.appointmentId,
    contactId: a.contactId,
    titulo: tipoLabel(cfg, a.tipo),
    nota: a.nota,
    dueAt: a.dueAt,
    conHora: a.conHora,
    ...(a.estado === "pendiente" ? timing(a.dueAt, a.conHora, a.tipo, a.appointmentId !== null) : { atrasada: false, diasAtraso: 0, fuiste: false }),
    intento: a.intento,
    estado: a.estado,
    resultado: a.resultado,
    motivo: a.motivo,
    doneAt: a.doneAt,
    origen: a.origen,
    origenRef: a.origenRef,
    href: ficha(a.companyId),
    link: a.estado === "pendiente" ? linkFor(a.tipo, a.companyId, a.contactId) : null,
  });

  const derived = (d: { derivada: Derivada; ref: string; tipo: NextActionTipo; companyId: number | null; opportunityId?: number | null; appointmentId?: number | null; nota: string | null; dueAt: Date; conHora: boolean; origenRef?: string | null; href?: string | null; titulo?: string }): AgendaTask => ({
    key: `${d.derivada}:${d.ref}`,
    actionId: null,
    derivada: d.derivada,
    tipo: d.tipo,
    grupo: grupoDe(d.tipo),
    companyId: d.companyId,
    razonSocial: d.companyId !== null ? (names.get(d.companyId) ?? null) : null,
    opportunityId: d.opportunityId ?? null,
    appointmentId: d.appointmentId ?? null,
    contactId: null,
    titulo: d.titulo ?? tipoLabel(cfg, d.tipo),
    nota: d.nota,
    dueAt: d.dueAt,
    conHora: d.conHora,
    ...timing(d.dueAt, d.conHora, d.tipo, !!d.appointmentId),
    intento: 1,
    estado: "pendiente",
    resultado: null,
    motivo: null,
    doneAt: null,
    origen: "sistema",
    origenRef: d.origenRef ?? null,
    href: d.href ?? ficha(d.companyId),
    link: linkFor(d.tipo, d.companyId, null),
  });

  const mine = input.actions.filter((a) => a.userId === input.userId);
  const pendingRows = mine.filter((a) => a.estado === "pendiente");
  const pasoPendiente = new Set(input.actions.filter((a) => a.estado === "pendiente" && a.esPaso && a.companyId !== null).map((a) => a.companyId!));
  const rowAppts = new Set(input.actions.filter((a) => a.appointmentId !== null).map((a) => a.appointmentId!));
  const refs = new Set(input.actions.filter((a) => a.origenRef).map((a) => `${a.tipo}|${a.companyId}|${a.origenRef}`));
  const tipoPendiente = new Set(pendingRows.map((a) => `${a.tipo}|${a.companyId}`));
  const tasks: AgendaTask[] = pendingRows.map(fromRow);

  // citas sin fila
  const citaCompanies = new Set<number>();
  const fuisteDesde = addDays(startToday, -cfg.diasFuiste).getTime();
  for (const ap of input.appointments) {
    if (ap.estado !== "programada" || ap.userId !== input.userId || rowAppts.has(ap.id) || ap.startsAt.getTime() < fuisteDesde) continue;
    citaCompanies.add(ap.companyId);
    tasks.push(derived({ derivada: "cita", ref: String(ap.id), tipo: "visita", companyId: ap.companyId, opportunityId: ap.opportunityId, appointmentId: ap.id, nota: ap.lugar ?? ap.notas, dueAt: ap.startsAt, conHora: true }));
  }

  const opps = input.opportunities.filter((o) => o.ownerUserId === input.userId);
  const open = opps.filter((o) => o.closedAt === null);
  // próximas acciones de antes (sin fila)
  const legacyCompanies = new Set<number>();
  for (const o of open) {
    const texto = o.proximaAccion?.trim() || null;
    if ((!texto && !o.proximaAccionAt) || pasoPendiente.has(o.companyId) || legacyCompanies.has(o.companyId)) continue;
    const tipo = inferTipo(texto);
    if (tipo === "visita" && citaCompanies.has(o.companyId)) continue;
    legacyCompanies.add(o.companyId);
    const when = o.proximaAccionAt ? { dueAt: o.proximaAccionAt, conHora: true } : dueAtFor(now, null, cfg.horaSinHora)!;
    tasks.push(derived({ derivada: "oportunidad", ref: String(o.id), tipo, companyId: o.companyId, opportunityId: o.id, nota: texto, dueAt: when.dueAt, conHora: when.conHora }));
  }

  const acts = input.activities ?? [];
  const actsBy = new Map<number, Activity[]>();
  for (const a of acts) {
    const l = actsBy.get(a.companyId);
    if (l) l.push(a);
    else actsBy.set(a.companyId, [a]);
  }
  const hoySinHora = dueAtFor(now, null, cfg.horaSinHora)!;
  const desde = addDays(startToday, -DERIVADAS_DIAS).getTime();

  // seguimiento de cotización (la regla del aviso, aunque el aviso ya haya salido)
  const followUps = selectQuoteFollowUps({
    opportunities: open,
    activities: acts.filter((a) => a.tipo !== ACT_FOLLOW_UP),
    now,
    businessDays: input.followUpBusinessDays ?? 3,
    holidays: input.holidays ?? [],
    stageHistory: input.stageHistory,
  });
  for (const f of followUps) {
    if (refs.has(`seguimiento_cotizacion|${f.companyId}|${f.quoteNumber}`) || tipoPendiente.has(`seguimiento_cotizacion|${f.companyId}`)) continue;
    tasks.push(derived({ derivada: "seguimiento_cotizacion", ref: `${f.opportunityId}:${f.quoteNumber}`, tipo: "seguimiento_cotizacion", companyId: f.companyId, opportunityId: f.opportunityId, nota: `${f.quoteNumber} · ${f.businessDays} días hábiles sin respuesta`, dueAt: hoySinHora.dueAt, conHora: false, origenRef: f.quoteNumber }));
  }

  // cotización pendiente (prometida en un reporte y aún no enviada)
  for (const o of open) {
    if (o.quoteNumber || stageIndex(o.etapa) >= stageIndex("cotizacion_enviada") || tipoPendiente.has(`cotizacion|${o.companyId}`)) continue;
    const list = (actsBy.get(o.companyId) ?? []).filter((a) => a.occurredAt.getTime() >= desde);
    const report = list
      .filter((a) => (a.tipo === "visita" || a.tipo === "llamada") && medidasDe(a).length)
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || b.id - a.id)[0];
    if (!report) continue;
    if (list.some((a) => a.tipo === ACT_QUOTE && a.occurredAt.getTime() >= report.occurredAt.getTime())) continue;
    const ref = `act:${report.id}`;
    if (refs.has(`cotizacion|${o.companyId}|${ref}`)) continue;
    tasks.push(derived({ derivada: "cotizacion", ref: String(report.id), tipo: "cotizacion", companyId: o.companyId, opportunityId: o.id, nota: `Medidas: ${medidasDe(report).join(", ")}`, dueAt: dueAtFor(report.occurredAt, null, cfg.horaSinHora)!.dueAt, conHora: false, origenRef: ref }));
  }

  // pedido por registrar (ganada sin OC)
  for (const o of opps) {
    if (o.etapa !== "cerrado_ganado" || !o.closedAt || o.closedAt.getTime() < desde || tipoPendiente.has(`pedido|${o.companyId}`)) continue;
    const ref = `opp:${o.id}`;
    if (refs.has(`pedido|${o.companyId}|${ref}`)) continue;
    if ((actsBy.get(o.companyId) ?? []).some((a) => a.tipo === "oc" && a.occurredAt.getTime() >= o.createdAt.getTime())) continue;
    tasks.push(derived({ derivada: "pedido", ref: String(o.id), tipo: "pedido", companyId: o.companyId, opportunityId: o.id, nota: o.quoteNumber ? `Cotización ${o.quoteNumber}` : null, dueAt: dueAtFor(o.closedAt, null, cfg.horaSinHora)!.dueAt, conHora: false, origenRef: ref }));
  }

  // para avanzar (sondeo / centro de compra / decisor)
  const paraAvanzar: AgendaTask[] = [];
  for (const it of input.teFalta ?? []) {
    if (paraAvanzar.length >= cfg.maxTareasSondeo) break;
    if (tipoPendiente.has(`sondeo|${it.companyId}`)) continue;
    if (!names.has(it.companyId)) names.set(it.companyId, it.razonSocial);
    paraAvanzar.push(derived({ derivada: "sondeo", ref: String(it.companyId), tipo: "sondeo", companyId: it.companyId, nota: it.siguiente.texto, dueAt: hoySinHora.dueAt, conHora: false, href: it.siguiente.href, titulo: tipoLabel(cfg, "sondeo") }));
  }

  // pestañas
  const endToday = addDays(startToday, 1).getTime();
  const endWeek = addDays(startToday, SEMANA_DIAS + 1).getTime();
  const atrasadas = tasks.filter((t) => t.atrasada).sort(byDue);
  const deHoy = tasks.filter((t) => !t.atrasada && t.dueAt.getTime() < endToday);
  const closedRecent = mine.filter((a) => CERRADO.has(a.estado) && a.doneAt && a.doneAt.getTime() >= addDays(startToday, -(HECHAS_DIAS - 1)).getTime());
  const hechasHoy = closedRecent.filter((a) => a.doneAt!.getTime() >= startToday.getTime());
  const grupos: AgendaGrupo[] = GRUPOS.map((g) => {
    const tareas = deHoy.filter((t) => t.grupo === g.id).sort(byHora);
    const hechas = hechasHoy.filter((a) => grupoDe(a.tipo) === g.id).length;
    const total = hechas + tareas.length;
    return { id: g.id, etiqueta: g.etiqueta, tareas, hechas, total, avance: `${g.etiqueta}: ${hechas} de ${total}` };
  }).filter((g) => g.total > 0);

  const byDay = new Map<string, AgendaTask[]>();
  for (const t of tasks.filter((x) => !x.atrasada && x.dueAt.getTime() >= endToday && x.dueAt.getTime() < endWeek).sort(byHora)) {
    const k = limaDateKey(t.dueAt);
    const l = byDay.get(k);
    if (l) l.push(t);
    else byDay.set(k, [t]);
  }
  const semana = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, tareas]) => ({ day, tareas: tareas.sort(byHora) }));
  const hechas = closedRecent.map(fromRow).sort((a, b) => b.doneAt!.getTime() - a.doneAt!.getTime() || b.key.localeCompare(a.key));

  // sin próximo paso
  const conPaso = new Set<number>([...pasoPendiente, ...citaCompanies, ...legacyCompanies]);
  const lastOpp = new Map<number, Opportunity>();
  for (const o of input.opportunities) {
    const cur = lastOpp.get(o.companyId);
    if (!cur || o.updatedAt.getTime() > cur.updatedAt.getTime() || (o.updatedAt.getTime() === cur.updatedAt.getTime() && o.id > cur.id)) lastOpp.set(o.companyId, o);
  }
  const sinProximoPaso = input.companies
    .filter((c) => c.ownerUserId === input.userId && !conPaso.has(c.id) && lastOpp.get(c.id)?.etapa !== "cerrado_perdido")
    .map((c) => ({ companyId: c.id, razonSocial: c.razonSocial }))
    .sort((a, b) => a.razonSocial.localeCompare(b.razonSocial, "es") || a.companyId - b.companyId);

  const hoyCount = atrasadas.length + deHoy.length;
  return {
    hoy: { atrasadas, grupos, paraAvanzar },
    atrasadas,
    semana,
    hechas,
    sinProximoPaso,
    pendientes: [...tasks].sort(byDue),
    counts: { hoy: hoyCount, atrasadas: atrasadas.length, semana: semana.reduce((n, d) => n + d.tareas.length, 0), hechas: hechas.length, sinProximoPaso: sinProximoPaso.length },
  };
}

/** Medidas de interés de un reporte (data.reporte.interes.medidas). */
function medidasDe(a: Activity): string[] {
  const r = (a.data as { reporte?: { interes?: { medidas?: unknown } } } | null)?.reporte;
  const m = r?.interes?.medidas;
  return Array.isArray(m) ? m.filter((x): x is string => typeof x === "string" && !!x.trim()) : [];
}

/** Lo que el completar/posponer de una tarea derivada necesita (complete.ts DerivedRef). */
export function derivedRefOf(t: AgendaTask): { tipo: NextActionTipo; companyId: number | null; opportunityId: number | null; appointmentId: number | null; dueAt: Date; conHora: boolean; nota: string | null; origen: string; origenRef: string | null } | null {
  if (!t.derivada) return null;
  return { tipo: t.tipo, companyId: t.companyId, opportunityId: t.opportunityId, appointmentId: t.appointmentId, dueAt: t.dueAt, conHora: t.conHora, nota: t.nota, origen: "sistema", origenRef: t.origenRef };
}
