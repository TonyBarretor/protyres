/**
 * Corrida M, punto 2 — "Planificar" en la selección múltiple de Match Venta con el tipo elegido para todas las marcadas.
 *  - Visita: el reparto de siempre (match/schedule.ts proposeVisitPlan: por zona, match.visitasPorDia por día).
 *  - Llamar, WhatsApp, Correo, Otro: sin agrupar por zona, `proximaAccion.topeDiario` (15) por día, en el orden en que
 *    llegan (el de la lista), de lunes a sábado sin feriados, desde `start` inclusive.
 * Puro. Al confirmar, la pantalla llama a scheduleNextAction por cada una (con productCode en las visitas).
 */
import type { NextActionTipo } from "../store/types";
import { proposeVisitPlan, type PlanCompany, type PlanDay } from "../match/schedule";
import { addDays, limaDateKey, limaStartOfDay } from "../ui/time";

export interface ContactPlanDay {
  /** AAAA-MM-DD (Lima). */
  fecha: string;
  empresas: PlanCompany[];
}

function nextWorkday(day: Date, holidays: Set<string>): Date {
  let d = day;
  for (let i = 0; i < 30; i++) {
    const key = limaDateKey(d);
    if (new Date(`${key}T12:00:00Z`).getUTCDay() !== 0 && !holidays.has(key)) return d;
    d = addDays(d, 1);
  }
  return d;
}

export function proposeContactPlan(companies: PlanCompany[], opts: { tipo: NextActionTipo; start: Date; topeDiario: number; visitasPorDia?: number; holidays?: string[] }): ContactPlanDay[] {
  if (opts.tipo === "visita") {
    return proposeVisitPlan(companies, { start: opts.start, perDay: opts.visitasPorDia, holidays: opts.holidays }).map((d: PlanDay) => ({ fecha: d.fecha, empresas: d.visitas }));
  }
  const perDay = Math.max(1, opts.topeDiario);
  const holidays = new Set(opts.holidays ?? []);
  const out: ContactPlanDay[] = [];
  let day = nextWorkday(limaStartOfDay(opts.start), holidays);
  for (let i = 0; i < companies.length; i += perDay) {
    out.push({ fecha: limaDateKey(day), empresas: companies.slice(i, i + perDay) });
    day = nextWorkday(addDays(day, 1), holidays);
  }
  return out;
}
