/**
 * Corrida M — avisos de la Agenda: un hueco genérico arriba de las tareas de hoy (tarjeta AvisoCard). Lo conecta quien
 * tenga algo que avisar (p. ej. "Prisma respondió la encuesta: recomendación 9, valora Rapidez de atención"): cada aviso
 * es un AvisoView con título, detalle, estado con palabra, tono y una acción. Por ahora no hay ninguno.
 */
import type { PortalStore, PortalUser } from "../store/types";

export interface AvisoView {
  key: string;
  icono: string;
  titulo: string;
  detalle: string | null;
  /** Estado con palabra ("Nueva", "Atender hoy"). */
  estado: string;
  /** "aviso" (amarillo) o "urgente" (rojo). */
  tono: "aviso" | "urgente";
  accion: { href: string; label: string } | null;
}

export async function avisosAgenda(store: PortalStore, user: Pick<PortalUser, "id" | "rol">): Promise<AvisoView[]> {
  void store;
  void user;
  return [];
}
