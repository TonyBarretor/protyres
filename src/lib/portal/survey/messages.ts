/**
 * Textos de la invitación a la encuesta (bloque C3): correo al contacto, mensaje para que el vendedor lo reenvíe por
 * WhatsApp y el aviso al vendedor. Puro.
 *
 * Corrida M: la invitación la firma el área de postventa (firma vigente, "Dpto. de Postventa · 360 Tyres"), nunca el
 * vendedor: va en el asunto, en el cuerpo del correo y en el mensaje de WhatsApp. `pie`: la línea "Este buzón no recibe
 * respuestas…" cuando el correo no tiene dirección de respuesta (encuestas-config.ts, surveyReplyTo).
 */
import { formatLimaShort } from "../ui/time";
import { DEFAULT_FIRMA, firmaLine, type SurveyFirma } from "./firma";

export const BRAND = "360 Tyres";
export const SIGNATURE_COMPANY = "360 by Professional Tyres";

export interface InvitationInput {
  razonSocial: string;
  url: string;
  expiresAt: Date;
  /** Nombre del contacto (si hay). */
  contactName?: string | null;
  /** Firma de la encuesta (por defecto la de config). */
  firma?: SurveyFirma;
  /** Pie del correo cuando no hay a dónde responder. */
  pie?: string | null;
}

export interface EmailMessage {
  subject: string;
  text: string;
  html: string;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function greeting(i: InvitationInput): string {
  return i.contactName?.trim() ? `Estimado/a ${i.contactName.trim()}` : `Estimados señores de ${i.razonSocial}`;
}

/** Asunto del correo de invitación (lleva la firma). */
export function invitationSubject(firma: SurveyFirma = DEFAULT_FIRMA): string {
  return `${firmaLine(firma)}: ¿cómo le fue con su última entrega? (2 minutos)`;
}

/** Correo de invitación (texto y HTML sencillo con el mismo contenido). */
export function invitationEmail(i: InvitationInput): EmailMessage {
  const f = i.firma ?? DEFAULT_FIRMA;
  const subject = invitationSubject(f);
  const vence = formatLimaShort(i.expiresAt);
  const firma = [f.nombre.trim(), f.area.trim()].filter(Boolean);
  const lines = [
    `${greeting(i)},`,
    "",
    `Gracias por confiar en ${BRAND}. Queremos saber cómo fue su experiencia con nuestra última entrega a ${i.razonSocial}.`,
    "Son 6 preguntas y toma menos de 2 minutos:",
    "",
    i.url,
    "",
    `El enlace es personal y vence el ${vence}.`,
    "",
    "Saludos cordiales,",
    ...firma,
    ...(i.pie ? ["", i.pie] : []),
  ];
  const html = [
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#16181c;max-width:560px">`,
    `<p>${esc(greeting(i))},</p>`,
    `<p>Gracias por confiar en ${BRAND}. Queremos saber cómo fue su experiencia con nuestra última entrega a <strong>${esc(i.razonSocial)}</strong>.</p>`,
    `<p>Son 6 preguntas y toma menos de 2 minutos.</p>`,
    `<p><a href="${esc(i.url)}" style="display:inline-block;background:#f5b400;color:#16181c;font-weight:bold;text-decoration:none;padding:12px 20px;border-radius:8px">Responder la encuesta</a></p>`,
    `<p style="font-size:13px;color:#5f6570">Si el botón no funciona, copie este enlace: ${esc(i.url)}<br>El enlace es personal y vence el ${esc(vence)}.</p>`,
    `<p>Saludos cordiales,<br>${firma.map(esc).join("<br>")}</p>`,
    ...(i.pie ? [`<p style="font-size:12px;color:#5f6570">${esc(i.pie)}</p>`] : []),
    `</div>`,
  ].join("\n");
  return { subject, text: lines.join("\n"), html };
}

/** Texto para que el vendedor lo reenvíe al cliente por WhatsApp (sin comandos ni negritas del bot), firmado por postventa. */
export function forwardText(i: InvitationInput): string {
  return [
    `${greeting(i)}, gracias por confiar en ${BRAND}.`,
    `¿Nos ayuda con 6 preguntas (menos de 2 minutos) sobre nuestra última entrega? Su opinión nos sirve para mejorar:`,
    i.url,
    firmaLine(i.firma ?? DEFAULT_FIRMA),
  ].join("\n");
}

/** Aviso por WhatsApp al vendedor: qué hacer y el texto listo para reenviar (en un mensaje aparte). */
export function sellerNotice(i: InvitationInput & { motivo: string }): string {
  return [
    `*Encuesta de satisfacción* — ${i.razonSocial}`,
    `${i.motivo} Reenvía al cliente el mensaje que te mando a continuación (vence el ${formatLimaShort(i.expiresAt)}).`,
  ].join("\n");
}

/** Texto de la tarea / próxima acción del vendedor. */
export function sellerTaskText(razonSocial: string): string {
  return `Reenviar la encuesta de satisfacción a ${razonSocial} (el enlace llegó por WhatsApp)`;
}
