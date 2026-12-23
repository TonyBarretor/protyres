/**
 * Corrida U — "Últimos avisos" (página Avisos): los 20 más recientes del usuario (el administrador puede ver los de
 * todos): qué era, cuándo debía salir, por qué canal salió, o por qué no salió. Lee reminder_sends (notifyUser,
 * disparador, aviso al agendar, respaldo por correo y la confirmación del teléfono). Puro salvo la lectura.
 */
import type { PortalStore, PortalUser, ReminderSend } from "../store/types";
import { formatLimaTime } from "../ui/time";
import type { AvisosConfig } from "./config";
import { avisosGenerales, limaWeekday } from "./prefs";

export const ULTIMOS_N = 20;

export const TIPO_AVISO_LABEL: Record<string, string> = {
  tu_dia: "Tu día",
  cierre: "¿Cómo te fue hoy?",
  semanal: "Resumen semanal",
  tarea_con_hora: "Aviso de tarea con hora",
  como_te_fue: "¿Cómo te fue?",
  vencidas: "Tareas atrasadas",
  encuesta: "Respuesta de encuesta",
  prueba: "Aviso de prueba",
  pausa_vence: "Proceso en pausa por vencer",
};

const CANAL_LABEL: Record<string, string> = { push: "Teléfono", correo: "Correo", whatsapp: "WhatsApp" };
const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

export type AvisoTono = "ok" | "aviso" | "no" | "neutro";

export interface AvisoDiag {
  id: number;
  /** Nombre del usuario (solo en la vista de todos). */
  usuario: string | null;
  que: string;
  debiaSalir: Date;
  canal: string;
  estado: string;
  detalle: string | null;
  tono: AvisoTono;
}

/** Por qué no salió (o qué pasó con su respaldo), en palabras. */
export function motivoTexto(motivo: string | null | undefined, r: Pick<ReminderSend, "programadoPara" | "createdAt">, gen: Pick<AvisosConfig, "desde" | "hasta">): string | null {
  switch (motivo) {
    case "fuera_de_horario":
      return `fuera del horario de avisos (${gen.desde}–${gen.hasta}, hora de Lima)`;
    case "tope":
      return "se llegó al tope diario de avisos";
    case "sin_canal":
      return "sin teléfono activo y sin correo de respaldo";
    case "tipo_apagado":
      return "ese tipo de aviso está apagado";
    case "dia_sin_avisos":
      return `${DIAS[limaWeekday(r.programadoPara ?? r.createdAt)]} (día sin avisos)`;
    case "apagado":
      return "los avisos están apagados para todos";
    case "agendada_tarde":
      return "se agendó cuando ya era la hora: va “¿Cómo te fue?”";
    case "sin_correo":
      return "sin correo de respaldo";
    case "respaldo_correo":
      return "no se confirmó en el teléfono: se mandó el respaldo por correo";
    case "no_visible":
      return "el teléfono lo recibió pero no lo dejó a la vista";
    case "reprogramada":
      return "se reprogramó la tarea";
    case "cerrada":
      return "la tarea ya se cerró";
    case "respaldo_innecesario":
      return null;
    default:
      return motivo ?? null;
  }
}

/** `tecnico` (administrador): con el código del servicio de push. */
function vista(r: ReminderSend, gen: AvisosConfig, nombre: string | null, tecnico: boolean): AvisoDiag {
  const tipo = TIPO_AVISO_LABEL[r.tipo] ?? r.tipo;
  const base = { id: r.id, usuario: nombre, que: r.asunto ? `${tipo}: ${r.asunto}` : tipo, debiaSalir: r.programadoPara ?? r.createdAt, canal: CANAL_LABEL[r.canal] ?? r.canal };
  const motivo = motivoTexto(r.motivo, r, gen);
  const junta = (...xs: (string | null | undefined)[]) => xs.filter(Boolean).join(" · ") || null;
  if (r.estado === "omitido") return { ...base, estado: "No salió", detalle: motivo, tono: "no" };
  if (r.estado === "cancelado") return { ...base, estado: "Sin efecto", detalle: motivo ?? (r.canal === "correo" ? "se canceló el correo programado" : null), tono: "neutro" };
  if (r.estado === "error") return { ...base, estado: "No llegó", detalle: junta(tecnico ? r.error : "el teléfono no lo recibió", tecnico && r.providerStatus ? `servicio de push: ${r.providerStatus}` : null, motivo), tono: "no" };
  if (r.estado === "programado") return { ...base, estado: "Correo programado", detalle: r.programadoPara ? `sale a las ${formatLimaTime(r.programadoPara)} (hora de Lima)` : null, tono: "neutro" };
  if (r.canal === "push") {
    const servicio = tecnico && r.providerStatus ? `servicio de push: ${r.providerStatus}` : null;
    if (r.abiertoAt) return { ...base, estado: "Abierto en el teléfono", detalle: junta(`a las ${formatLimaTime(r.abiertoAt)}`, servicio), tono: "ok" };
    if (r.mostradoAt) return { ...base, estado: "Mostrado en el teléfono", detalle: junta(`a las ${formatLimaTime(r.mostradoAt)}`, motivo, servicio), tono: r.motivo === "no_visible" ? "aviso" : "ok" };
    return { ...base, estado: "Enviado al teléfono, sin confirmar que se mostró", detalle: junta(servicio, motivo), tono: "aviso" };
  }
  return { ...base, estado: r.estado === "simulado" ? "Simulado" : "Enviado por correo", detalle: null, tono: "ok" };
}

/** Los últimos avisos del usuario; `todos` (solo el administrador) los de todos, con el nombre. */
export async function ultimosAvisos(store: PortalStore, viewer: Pick<PortalUser, "id" | "rol">, o: { now?: Date; todos?: boolean; limit?: number; generales?: AvisosConfig } = {}): Promise<AvisoDiag[]> {
  const todos = !!o.todos && viewer.rol === "admin";
  const limit = o.limit ?? ULTIMOS_N;
  const rows = await store.listReminderSends({ ...(todos ? {} : { userId: viewer.id }), limit: limit * 3 });
  const keys = new Set(rows.map((r) => r.dedupeKey));
  // un aviso anotado como "no salió" que después sí salió (otro ciclo, otro canal) no se muestra
  const visibles = rows.filter((r) => !(r.estado === "omitido" && r.dedupeKey.endsWith(":omitido") && ["push", "correo"].some((c) => keys.has(r.dedupeKey.replace(/:omitido$/, `:${c}`)))));
  const gen = o.generales ?? (await avisosGenerales(store));
  const nombres = new Map<number, string>();
  if (todos) for (const u of await store.listUsers()) nombres.set(u.id, u.nombre);
  return visibles.slice(0, limit).map((r) => vista(r, gen, todos ? (nombres.get(r.userId) ?? `Usuario ${r.userId}`) : null, viewer.rol === "admin"));
}
