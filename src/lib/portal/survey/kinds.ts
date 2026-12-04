/**
 * Corrida N — tipos de encuesta. Comparten tokens (forma y sha256), puerta contra abuso (gate.ts), página sin sesión y
 * estilos (src/app/encuesta/encuesta.css); cada tipo tiene su cuestionario, su almacenamiento y sus resultados.
 *
 *   entrega: satisfacción tras cada entrega (bloque C3). Un enlace por empresa y envío, una respuesta, vence en 30 días.
 *            Invitación automática solo con SURVEY_AUTO (cron diario). Tablas surveys / survey_answers.
 *   valor:   qué valoran los clientes y por qué compran (corrida N). Una vez a toda la cartera; enlace personal por empresa
 *            (varias personas, no vence, revocable) y enlace general. Tablas value_survey_*.
 */
export type SurveyKind = "entrega" | "valor";

export interface SurveyKindInfo {
  id: SurveyKind;
  label: string;
  descripcion: string;
}

export const SURVEY_KINDS: Record<SurveyKind, SurveyKindInfo> = {
  valor: { id: "valor", label: "Encuesta de valor", descripcion: "Qué valoran los clientes y por qué nos compran (una vez, a toda la cartera)." },
  entrega: { id: "entrega", label: "Después de cada entrega", descripcion: "Satisfacción con la última entrega (una por envío, vence en 30 días)." },
};

export function isSurveyKind(v: unknown): v is SurveyKind {
  return v === "entrega" || v === "valor";
}
