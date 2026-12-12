/**
 * Corrida M — avisos de la Agenda: tarjetas arriba de las tareas de hoy (AvisoCard). Hoy: las respuestas de encuesta que el
 * usuario aún no vio ("Prisma respondió la encuesta: recomendación 9, valora Rapidez de atención"), con la misma regla de
 * quién ve qué que el globo del menú (survey/seen.ts: el vendedor, las de sus empresas y sin la nota de su atención).
 * Abrir la ficha las marca como vistas. Un detractor (o atención 1–2, solo supervisor y admin) va primero, en rojo.
 */
import type { PortalStore, PortalUser } from "../store/types";
import { surveyNoticeText, unseenSurveyResponses, type SurveyNoticeItem } from "../survey/seen";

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

export function avisosDeEncuestas(items: SurveyNoticeItem[]): AvisoView[] {
  return [...items]
    .sort((a, b) => Number(b.atenderHoy) - Number(a.atenderHoy) || b.at.getTime() - a.at.getTime())
    .map((i) => ({
      key: `encuesta:${i.kind}:${i.responseId}`,
      icono: "★",
      titulo: surveyNoticeText(i),
      detalle: i.motivo,
      estado: i.atenderHoy ? "Atender hoy" : "Nueva",
      tono: i.atenderHoy ? "urgente" : "aviso",
      accion: i.companyId !== null ? { href: `/portal/empresas/${i.companyId}`, label: "Ver respuesta" } : null,
    }));
}

export async function avisosAgenda(store: PortalStore, user: Pick<PortalUser, "id" | "rol" | "activo">): Promise<AvisoView[]> {
  const { items } = await unseenSurveyResponses(store, user);
  return avisosDeEncuestas(items);
}
