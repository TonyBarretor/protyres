/**
 * Corrida M — estado del correo en lenguaje llano para la tarjeta "Correo" de /portal/datos: si el envío está activo,
 * desde qué dirección sale, si está desviado a una dirección de prueba (EMAIL_REDIRECT_TO), quién recibe los avisos de
 * encuesta y a dónde responde el cliente. Puro (lee el entorno y la configuración que se le pasan).
 *
 * Mismo criterio que el resto del proyecto: activo = RESEND_API_KEY + EMAIL_FROM de un dominio propio (no el de ejemplo ni
 * onboarding@resend.dev; surveyEmailReady). EMAIL_REDIRECT_TO puesto = todos los correos (cotizaciones, invitaciones de
 * calendario y encuestas) van a esa dirección y ningún cliente los recibe.
 */
import { emailFromAddress, surveyEmailReady, surveyRedirectTo } from "./email";
import { surveyNotifyRecipients, surveyReplyTo, type EncuestasConfig, type ReplyTo, type SurveyFirma } from "./encuestas-config";

type Env = Record<string, string | undefined>;

export type Semaforo = "al_dia" | "desactualizado" | "falta";

export interface CorreoStatus {
  activo: boolean;
  /** Dirección de EMAIL_FROM (null sin remitente). */
  desde: string | null;
  /** Nombre visible con que salen las encuestas. */
  nombreEncuestas: string;
  desviadoA: string | null;
  avisosA: string[];
  replyTo: ReplyTo;
  /** Líneas en lenguaje llano, en orden. */
  lineas: string[];
  estado: Semaforo;
  estadoTexto: string;
}

export function correoStatus(env: Env, cfg: Pick<EncuestasConfig, "avisarA" | "whatsappRespuestas" | "avisos" | "firma" | "diasAviso">, firma: SurveyFirma): CorreoStatus {
  const activo = surveyEmailReady(env);
  const desde = emailFromAddress(env);
  const desviadoA = surveyRedirectTo(env);
  const avisosA = surveyNotifyRecipients(env, cfg);
  const replyTo = surveyReplyTo(env, cfg as EncuestasConfig);
  const lineas: string[] = [];
  if (!activo) lineas.push(!desde ? "El envío de correo está apagado: falta configurar el remitente en el servidor." : `El envío de correo está apagado: ${desde} no es un remitente verificado o falta la clave del servicio de correo.`);
  else lineas.push(`El envío de correo está activo. Sale desde ${desde}; las encuestas, con el nombre «${firma.remitente}».`);
  if (desviadoA) lineas.push(`Desviado a ${desviadoA}: todos los correos van a esa dirección de prueba y ningún cliente recibe nada. Para quitarlo, el administrador del servidor borra el desvío de prueba y vuelve a publicar el portal.`);
  lineas.push(avisosA.length ? `Avisos de encuesta por correo: ${avisosA.join(", ")}.` : "Avisos de encuesta por correo: sin destinatarios (el administrador del servidor configura a quién llegan).");
  if (cfg.avisos && !cfg.avisos.correo) lineas.push("El aviso de encuesta por correo está apagado en la configuración.");
  lineas.push(
    replyTo.kind === "reply_to"
      ? `Si el cliente responde a una encuesta, llega a ${replyTo.email}${replyTo.origen === "avisos" ? " (la primera de los avisos)" : ""}.`
      : `Las encuestas no tienen dirección de respuesta; el pie del correo dice: «${replyTo.pie}»`,
  );
  const estado: Semaforo = !activo ? "falta" : desviadoA || !avisosA.length ? "desactualizado" : "al_dia";
  const estadoTexto = !activo ? "Apagado" : desviadoA ? "Desviado a prueba" : !avisosA.length ? "Activo, sin avisos" : "Activo";
  return { activo, desde, nombreEncuestas: firma.remitente, desviadoA, avisosA, replyTo, lineas, estado, estadoTexto };
}
