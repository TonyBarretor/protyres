/**
 * Corrida M — de la tarea de la Agenda (agenda/select.ts) a la tarjeta (TaskCard, cliente): lo que se muestra ya armado y
 * serializable, con "¿Cómo te fue?" calculado con la config. Lo usan la Agenda y el bloque "Próximo paso" de la ficha.
 */
import { limaDateKey, formatLimaTime } from "@/lib/portal/ui/time";
import type { AgendaTask } from "@/lib/portal/agenda/select";
import { tipoConfig, resultadoLabel, motivoLabel, type ProximaAccionConfig } from "@/lib/portal/agenda/config";
import { accionPrincipal, comoTeFue, diaCorto, estadoTarea, intentoCorto, pideResultado } from "@/lib/portal/agenda/ui";
import { TaskCard, type TaskView } from "./TaskCard";

/** La tarea, lista para la tarjeta (serializable). */
export function toView(t: AgendaTask, cfg: ProximaAccionConfig, now: Date, ayuda?: string[] | null): TaskView {
  const cerrada = t.estado !== "pendiente";
  const tc = tipoConfig(cfg, t.tipo);
  const res = t.resultado ? (t.resultado === "no_fui" ? `No fui${t.motivo ? ` (${motivoLabel(cfg.motivosNoFui, t.motivo) ?? t.motivo})` : ""}` : resultadoLabel(cfg, t.tipo, t.resultado)) : null;
  return {
    key: t.key,
    tipo: t.tipo,
    titulo: t.titulo,
    icono: tc.icono,
    razonSocial: t.razonSocial,
    companyId: t.companyId,
    href: t.href,
    nota: t.nota,
    hora: t.conHora ? formatLimaTime(t.dueAt) : null,
    fecha: limaDateKey(t.dueAt),
    dia: cerrada && t.doneAt ? diaCorto(limaDateKey(t.doneAt), now) : diaCorto(limaDateKey(t.dueAt), now),
    estado: estadoTarea(t, now),
    intento: cerrada ? null : intentoCorto(t.intento),
    accion: accionPrincipal(t),
    pideResultado: pideResultado(cfg, t.tipo),
    fuiste: t.fuiste,
    cerrada,
    resultado: res && res !== "hecha" ? res : null,
    ayuda: ayuda ?? null,
  };
}

export function Tareas({ tareas, cfg, now, guion }: { tareas: AgendaTask[]; cfg: ProximaAccionConfig; now: Date; guion?: Map<number, string[]> }) {
  const today = limaDateKey(now);
  return (
    <ul className="pt-tasks">
      {tareas.map((t) => (
        <TaskCard
          key={t.key}
          t={toView(t, cfg, now, t.tipo === "visita" && t.companyId !== null ? guion?.get(t.companyId) : null)}
          como={t.estado === "pendiente" && (pideResultado(cfg, t.tipo) || t.tipo === "visita") ? comoTeFue(cfg, t, now) : null}
          motivosNoFui={cfg.motivosNoFui}
          today={today}
          nowIso={now.toISOString()}
        />
      ))}
    </ul>
  );
}

