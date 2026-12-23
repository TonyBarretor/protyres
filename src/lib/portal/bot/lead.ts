/**
 * Corrida T, 3b (menos mensajes del bot: Meta cobra cada mensaje que envía el negocio). Lo que el bot dice ANTES de la
 * respuesta ("🎙️ Entendí: «…»", "🎙 Escuché: …", "🔤 Corregí lo que oí…", "✔ Guardado…") no va en un mensaje propio: se
 * guarda con `holdReply` y encabeza el siguiente envío del mismo turno (texto, botones o lista), separado por una línea.
 *
 *  - routePortal envuelve el contexto con `withLead` y, al terminar, `flushLead` manda lo que haya quedado sin compañía.
 *  - Antes de un documento lo pendiente va solo (un archivo no lleva encabezado). Un interactivo que se pasaría del
 *    límite de WhatsApp con el encabezado (cuerpo de 1024 / 4096) también lo manda antes, solo.
 *  - `ctx.requote` (cotizar lo dictado) se lo pasa al cotizador, que lo pone arriba de su primera respuesta.
 *  - Un contexto armado a mano (pruebas, sin `withLead`): `holdReply` es `ctx.reply` de siempre.
 */
import { BUTTON_BODY_MAX, LIST_BODY_MAX } from "../../whatsapp/interactive";
import type { PortalContext } from "./registry";

const LEAD = Symbol.for("portal.lead");

interface LeadBox {
  parts: string[];
}

type WithBox = PortalContext & { [LEAD]?: LeadBox };

const boxOf = (ctx: PortalContext): LeadBox | undefined => (ctx as WithBox)[LEAD];

const joined = (box: LeadBox, body: string) => [...box.parts, body].join("\n\n");

/** El contexto con encabezado pendiente (ver la cabecera). Envolver dos veces no cambia nada. */
export function withLead(ctx: PortalContext): PortalContext {
  if (boxOf(ctx)) return ctx;
  const box: LeadBox = { parts: [] };
  const take = (): string | null => {
    if (!box.parts.length) return null;
    const t = box.parts.join("\n\n");
    box.parts = [];
    return t;
  };
  const alone = async () => {
    const t = take();
    if (t) await ctx.reply(t);
  };
  const wrapped: WithBox = {
    ...ctx,
    [LEAD]: box,
    reply: async (body) => {
      const t = take();
      await ctx.reply(t ? `${t}\n\n${body}` : body);
    },
    replyButtons: async (body, buttons, opts = {}) => {
      const send = ctx.replyButtons ? ctx.replyButtons.bind(ctx) : null;
      if (!send) return wrapped.reply(opts.fallback ?? body);
      if (box.parts.length && joined(box, body).length > BUTTON_BODY_MAX) await alone();
      const t = take();
      await send(t ? `${t}\n\n${body}` : body, buttons, t && opts.fallback ? { ...opts, fallback: `${t}\n\n${opts.fallback}` } : opts);
    },
    replyList: async (body, label, rows, opts = {}) => {
      const send = ctx.replyList ? ctx.replyList.bind(ctx) : null;
      if (!send) return wrapped.reply(opts.fallback ?? body);
      if (box.parts.length && joined(box, body).length > LIST_BODY_MAX) await alone();
      const t = take();
      await send(t ? `${t}\n\n${body}` : body, label, rows, t && opts.fallback ? { ...opts, fallback: `${t}\n\n${opts.fallback}` } : opts);
    },
    sendDocument: async (file, fileName, caption, mimeType) => {
      await alone();
      await ctx.sendDocument(file, fileName, caption, mimeType);
    },
    requote: async (t, opts = {}) => {
      const lead = take();
      await ctx.requote(t, lead ? { ...opts, lead } : opts);
    },
  };
  return wrapped;
}

/** Lo dice arriba del siguiente envío del turno (o, sin `withLead`, ahora mismo). */
export async function holdReply(ctx: PortalContext, text: string): Promise<void> {
  const box = boxOf(ctx);
  if (!box) return ctx.reply(text);
  if (text.trim()) box.parts.push(text);
}

/** Manda lo pendiente que no encontró compañía (al terminar el turno). */
export async function flushLead(ctx: PortalContext): Promise<void> {
  const box = boxOf(ctx);
  if (!box?.parts.length) return;
  const t = box.parts.join("\n\n");
  box.parts = [];
  // por el `reply` envuelto no: ya está vacío y va tal cual
  await ctx.reply(t);
}
