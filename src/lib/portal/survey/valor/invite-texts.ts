/**
 * Corrida N — textos de la invitación a la encuesta de valor y piezas puras de la pestaña Invitaciones (sin node: la
 * página los usa también en el navegador para armar el texto de cada cliente con el texto ya editado).
 *
 * Las plantillas llevan marcadores que se reemplazan por cliente: {saludo} ("Estimado/a Juan Pérez" o "Estimados señores
 * de EMPRESA"), {empresa} y {enlace}. El correo único para todos (CCO) usa el enlace general y un saludo sin nombre; los
 * personalizados (Excel de combinación) y WhatsApp usan el enlace personal de cada empresa.
 */

import { firmaLine, type SurveyFirma } from "../firma";

export type InviteTipo = "invitacion" | "recordatorio";

export interface InviteSigner {
  nombre: string;
  cargo: string;
  /** Celular para la firma ("987 654 321"), o null. */
  celular: string | null;
}

export const SIGNATURE_COMPANY = "360 Tyres";
/** Nombre de contacto que no sirve para saludar (contactos importados sin nombre). */
export const SIN_NOMBRE = "Sin nombre";

/** Saludo con el nombre del contacto si existe; si no, a la empresa (o genérico en el correo único). */
export function greeting(contactName: string | null | undefined, razonSocial: string | null | undefined): string {
  const name = (contactName ?? "").trim();
  if (name && name !== SIN_NOMBRE) return `Estimado/a ${name}`;
  const empresa = (razonSocial ?? "").trim();
  return empresa ? `Estimados señores de ${empresa}` : "Estimado cliente";
}

function firma(s: InviteSigner): string[] {
  return [s.nombre.trim(), s.cargo.trim() ? `${s.cargo.trim()} · ${SIGNATURE_COMPANY}` : "", ...(s.celular ? [`Celular: ${s.celular}`] : [])].filter(Boolean);
}

/**
 * Corrida M: la invitación la firma el área de postventa ("Dpto. de Postventa · 360 Tyres"), nunca el vendedor: el
 * cliente debe poder opinar sin sentir que le responde a su vendedor. Sin celular del vendedor.
 */
export function firmaSigner(f: SurveyFirma): InviteSigner {
  return { nombre: firmaLine(f), cargo: "", celular: null };
}

/**
 * Plantilla del cuerpo. `general`: el correo único para todos (enlace general, sin nombre ni empresa: la encuesta pide el
 * RUC o la razón social). Si no, la personal: {saludo}, {empresa} y {enlace} se reemplazan por cliente.
 */
export function inviteTemplate(tipo: InviteTipo, signer: InviteSigner, opts: { general?: boolean } = {}): string {
  const general = !!opts.general;
  const saludo = general ? "Estimado cliente" : "{saludo}";
  const quien = general ? "usted es cliente de 360 Tyres" : "{empresa} es cliente de 360 Tyres";
  if (tipo === "recordatorio") {
    return [
      `${saludo}:`,
      "",
      "Hace unos días le pedimos 3 minutos para contarnos qué valora al comprar llantas. Si aún no pudo, este es el enlace (son 10 preguntas, desde el celular):",
      "",
      "{enlace}",
      "",
      "Gracias por su tiempo; le enviaremos el resumen de resultados.",
      "",
      ...firma(signer),
    ].join("\n");
  }
  return [
    `${saludo}:`,
    "",
    `Le escribo porque ${quien} y queremos saber, de quien vive el día a día con nuestras llantas, qué es lo que más le importa y qué debemos mejorar primero.`,
    "",
    "Son 10 preguntas y toma 3 minutos desde el celular:",
    "",
    "{enlace}",
    "",
    "A cambio le enviaremos el resumen de resultados y, si lo desea, una inspección gratuita de su flota con el informe de estado de sus llantas.",
    "",
    "Saludos cordiales,",
    ...firma(signer),
  ].join("\n");
}

export interface TemplateVars {
  saludo?: string;
  empresa?: string;
  enlace: string;
}

/** Reemplaza {saludo}, {empresa} y {enlace} (todas las veces que aparezcan). */
export function fillTemplate(tpl: string, v: TemplateVars): string {
  return tpl
    .replace(/\{saludo\}/g, v.saludo ?? "Estimado cliente")
    .replace(/\{empresa\}/g, v.empresa ?? "su empresa")
    .replace(/\{enlace\}/g, v.enlace);
}

/**
 * Celular peruano en formato internacional sin "+" ("51987654321"), o null si no hay uno. Acepta "+51 987 654 321",
 * "0051987654321", "987-654-321" y varios números en la misma celda ("01 444 5555 / 987654321": el primer celular).
 */
export function peruMobile(raw: string | null | undefined): string | null {
  for (const part of String(raw ?? "").split(/[\/,;|]|\s+(?:y|o)\s+/i)) {
    let d = part.replace(/\D/g, "");
    if (d.startsWith("0051")) d = d.slice(2);
    if (d.length === 11 && d.startsWith("51")) d = d.slice(2);
    if (d.length === 9 && d.startsWith("9")) return `51${d}`;
  }
  return null;
}

/** "51987654321" -> "987 654 321". */
export function formatMobile(intl: string | null | undefined): string | null {
  const d = (intl ?? "").replace(/\D/g, "").replace(/^51(?=9\d{8}$)/, "");
  return /^9\d{8}$/.test(d) ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : null;
}

/** Chat de WhatsApp con el mensaje escrito (null si no es un celular peruano). */
export function whatsappUrl(phone: string | null | undefined, text: string): string | null {
  const n = peruMobile(phone);
  return n ? `https://wa.me/${n}?text=${encodeURIComponent(text)}` : null;
}

/** Grupos de `size` correos para pegar en CCO (sin repetir, sin distinguir mayúsculas). */
export function ccoGroups(emails: string[], size: number): string[][] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const e of emails) {
    const t = e.trim();
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    list.push(t);
  }
  const out: string[][] = [];
  for (let i = 0; i < list.length; i += Math.max(1, size)) out.push(list.slice(i, i + Math.max(1, size)));
  return out;
}

/** Aviso si un solo envío pasa de `aviso` correos en CCO (los proveedores de correo lo marcan como spam). */
export function ccoWarning(total: number, aviso: number, grupo: number): string | null {
  if (total <= aviso) return null;
  const n = Math.ceil(total / Math.max(1, grupo));
  return `Son ${total} correos: más de ${aviso} en un solo envío suele terminar en spam. Envíe ${n} correos, uno por grupo de ${grupo}.`;
}

/** mailto: con los correos en CCO, asunto y cuerpo; null si son más de `max` (la dirección sería demasiado larga). */
export function mailtoHref(emails: string[], subject: string, body: string, max: number): string | null {
  const list = ccoGroups(emails, Number.MAX_SAFE_INTEGER)[0] ?? [];
  if (!list.length || list.length > max) return null;
  return `mailto:?bcc=${list.map(encodeURIComponent).join(",")}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/** Los 5 pasos para combinar correspondencia (en pantalla, junto al botón del Excel). */
export const MERGE_STEPS = [
  "Descargue el Excel con los clientes marcados (una fila por contacto, con su enlace personal).",
  "En Word: Correspondencia › Iniciar combinación › Mensajes de correo electrónico, y pegue el texto de abajo.",
  "Seleccionar destinatarios › Usar una lista existente › elija el Excel descargado.",
  "Cambie {saludo}, {empresa} y {enlace} por los campos Saludo, Razon_social y Enlace (Insertar campo combinado).",
  "Finalizar y combinar › Enviar mensajes de correo: Para = Correo, Asunto = el de arriba. Outlook los envía uno por uno.",
];
