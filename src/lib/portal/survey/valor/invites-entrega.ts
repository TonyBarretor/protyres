/**
 * Corrida N, punto 5 — estado de la encuesta posterior a cada entrega (tipo `entrega`) para la pestaña "Después de cada
 * entrega" de /portal/encuestas: si la invitación automática está encendida, qué la dispara y por qué canal sale hoy.
 * Solo lee la configuración (no cambia nada de esa encuesta). Sin nombres de variables en pantalla (src/lib/guard/user-text.test.ts):
 * interruptor = SURVEY_AUTO=1; remitente = RESEND_API_KEY + EMAIL_FROM verificado; modo prueba = EMAIL_REDIRECT_TO.
 */
import { loadPortalConfig, type PortalSurveysConfig } from "../../config";
import { surveyEmailReady, surveyRedirectTo } from "../email";
import { surveyAutoEnabled } from "../invite";

type Env = Record<string, string | undefined>;

export interface DeliveryStatus {
  auto: boolean;
  emailReady: boolean;
  modoPrueba: string | null;
  /** Líneas para mostrar, en orden. */
  lineas: string[];
  /** Qué falta para encenderla (vacío si ya está encendida y sale por correo). */
  falta: string[];
}

export function deliverySurveyStatus(env: Env = process.env, cfg: PortalSurveysConfig = loadPortalConfig().surveys): DeliveryStatus {
  const auto = surveyAutoEnabled(env);
  const emailReady = surveyEmailReady(env);
  const modoPrueba = surveyRedirectTo(env);
  const lineas = [
    auto ? "Invitación automática: ENCENDIDA." : "Invitación automática: APAGADA (interruptor del servidor): el trabajo diario solo informa a quién encuestaría.",
    `Qué la dispara: el trabajo diario (/api/cron/daily, 8:00 de Lima) elige empresas cliente cuya última venta real (no demo) fue hace ${cfg.afterSaleDays} días (hasta ${cfg.windowDays} días de tolerancia si el cron no corrió) y sin otra encuesta en los últimos ${cfg.cooldownMonths} meses. El enlace vence a los ${cfg.expiresDays} días.`,
    `Canal: por correo al primer contacto con correo, si el envío de correos tiene un remitente verificado (hoy: ${emailReady ? "sí" : "no; falta configurar el remitente"}). Si no, por WhatsApp al vendedor dueño, que la reenvía (queda como tarea y próxima acción).`,
    "A mano: botón «Enviar encuesta» en la ficha de cada empresa.",
  ];
  if (modoPrueba) lineas.push(`Modo prueba: todo correo va a ${modoPrueba}; así el trabajo diario solo informa.`);
  const falta: string[] = [];
  if (!auto) falta.push("Encender el interruptor de la encuesta automática en el servidor (lo hace el administrador) y volver a desplegar.");
  if (!emailReady) falta.push("Para que salga por correo: configurar el remitente con un dominio verificado (sin él, sale por WhatsApp al vendedor).");
  if (modoPrueba) falta.push("Quitar el modo prueba del correo.");
  return { auto, emailReady, modoPrueba, lineas, falta };
}
