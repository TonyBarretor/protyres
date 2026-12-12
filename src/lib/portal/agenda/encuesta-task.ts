/**
 * Corrida M (9b): respuesta de encuesta con nota baja (detractor 0–6 o atención del asesor 1–2) → tarea "Llamar a
 * <empresa>: respondió con nota baja" en la Agenda del supervisor (el primero activo; si no hay, el administrador).
 * Tipo `encuesta`, no es el paso de la empresa (no reemplaza la próxima acción del vendedor), para hoy sin hora, origen
 * `sistema` y origen_ref `<kind>:<responseId>`: si el aviso se repite, no se duplica.
 */
import type { PortalStore, PortalUser } from "../store/types";
import { limaStartOfDay } from "../ui/time";
import { dueAtFor } from "./fechas";

export interface EncuestaTaskInput {
  kind: string;
  responseId: number;
  companyId: number | null;
  texto: string;
  now: Date;
}

export function encuestaTaskOwner(users: PortalUser[]): PortalUser | null {
  const activos = users.filter((u) => u.activo).sort((a, b) => a.id - b.id);
  return activos.find((u) => u.rol === "supervisor") ?? activos.find((u) => u.rol === "admin") ?? null;
}

export async function createEncuestaTask(store: PortalStore, input: EncuestaTaskInput): Promise<boolean> {
  const origenRef = `${input.kind}:${input.responseId}`;
  const ya = input.companyId !== null ? await store.listNextActions({ companyId: input.companyId }) : await store.listNextActions({});
  if (ya.some((a) => a.tipo === "encuesta" && a.origenRef === origenRef)) return false;
  const owner = encuestaTaskOwner(await store.listUsers());
  if (!owner) return false;
  const due = dueAtFor(limaStartOfDay(input.now), null)!;
  await store.createNextAction({
    companyId: input.companyId,
    userId: owner.id,
    tipo: "encuesta",
    esPaso: false,
    dueAt: due.dueAt,
    conHora: false,
    nota: input.texto,
    origen: "sistema",
    origenRef,
    at: input.now,
  });
  return true;
}
