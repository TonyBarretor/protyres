/**
 * Corrida S, parte 4 — `avisos` / `activar avisos`: el enlace a "Avisos" del portal para recibir los avisos en el
 * teléfono (el mismo enlace de entrada de `portal`, que lleva directo a /portal/avisos), con los pasos para iPhone y
 * Android. No manda avisos por WhatsApp (cuestan por mensaje): solo el enlace.
 */
import { PortalAuthConfigError, loginLinkFor } from "../../auth/tokens";
import { registerPortalCommand } from "../registry";
import { noConfigReply } from "./portal";

export const AVISOS_PATH = "/portal/avisos";

export function avisosReply(url: string): string {
  return [
    "📲 *Avisos en tu teléfono* (gratis, sin WhatsApp)",
    `Abre este enlace y toca *Activar avisos*:\n${url}`,
    "",
    "*iPhone* (iOS 16.4 o superior): ábrelo en Safari → Compartir → *Añadir a pantalla de inicio*; abre el portal desde el icono y toca *Activar avisos*.",
    "*Android*: en Chrome, menú ⋮ → *Instalar app* (o Agregar a la pantalla principal) → *Activar avisos*.",
    "",
    "_Te aviso 10 minutos antes de cada tarea con hora (visitas, 60), te pregunto cómo te fue y te recuerdo lo atrasado. Cada aviso se apaga en esa misma pantalla._",
  ].join("\n");
}

registerPortalCommand("avisos", async (ctx) => {
  try {
    const link = await loginLinkFor(ctx.store, ctx.user, { env: ctx.env, now: ctx.now, next: AVISOS_PATH });
    await ctx.store.flush();
    await ctx.reply(avisosReply(link.url));
  } catch (err) {
    if (!(err instanceof PortalAuthConfigError)) throw err;
    ctx.log(`avisos: sin configuración para el enlace: ${err.message}`);
    await ctx.reply(noConfigReply(err.message));
  }
});
