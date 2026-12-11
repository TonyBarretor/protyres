/**
 * Corrida M, puntos 6 y 8 (Tablero) — contactos y visitas por vendedor y por semana, y el embudo. Puro: recibe lo leído en
 * una pasada (contactos-load.ts) y arma las cifras.
 *
 * Semanas: lunes a domingo en Lima (period.ts lastWeeks). Cada cifra se atribuye al vendedor así: tareas (next_actions) a
 * su dueño, actividades a quien las registró, citas a su vendedor, órdenes de compra a quien las registró (o al dueño de
 * la empresa) y cotizaciones de oportunidades a su dueño.
 *
 * Definiciones:
 *  - Programados (por tipo: Llamar, WhatsApp, Correo): tareas de contacto (`es_paso`) con fecha en la semana que no se
 *    reemplazaron, reprogramaron ni cancelaron (pendientes, hechas o no realizadas). Posponer mueve la misma tarea (no cuenta dos veces).
 *  - Hechos (Llamar, WhatsApp, Correo): actividades de la línea de tiempo de ese tipo (llamada / whatsapp / correo)
 *    registradas en la semana: las de "¿Cómo te fue?" (con resultado) y las de antes o del bot (sin resultado).
 *  - Visitas (programadas y hechas): ver "Visitas" abajo.
 *  - Tasa de contacto efectivo: de los intentos de llamada, WhatsApp y correo con resultado registrado en la semana, los
 *    efectivos (`proximaAccion.efectivos`: Contestó, Respondió). Los registros sin resultado no entran. Con menos de
 *    MUESTRA_MINIMA intentos: "muestra pequeña" (no se presenta el porcentaje como conclusión).
 *  - Sin próximo paso y Atrasadas: lo mismo que el vendedor ve hoy en su Agenda (agenda/select.ts selectAgenda), no por
 *    semana: es una foto de hoy.
 *  - Visitas (por la fecha de la cita, sin las canceladas): programadas = todas; realizadas = cita realizada, o una cita
 *    pasada aún "programada" con un reporte de visita de la misma empresa entre el día anterior y 7 días después (los
 *    reportes de antes no marcaban la cita); no realizadas = "No fui" o "No me recibieron", por motivo
 *    (`proximaAccion.motivosNoFui`; sin motivo registrado: "Sin motivo"); reprogramadas = la cita vieja de una
 *    reprogramación; sin registrar = hora pasada sin nada; por venir = aún no llega. Las visitas agendadas sin cita
 *    (texto libre) cuentan por la fecha de su tarea.
 *  - Embudo (las 8 semanas): de las empresas con algún movimiento, cuántas llegaron al menos a cada paso: contactada
 *    (llamada, WhatsApp, correo o visita registrados) → contacto efectivo (resultado efectivo, o una visita realizada) →
 *    con visita realizada → con cotización (actividad de cotización u oportunidad con cotización movida en la ventana) →
 *    con pedido (orden de compra o actividad "oc"). Una empresa que llegó a un paso cuenta en los anteriores.
 */
import { ACT_QUOTE } from "../quotes/link";
import type { Activity, Appointment, Company, NextAction, Opportunity, PortalUser, PurchaseOrderSummary } from "../store/types";
import { motivoLabel, type ProximaAccionConfig } from "../agenda/config";
import { selectAgenda } from "../agenda/select";
import type { Week } from "./period";

export const MUESTRA_MINIMA = 5;

export const TIPOS_CONTACTO = ["llamar", "whatsapp", "correo", "visita"] as const;
export type TipoContacto = (typeof TIPOS_CONTACTO)[number];
export const TIPO_CONTACTO_LABEL: Record<TipoContacto, string> = { llamar: "Llamadas", whatsapp: "WhatsApp", correo: "Correos", visita: "Visitas" };

const ACT_DE: Record<string, TipoContacto> = { llamada: "llamar", whatsapp: "whatsapp", correo: "correo" };
/** Tipos de tarea que se programan como contacto (las visitas salen de las citas). */
const ACT_DE_INV: Record<string, true> = { llamar: true, whatsapp: true, correo: true };
const DAY_MS = 24 * 60 * 60 * 1000;

export interface Tasa {
  efectivos: number;
  intentos: number;
  /** null sin intentos. */
  pct: number | null;
  /** Menos de MUESTRA_MINIMA intentos. */
  muestraPequena: boolean;
}

export interface VisitasSemana {
  programadas: number;
  realizadas: number;
  noRealizadas: number;
  porMotivo: { motivo: string; etiqueta: string; n: number }[];
  reprogramadas: number;
  sinRegistrar: number;
  porVenir: number;
}

export interface ContactosSemana {
  start: string;
  end: string;
  porTipo: Record<TipoContacto, { programados: number; hechos: number }>;
  programados: number;
  hechos: number;
  tasa: Tasa;
  visitas: VisitasSemana;
}

export interface EtapaEmbudo {
  id: "contactada" | "efectiva" | "visita" | "cotizacion" | "pedido";
  etiqueta: string;
  empresas: number;
  /** % sobre el paso anterior (null en el primero o sin base). */
  pctAnterior: number | null;
}

export interface FilaVendedorContactos {
  user: Pick<PortalUser, "id" | "nombre">;
  semana: ContactosSemana;
  sinProximoPaso: number;
  atrasadas: number;
}

export interface ContactosResumen {
  semanas: ContactosSemana[];
  /** Índice de la semana elegida en `semanas`. */
  elegida: number;
  embudo: EtapaEmbudo[];
  embudoMuestraPequena: boolean;
  sinProximoPaso: { companyId: number; razonSocial: string; userId: number }[];
  atrasadas: number;
  /** Equipo: una fila por vendedor activo (o con movimiento), para la semana elegida. */
  vendedores: FilaVendedorContactos[];
}

export interface ContactosInput {
  now: Date;
  weeks: Week[];
  /** Inicio de la semana elegida ("AAAA-MM-DD"); por defecto la actual. */
  semana?: string | null;
  cfg: ProximaAccionConfig;
  /** null = equipo; si no, solo ese vendedor. */
  userId: number | null;
  /** Vendedores para las filas del equipo. */
  users: Pick<PortalUser, "id" | "nombre" | "rol" | "activo">[];
  actions: NextAction[];
  appointments: Appointment[];
  activities: Activity[];
  opportunities: Opportunity[];
  /** Empresas con dueño del alcance (sin próximo paso) y nombres. */
  companies: Pick<Company, "id" | "razonSocial" | "ownerUserId">[];
  orders: Pick<PurchaseOrderSummary, "companyId" | "userId" | "createdAt">[];
}

const resultadoDe = (a: Pick<Activity, "data">): string | null => (a.data && typeof a.data.resultado === "string" ? a.data.resultado : null);
const nextActionIdDe = (a: Pick<Activity, "data">): number | null => (a.data && typeof a.data.nextActionId === "number" ? a.data.nextActionId : null);

export function tasa(efectivos: number, intentos: number): Tasa {
  return { efectivos, intentos, pct: intentos ? Math.round((efectivos / intentos) * 100) : null, muestraPequena: intentos < MUESTRA_MINIMA };
}

function weekIndex(weeks: readonly Week[], d: Date): number {
  const t = d.getTime();
  return weeks.findIndex((w) => t >= w.from.getTime() && t < w.to.getTime());
}

function emptyVisitas(): VisitasSemana {
  return { programadas: 0, realizadas: 0, noRealizadas: 0, porMotivo: [], reprogramadas: 0, sinRegistrar: 0, porVenir: 0 };
}

function emptySemana(w: Week): ContactosSemana {
  const porTipo = Object.fromEntries(TIPOS_CONTACTO.map((t) => [t, { programados: 0, hechos: 0 }])) as ContactosSemana["porTipo"];
  return { start: w.start, end: w.end, porTipo, programados: 0, hechos: 0, tasa: tasa(0, 0), visitas: emptyVisitas() };
}

/** ¿El reporte de visita es una visita hecha? (no "No fui" ni "No me recibieron"). */
function visitaHecha(a: Pick<Activity, "tipo" | "data">, cfg: ProximaAccionConfig): boolean {
  if (a.tipo !== "visita") return false;
  const r = resultadoDe(a);
  return r === null || cfg.efectivos.includes(r);
}

/** Visitas por semana (citas y visitas sin cita). `acts`: actividades del alcance (reportes de visita de antes). */
export function visitasPorSemana(input: Pick<ContactosInput, "now" | "weeks" | "cfg" | "appointments" | "actions" | "activities">): VisitasSemana[] {
  const { now, weeks, cfg } = input;
  const out = weeks.map(() => ({ ...emptyVisitas(), motivos: new Map<string, number>() }));
  const actByAppt = new Map<number, NextAction>();
  for (const a of input.actions) if (a.tipo === "visita" && a.appointmentId !== null && (a.estado !== "reemplazada" || !actByAppt.has(a.appointmentId))) actByAppt.set(a.appointmentId, a);
  const reportes = new Map<number, Date[]>();
  for (const a of input.activities) {
    if (a.tipo !== "visita" || nextActionIdDe(a) !== null || !visitaHecha(a, cfg)) continue;
    const l = reportes.get(a.companyId);
    if (l) l.push(a.occurredAt);
    else reportes.set(a.companyId, [a.occurredAt]);
  }
  const noRealizada = (o: (typeof out)[number], motivo: string | null) => {
    o.noRealizadas++;
    const k = motivo ?? "sin_motivo";
    o.motivos.set(k, (o.motivos.get(k) ?? 0) + 1);
  };
  const pendiente = (o: (typeof out)[number], at: Date) => {
    if (at.getTime() >= now.getTime()) o.porVenir++;
    else o.sinRegistrar++;
  };
  for (const ap of input.appointments) {
    if (ap.estado === "cancelada") continue;
    const i = weekIndex(weeks, ap.startsAt);
    if (i < 0) continue;
    const o = out[i];
    o.programadas++;
    if (ap.estado === "realizada") o.realizadas++;
    else if (ap.estado === "no_realizada") noRealizada(o, actByAppt.get(ap.id)?.motivo ?? null);
    else if (ap.estado === "reprogramada") o.reprogramadas++;
    else if (ap.startsAt.getTime() < now.getTime() && (reportes.get(ap.companyId) ?? []).some((d) => d.getTime() >= ap.startsAt.getTime() - DAY_MS && d.getTime() <= ap.startsAt.getTime() + 7 * DAY_MS)) o.realizadas++;
    else pendiente(o, ap.startsAt);
  }
  // visitas agendadas sin cita (texto libre): por la fecha de su tarea
  for (const a of input.actions) {
    if (a.tipo !== "visita" || a.appointmentId !== null || a.estado === "reemplazada" || a.estado === "cancelada") continue;
    const i = weekIndex(weeks, a.dueAt);
    if (i < 0) continue;
    const o = out[i];
    o.programadas++;
    if (a.estado === "hecha") o.realizadas++;
    else if (a.estado === "no_realizada") noRealizada(o, a.motivo);
    else if (a.estado === "reprogramada") o.reprogramadas++;
    else pendiente(o, a.dueAt);
  }
  return out.map(({ motivos, ...o }) => ({
    ...o,
    porMotivo: [...motivos.entries()]
      .map(([motivo, n]) => ({ motivo, etiqueta: motivo === "sin_motivo" ? "Sin motivo" : (motivoLabel(cfg.motivosNoFui, motivo) ?? motivo), n }))
      .sort((a, b) => b.n - a.n || a.etiqueta.localeCompare(b.etiqueta, "es")),
  }));
}

/** Contactos por semana (programados y hechos por tipo, tasa efectiva y visitas). */
export function contactosPorSemana(input: Pick<ContactosInput, "now" | "weeks" | "cfg" | "appointments" | "actions" | "activities">): ContactosSemana[] {
  const { weeks, cfg } = input;
  const out = weeks.map(emptySemana);
  const efect = weeks.map(() => ({ e: 0, n: 0 }));
  for (const a of input.actions) {
    if (!a.esPaso || a.tipo === "visita" || !(a.tipo in ACT_DE_INV) || a.estado === "reemplazada" || a.estado === "cancelada" || a.estado === "reprogramada") continue;
    const i = weekIndex(weeks, a.dueAt);
    if (i >= 0) out[i].porTipo[a.tipo as TipoContacto].programados++;
  }
  for (const a of input.activities) {
    const t = ACT_DE[String(a.tipo)];
    if (!t) continue;
    const i = weekIndex(weeks, a.occurredAt);
    if (i < 0) continue;
    out[i].porTipo[t].hechos++;
    const r = resultadoDe(a);
    if (r === null) continue;
    efect[i].n++;
    if (cfg.efectivos.includes(r)) efect[i].e++;
  }
  const visitas = visitasPorSemana(input);
  return out.map((s, i) => {
    s.visitas = visitas[i];
    s.porTipo.visita = { programados: visitas[i].programadas, hechos: visitas[i].realizadas };
    s.programados = TIPOS_CONTACTO.reduce((n, t) => n + s.porTipo[t].programados, 0);
    s.hechos = TIPOS_CONTACTO.reduce((n, t) => n + s.porTipo[t].hechos, 0);
    s.tasa = tasa(efect[i].e, efect[i].n);
    return s;
  });
}
const ETAPAS: { id: EtapaEmbudo["id"]; etiqueta: string }[] = [
  { id: "contactada", etiqueta: "Contactadas" },
  { id: "efectiva", etiqueta: "Con contacto efectivo" },
  { id: "visita", etiqueta: "Con visita" },
  { id: "cotizacion", etiqueta: "Con cotización" },
  { id: "pedido", etiqueta: "Con pedido" },
];

/** Embudo de la ventana [from, to): empresas que llegaron al menos a cada paso. */
export function embudo(input: Pick<ContactosInput, "cfg" | "activities" | "opportunities" | "orders" | "appointments">, from: Date, to: Date): EtapaEmbudo[] {
  const inWin = (d: Date) => d.getTime() >= from.getTime() && d.getTime() < to.getTime();
  const max = new Map<number, number>();
  const reach = (companyId: number, n: number) => max.set(companyId, Math.max(max.get(companyId) ?? 0, n));
  for (const a of input.activities) {
    if (!inWin(a.occurredAt)) continue;
    const r = resultadoDe(a);
    if (a.tipo === "oc") reach(a.companyId, 5);
    else if (a.tipo === ACT_QUOTE) reach(a.companyId, 4);
    else if (a.tipo === "visita") {
      if (r === "no_fui") continue;
      reach(a.companyId, visitaHecha(a, input.cfg) ? 3 : 1);
    } else if (ACT_DE[String(a.tipo)]) reach(a.companyId, r !== null && input.cfg.efectivos.includes(r) ? 2 : 1);
  }
  for (const ap of input.appointments) if (ap.estado === "realizada" && inWin(ap.startsAt)) reach(ap.companyId, 3);
  for (const o of input.opportunities) if (o.quoteNumber && inWin(o.updatedAt)) reach(o.companyId, 4);
  for (const o of input.orders) if (inWin(o.createdAt)) reach(o.companyId, 5);
  const counts = ETAPAS.map((_, k) => [...max.values()].filter((m) => m >= k + 1).length);
  return ETAPAS.map((e, k) => ({ ...e, empresas: counts[k], pctAnterior: k === 0 || !counts[k - 1] ? null : Math.round((counts[k] / counts[k - 1]) * 100) }));
}

/** Lo que el vendedor ve hoy en su Agenda: atrasadas y sin próximo paso (selectAgenda). */
export function fotoAgenda(input: ContactosInput, userId: number): { atrasadas: number; sinProximoPaso: { companyId: number; razonSocial: string }[] } {
  const sel = selectAgenda({
    now: input.now,
    userId,
    cfg: input.cfg,
    actions: input.actions.filter((a) => a.userId === userId),
    appointments: input.appointments.filter((a) => a.userId === userId && a.estado === "programada" && a.startsAt.getTime() >= input.now.getTime() - input.cfg.diasFuiste * DAY_MS),
    opportunities: input.opportunities.filter((o) => o.ownerUserId === userId),
    companies: input.companies,
    activities: input.activities,
  });
  return { atrasadas: sel.counts.atrasadas, sinProximoPaso: sel.sinProximoPaso };
}

/** Filtra lo leído a un vendedor (por la regla de atribución de la cabecera). */
export function soloDe(input: ContactosInput, userId: number): ContactosInput {
  const owner = new Map(input.companies.map((c) => [c.id, c.ownerUserId]));
  return {
    ...input,
    userId,
    actions: input.actions.filter((a) => a.userId === userId),
    appointments: input.appointments.filter((a) => a.userId === userId),
    activities: input.activities.filter((a) => a.userId === userId),
    opportunities: input.opportunities.filter((o) => o.ownerUserId === userId),
    orders: input.orders.filter((o) => (o.userId ?? owner.get(o.companyId) ?? null) === userId),
  };
}

export function resumenContactos(input: ContactosInput): ContactosResumen {
  const scoped = input.userId === null ? input : soloDe(input, input.userId);
  const semanas = contactosPorSemana(scoped);
  const pedida = input.semana ? semanas.findIndex((s) => s.start === input.semana) : -1;
  const elegida = pedida >= 0 ? pedida : semanas.length - 1;
  const from = input.weeks[0].from;
  const to = input.weeks[input.weeks.length - 1].to;
  const etapas = embudo(scoped, from, to);

  const vendedorIds =
    input.userId !== null
      ? [input.userId]
      : input.users
          .filter((u) => (u.activo && u.rol === "vendedor") || input.companies.some((c) => c.ownerUserId === u.id) || input.actions.some((a) => a.userId === u.id))
          .map((u) => u.id);
  const sinProximoPaso: ContactosResumen["sinProximoPaso"] = [];
  let atrasadas = 0;
  const vendedores: FilaVendedorContactos[] = [];
  for (const id of vendedorIds) {
    const foto = fotoAgenda(input, id);
    atrasadas += foto.atrasadas;
    sinProximoPaso.push(...foto.sinProximoPaso.map((s) => ({ ...s, userId: id })));
    if (input.userId !== null) continue;
    const u = input.users.find((x) => x.id === id);
    if (!u) continue;
    vendedores.push({ user: { id: u.id, nombre: u.nombre }, semana: contactosPorSemana(soloDe({ ...input, weeks: [input.weeks[elegida]] }, id))[0], sinProximoPaso: foto.sinProximoPaso.length, atrasadas: foto.atrasadas });
  }
  return { semanas, elegida, embudo: etapas, embudoMuestraPequena: etapas[0].empresas < MUESTRA_MINIMA, sinProximoPaso, atrasadas, vendedores };
}
