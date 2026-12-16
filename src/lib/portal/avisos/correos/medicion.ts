/**
 * Corrida S, punto 7 — medición de los recordatorios en el Tablero: cuántos se enviaron (reminder_sends), cuántas tareas
 * se resolvieron desde el correo (reminder_link_uses) y si bajaron las tareas atrasadas y las visitas sin registrar desde
 * que se activaron (primer envío registrado), por semana.
 *
 * Definiciones (por semana de Lima, de lunes a domingo, según la fecha de la tarea):
 *  - atrasadas: tareas (sin las reemplazadas, canceladas ni reprogramadas) cuyo día pasó sin registrarlas ese día: se
 *    cerraron un día posterior o siguen pendientes;
 *  - visitas sin registrar: las de visitasPorSemana del Tablero de contactos (hora pasada sin resultado).
 * "Antes" promedia las semanas que terminaron antes del primer envío; "después", la semana del primer envío y las
 * siguientes. Pocas semanas = muestra pequeña: el Tablero lo dice.
 */
import { defaultProximaAccionConfig, type ProximaAccionConfig } from "../../agenda/config";
import { visitasPorSemana } from "../../dashboard/contactos";
import { lastWeeks } from "../../dashboard/period";
import type { DashboardScope } from "../../dashboard/load";
import type { Activity, Appointment, NextAction, PortalStore, ReminderLinkUse, ReminderSend } from "../../store/types";
import { limaDateKey } from "../../ui/time";

const DAY_MS = 24 * 3600_000;

export interface SemanaAvisos {
  /** Lunes "AAAA-MM-DD". */
  start: string;
  atrasadas: number;
  sinRegistrar: number;
  /** Con recordatorios activos (desde la semana del primer envío). */
  activo: boolean;
}

export interface PromedioSemanal {
  atrasadas: number;
  sinRegistrar: number;
  semanas: number;
}

export interface MedicionAvisos {
  /** Enviados en la ventana (estado "enviado"). */
  enviados: number;
  porTipo: Record<string, number>;
  /** Enlaces de un toque usados en la ventana. */
  resueltosDesdeCorreo: number;
  /** Día (Lima) del primer envío; null si nunca se envió. */
  activadoDesde: string | null;
  tendencia: SemanaAvisos[];
  antes: PromedioSemanal;
  despues: PromedioSemanal | null;
}

export interface MedicionInput {
  now: Date;
  semanas?: number;
  sends: ReminderSend[];
  uses: ReminderLinkUse[];
  actions: NextAction[];
  appointments: Appointment[];
  activities: Activity[];
  cfg?: ProximaAccionConfig;
}

const SIN_CONTAR = new Set(["reemplazada", "cancelada", "reprogramada"]);

/** Uso del paso siguiente que ofrece la página /r después de resolver: no cuenta como tarea resuelta. */
const esSiguiente = (u: Pick<ReminderLinkUse, "accion" | "jti">) => u.accion === "siguiente" || u.jti.endsWith("~s");

const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : 0);

export function medicionAvisos(i: MedicionInput): MedicionAvisos {
  const cfg = i.cfg ?? defaultProximaAccionConfig();
  const weeks = lastWeeks(i.now, i.semanas ?? 8);
  const desde = weeks[0].from.getTime();
  const hoy = limaDateKey(i.now);
  // las invitaciones de calendario (tipo "calendario", "calendario_cancelar") se registran en la misma tabla pero no son recordatorios
  const enviados = i.sends.filter((s) => s.estado === "enviado" && !s.tipo.startsWith("calendario"));
  const enVentana = enviados.filter((s) => s.createdAt.getTime() >= desde);
  const porTipo: Record<string, number> = {};
  for (const s of enVentana) porTipo[s.tipo] = (porTipo[s.tipo] ?? 0) + 1;
  const activadoDesde = enviados.length ? enviados.map((s) => s.dia).sort()[0] : null;

  const atrasadas = weeks.map(() => 0);
  for (const a of i.actions) {
    if (SIN_CONTAR.has(a.estado)) continue;
    const w = weeks.findIndex((x) => a.dueAt.getTime() >= x.from.getTime() && a.dueAt.getTime() < x.to.getTime());
    if (w < 0) continue;
    const dia = limaDateKey(a.dueAt);
    if (dia >= hoy) continue;
    const tarde = a.estado === "pendiente" ? true : a.doneAt !== null && limaDateKey(a.doneAt) > dia;
    if (tarde) atrasadas[w]++;
  }
  const visitas = visitasPorSemana({ now: i.now, weeks, cfg, appointments: i.appointments, actions: i.actions, activities: i.activities });
  const tendencia = weeks.map((w, k) => ({ start: w.start, atrasadas: atrasadas[k], sinRegistrar: visitas[k].sinRegistrar, activo: activadoDesde !== null && w.end >= activadoDesde }));
  const antesW = tendencia.filter((t) => !t.activo);
  const despuesW = tendencia.filter((t) => t.activo);
  return {
    enviados: enVentana.length,
    porTipo,
    // los "siguiente paso" ofrecidos tras resolver (accion "siguiente", jti "…~s") no son otra tarea resuelta
    resueltosDesdeCorreo: i.uses.filter((u) => u.usedAt.getTime() >= desde && !esSiguiente(u)).length,
    activadoDesde,
    tendencia,
    antes: { atrasadas: avg(antesW.map((t) => t.atrasadas)), sinRegistrar: avg(antesW.map((t) => t.sinRegistrar)), semanas: antesW.length },
    despues: activadoDesde === null ? null : { atrasadas: avg(despuesW.map((t) => t.atrasadas)), sinRegistrar: avg(despuesW.map((t) => t.sinRegistrar)), semanas: despuesW.length },
  };
}

/**
 * Lee lo necesario. Primero los envíos (1 consulta): si nunca se envió nada, no lee más. Si hay, en UNA tanda las
 * tareas, citas, actividades y usos de enlaces de la ventana (8 semanas). El alcance es el del Tablero.
 */
export async function loadMedicionAvisos(store: PortalStore, opts: { scope: DashboardScope; now?: Date; semanas?: number; cfg?: ProximaAccionConfig }): Promise<MedicionAvisos> {
  const now = opts.now ?? new Date();
  const userId = opts.scope.kind === "usuario" ? opts.scope.userId : null;
  const u = userId === null ? {} : { userId };
  const sends = await store.listReminderSends({ ...u, estado: "enviado" });
  if (!sends.length) return medicionAvisos({ now, semanas: opts.semanas, sends, uses: [], actions: [], appointments: [], activities: [], cfg: opts.cfg });
  const weeks = lastWeeks(now, opts.semanas ?? 8);
  const from = weeks[0].from;
  const [uses, actions, appointments, activities] = await Promise.all([
    store.listReminderLinkUses({ ...u, desde: from }),
    store.listNextActions({ ...u, pendientesOCerradasDesde: new Date(from.getTime() - 30 * DAY_MS) }),
    store.listAppointments({ ...u, from }),
    store.listActivities({ ...u, since: from }),
  ]);
  return medicionAvisos({ now, semanas: opts.semanas, sends, uses, actions, appointments, activities, cfg: opts.cfg });
}
