/**
 * Corrida M (bot) — "Tus contactos de hoy" en texto de WhatsApp, para `hoy` / `agenda` (commands/hoy.ts) y el resumen de la
 * mañana (notify/daily.ts). Puro: recibe lo que leyó loadAgenda (agenda/load.ts).
 *
 * Solo lo que tiene fila en la Agenda (y las citas sin fila): las próximas acciones escritas antes de la corrida M siguen
 * saliendo como *Acciones* (la oportunidad), y una oportunidad cuya empresa ya tiene su paso en la Agenda no se repite
 * allí (su próxima acción es el espejo del paso: companiesWithRow).
 */
import { tipoConfig } from "../agenda/config";
import type { AgendaData } from "../agenda/load";
import type { AgendaTask } from "../agenda/select";
import { agendaConfig } from "../agenda/settings";
import { formatLimaTime } from "../ui/time";
import { shortName } from "./companies";

const MAX_PER_GROUP = 8;
const GRUPO_TIPO: Record<string, string> = { llamadas: "llamar", whatsapp: "whatsapp", correos: "correo", visitas: "visita", tareas: "libre" };

/** Tarea con fila (o cita sin fila): lo que se lista. */
const listed = (t: AgendaTask) => t.actionId !== null || t.derivada === "cita";

/** Una tarea de hoy: "• 10:00 ANCRO — ofrecer Flama 66 _(2.º intento)_"; en Tareas, con su tipo ("Tarea: …"). */
export function agendaTaskLine(t: AgendaTask, withTipo = false): string {
  const who = t.razonSocial ? shortName(t.razonSocial) : "";
  const hora = t.conHora ? `${formatLimaTime(t.dueAt)} ` : "";
  const tipo = withTipo ? `${t.titulo}${who || t.nota ? ": " : ""}` : "";
  const nota = t.nota && t.tipo !== "visita" ? `${who ? " — " : ""}${t.nota.slice(0, 60)}` : "";
  const intento = t.intento > 1 && t.grupo !== "visitas" && t.grupo !== "tareas" ? ` _(${t.intento}.º intento)_` : "";
  return `• ${hora}${tipo}${who}${nota}${intento}`;
}

/**
 * "Tus contactos de hoy": por grupo su avance ("Llamadas: 1 de 3") y las pendientes (las visitas cuya cita ya sale en
 * *Citas de hoy* solo cuentan en el avance); al final cuántas atrasadas hay. [] si no hay nada.
 */
export function agendaHoyLines(data: AgendaData, citasDeHoy: Set<number> = new Set(), opts: { atrasadasHint?: string } = {}): string[] {
  const cfg = agendaConfig();
  const grupos = data.hoy.grupos.filter((g) => g.tareas.some(listed));
  const atrasadas = data.atrasadas.filter(listed);
  if (!grupos.length && !atrasadas.length) return [];
  const out: string[] = ["", "*Tus contactos de hoy*"];
  for (const g of grupos) {
    out.push(`${tipoConfig(cfg, GRUPO_TIPO[g.id] ?? g.id).icono || "•"} ${g.avance}`);
    const pend = g.tareas.filter((t) => t.estado === "pendiente" && !t.atrasada && listed(t) && !(t.appointmentId !== null && citasDeHoy.has(t.appointmentId)));
    out.push(...pend.slice(0, MAX_PER_GROUP).map((t) => agendaTaskLine(t, g.id === "tareas")));
    if (pend.length > MAX_PER_GROUP) out.push(`• …y ${pend.length - MAX_PER_GROUP} más`);
  }
  if (atrasadas.length) out.push(`⚠️ Atrasadas: ${atrasadas.length}${opts.atrasadasHint ?? " — escribe *pendientes* para verlas."}`);
  return out;
}

/** Tareas con fila de hoy y atrasadas (las citas sin fila ya cuentan como citas). */
export function agendaHoyCount(data: AgendaData): number {
  const row = (t: AgendaTask) => t.actionId !== null && t.estado === "pendiente";
  return data.hoy.grupos.flatMap((g) => g.tareas).filter(row).length + data.atrasadas.filter(row).length;
}

/** Empresas con su paso (contacto con fila) pendiente en la Agenda: su oportunidad no se repite en *Acciones*. */
export function companiesWithRow(data: AgendaData): Set<number> {
  const out = new Set<number>();
  for (const t of [...data.atrasadas, ...data.hoy.grupos.flatMap((g) => g.tareas), ...data.semana.flatMap((d) => d.tareas)]) {
    if (t.actionId !== null && t.estado === "pendiente" && t.companyId !== null && t.grupo !== "tareas") out.add(t.companyId);
  }
  return out;
}
