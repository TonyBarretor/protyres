/**
 * Corrida S, parte 3 — lo que muestra y lee la tarjeta "Calendario" de Avisos (puro; la tarjeta está en
 * src/app/portal/avisos/CalendarioCard.tsx). Pasos por proveedor y tiempos de refresco verificados el 16/12/2026
 * (data/prompts-portal/S-diseno.md): Outlook.com/web "cada ~3 h, puede tardar más de 24 h" (Microsoft Learn dice ~4 h),
 * Google "From URL" sin cifra oficial (se dice "puede tardar hasta un día"), iPhone según el ajuste de Obtener datos.
 */
import type { AvisosPrefs } from "../config";

/** FormData real o un Map en pruebas. */
export interface FormGet {
  get(name: string): FormDataEntryValue | null;
}

/** El formulario de la tarjeta → el cambio de preferencias, o null si algo no es válido. */
export function leerFormCalendario(f: FormGet): Pick<AvisosPrefs, "calendario" | "calendarioAlcance" | "feedSinHora"> | null {
  const calendario = f.get("calendario");
  const alcance = f.get("calendarioAlcance");
  if (calendario !== "invitaciones" && calendario !== "suscripcion" && calendario !== "no") return null;
  if (alcance !== "visitas" && alcance !== "todo_con_hora") return null;
  return { calendario, calendarioAlcance: alcance, feedSinHora: f.get("feedSinHora") === "1" };
}

/** Aviso tras una acción (?calendario=…). */
export function avisoCalendario(estado: string | undefined): { ok: boolean; texto: string } | null {
  switch (estado) {
    case "guardado":
      return { ok: true, texto: "Listo, guardé cómo llega tu Agenda al calendario." };
    case "creada":
      return { ok: true, texto: "Listo: creé tu dirección privada. Agrégala abajo a tu calendario (una sola vez)." };
    case "regenerada":
      return { ok: true, texto: "Listo: hay una dirección nueva y la anterior ya no sirve. Vuelve a agregarla en tu calendario y quita la vieja." };
    case "quitada":
      return { ok: true, texto: "Quité tu dirección: el calendario suscrito ya no se actualizará. Puedes borrarlo de tu calendario." };
    case "invalido":
      return { ok: false, texto: "Elige una opción de cada grupo." };
    case "sin_secreto":
      return { ok: false, texto: "El portal aún no puede crear la dirección: falta una configuración del servidor (avísale al administrador)." };
    case "error":
      return { ok: false, texto: "No pude guardar el cambio. Vuelve a intentarlo." };
    default:
      return null;
  }
}

export const REFRESCO = {
  outlook: "Outlook: cada 3 a 6 horas, a veces más de 24 h.",
  google: "Google: puede tardar hasta un día.",
  iphone: "iPhone: según el ajuste del teléfono (Ajustes → Calendario → Cuentas → Obtener datos).",
} as const;

export interface Proveedor {
  id: "google" | "outlook" | "outlook_escritorio" | "iphone";
  titulo: string;
  pasos: string[];
}

/** Los pasos de cada proveedor (3 o 4, cortos). */
export const PROVEEDORES: Proveedor[] = [
  {
    id: "google",
    titulo: "Google Calendar",
    pasos: [
      "Toca «Agregar a Google Calendar» (mejor desde la computadora; en el teléfono abre la web de Google Calendar).",
      "Confirma «Agregar» en la ventana de Google.",
      "Si no funciona: en calendar.google.com, junto a «Otros calendarios» toca + → «Desde URL», pega la dirección y toca «Agregar calendario».",
      "En el celular aparece solo (app Google Calendar → menú → activa «Agenda 360 Tyres»).",
    ],
  },
  {
    id: "outlook",
    titulo: "Outlook (web, Outlook.com o Microsoft 365)",
    pasos: [
      "Toca «Agregar a Outlook»: personal si tu correo es @outlook.com o @hotmail.com; trabajo si es el de la empresa en Microsoft 365.",
      "Revisa el nombre y toca «Importar» (o «Suscribirse»).",
      "Si no funciona: en Outlook web, Calendario → «Agregar calendario» → «Suscribirse desde la web», pega la dirección y toca «Importar».",
    ],
  },
  {
    id: "outlook_escritorio",
    titulo: "Outlook clásico de escritorio (calendario «Solo este PC»)",
    pasos: [
      "Toca «Copiar dirección».",
      "En Outlook: Calendario → Inicio → «Agregar calendario» (o «Abrir calendario») → «Desde Internet…».",
      "Pega la dirección y toca Aceptar; confirma «Sí» cuando pregunte si quieres agregarlo y suscribirte.",
      "Otra vía: Archivo → Configuración de la cuenta → Configuración de la cuenta → «Calendarios de Internet» → Nuevo. Outlook lo actualiza solo cada vez que se abre y luego cada hora (lo que pide el calendario).",
    ],
  },
  {
    id: "iphone",
    titulo: "iPhone",
    pasos: [
      "Toca «Agregar al iPhone» y confirma «Suscribirse».",
      "Si no se abre: Calendario → Calendarios → «Agregar calendario» → «Agregar calendario de suscripción» (en iOS 18: «Agregar suscripción») y pega la dirección.",
      "Elige la cuenta iCloud (así también se ve en tu Mac) y toca «Agregar».",
    ],
  },
];
