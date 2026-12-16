/**
 * Corrida S, parte 3 — el único gancho de la Agenda hacia el calendario por correo: después de agendar, posponer,
 * completar, soltar o cancelar tareas, concilia las invitaciones de llamadas y tareas con hora de cada usuario afectado
 * (avisos/calendario/invitaciones.ts). Las visitas no pasan por aquí: su invitación es la de la cita (cita.ts).
 * Sin correo configurado no consulta nada; nunca lanza.
 */
import type { PortalStore } from "../store/types";
import { invitacionesDisponibles, syncTaskInvites } from "../avisos/calendario/invitaciones";

export async function calendarioTrasCambio(store: PortalStore, userIds: (number | null | undefined)[], now?: Date): Promise<void> {
  if (!invitacionesDisponibles()) return;
  for (const id of new Set(userIds.filter((x): x is number => typeof x === "number"))) await syncTaskInvites(store, id, { now });
}
