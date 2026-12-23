/**
 * Corrida T (parte D) — plantilla de WhatsApp del aviso "un proceso en pausa se descarta pronto" (canal 2 de
 * bot/pausa-vence.ts: fuera de la ventana de 24 h y sin dispositivo, WhatsApp solo deja escribir con una plantilla aprobada).
 *
 * Configuración: WHATSAPP_TEMPLATE_RECORDATORIO (nombre registrado en Meta) y WHATSAPP_TEMPLATE_LANG (código del idioma
 * con que se registró: "es", "es_PE"…). Si falta cualquiera de las dos, el canal se salta sin error. Nunca se registra la
 * plantilla desde aquí: se registra a mano en Meta con PLANTILLA_TEXTO (categoría "utilidad") y `npm run
 * portal:whatsapp-template-check` (src/cli/portal-whatsapp-template-check.ts) dice si ya está aprobada (solo lee la Graph API).
 *
 * Los tres botones de respuesta rápida llevan como payload el texto que el bot entiende con el prefijo de los botones del
 * portal (`pt:continuar 2`, `pt:prorrogar 2`, `pt:descartar 2`): parseWebhook (whatsapp/webhook.ts) los convierte en un
 * botón del portal, igual que los de un mensaje interactivo.
 */
import { PORTAL_ID_PREFIX } from "../../whatsapp/interactive";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

/** Lo que hay que registrar en Meta (WhatsApp Manager → Plantillas de mensajes → Crear). */
export const PLANTILLA_TEXTO = {
  categoria: "UTILITY",
  nombreSugerido: "recordatorio_pendiente",
  idioma: "es",
  cuerpo: "Dejaste a medias en el bot de 360 Tyres: {{1}}. Se descarta {{2}} si no lo retomas. ¿Lo continúas?",
  ejemplos: ["pedido de ZBUSS (falta fecha de entrega)", "mañana a las 10:00"],
  pie: "Portal 360 Tyres",
  botones: ["Continuar", "Guardar 48 h más", "Descartar"],
} as const;

export interface PlantillaConfig {
  nombre: string;
  idioma: string;
}

/** La plantilla configurada, o null (canal apagado: se salta sin error). */
export function plantillaConfig(env: Env): PlantillaConfig | null {
  const nombre = (env.WHATSAPP_TEMPLATE_RECORDATORIO ?? "").trim();
  const idioma = (env.WHATSAPP_TEMPLATE_LANG ?? "").trim();
  return nombre && idioma ? { nombre, idioma } : null;
}

export const graphBase = (env: Env) => `https://graph.facebook.com/${env.GRAPH_API_VERSION || "v22.0"}`;

/** Lo que va en cada variable: sin saltos de línea ni tabulaciones (Meta los rechaza en los parámetros) y corto. */
export function limpiarVariable(s: string): string {
  return s.replace(/[\r\n\t]+/g, " ").replace(/ {4,}/g, "   ").trim().slice(0, 200);
}

export type EnvioPlantilla = { ok: true } | { ok: false; error: string };

/**
 * Envía la plantilla a `to` con las dos variables y los payloads de los tres botones (`continuar 2`…, sin el prefijo).
 * Nunca lanza: un rechazo vuelve como { ok: false } (el que llama prueba el siguiente canal).
 */
export async function enviarPlantilla(
  to: string,
  vars: [string, string],
  payloads: string[],
  deps: { env: Env; fetch?: Fetch },
): Promise<EnvioPlantilla> {
  const cfg = plantillaConfig(deps.env);
  if (!cfg) return { ok: false, error: "plantilla sin configurar" };
  const token = deps.env.WHATSAPP_TOKEN;
  const phoneId = deps.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneId) return { ok: false, error: "sin credenciales de WhatsApp" };
  const components: unknown[] = [{ type: "body", parameters: vars.map((v) => ({ type: "text", text: limpiarVariable(v) })) }];
  payloads.slice(0, 3).forEach((p, i) => components.push({ type: "button", sub_type: "quick_reply", index: String(i), parameters: [{ type: "payload", payload: `${PORTAL_ID_PREFIX}${p}` }] }));
  try {
    const res = await (deps.fetch ?? fetch)(`${graphBase(deps.env)}/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to, type: "template", template: { name: cfg.nombre, language: { code: cfg.idioma }, components } }),
    });
    if (res.ok) return { ok: true };
    const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    return { ok: false, error: `WhatsApp API ${res.status}: ${json.error?.message ?? "rechazada"}` };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
