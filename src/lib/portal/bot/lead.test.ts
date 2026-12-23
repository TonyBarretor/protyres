/**
 * Corrida T, 3b: lo que se dice antes de la respuesta va en el mismo envío (texto, botones o lista); antes de un documento
 * y si con el encabezado un interactivo pasaría del límite de WhatsApp, va solo; sin `withLead`, como siempre.
 */
import { describe, expect, it } from "vitest";
import { flushLead, holdReply, withLead } from "./lead";
import type { PortalContext } from "./registry";

function fakeCtx() {
  const sent: string[] = [];
  const ctx = {
    reply: async (b: string) => void sent.push(`text:${b}`),
    replyButtons: async (b: string) => void sent.push(`buttons:${b}`),
    replyList: async (b: string) => void sent.push(`list:${b}`),
    sendDocument: async (_f: Buffer, name: string) => void sent.push(`doc:${name}`),
    requote: async (t: string, o: { lead?: string } = {}) => void sent.push(`requote:${t}|${o.lead ?? ""}`),
  } as unknown as PortalContext;
  return { ctx, sent };
}

describe("encabezado en el mismo envío", () => {
  it("se une al siguiente texto, botones o lista", async () => {
    const { ctx, sent } = fakeCtx();
    const c = withLead(ctx);
    await holdReply(c, "🎙️ Entendí: «hola»");
    await c.replyButtons!("¿Sigo?", [{ id: "sí", title: "Sí" }]);
    await holdReply(c, "✔ Guardado");
    await c.reply("Listo");
    expect(sent).toEqual(["buttons:🎙️ Entendí: «hola»\n\n¿Sigo?", "text:✔ Guardado\n\nListo"]);
  });

  it("antes de un documento va solo; lo que sobra se manda al final; al cotizador viaja con el pedido", async () => {
    const { ctx, sent } = fakeCtx();
    const c = withLead(ctx);
    await holdReply(c, "A");
    await c.sendDocument(Buffer.from(""), "cita.ics");
    await holdReply(c, "B");
    await c.requote("cotizar", { voice: "x" });
    await holdReply(c, "C");
    await flushLead(c);
    expect(sent).toEqual(["text:A", "doc:cita.ics", "requote:cotizar|B", "text:C"]);
  });

  it("si con el encabezado los botones pasarían de 1024 caracteres, el encabezado va antes", async () => {
    const { ctx, sent } = fakeCtx();
    const c = withLead(ctx);
    await holdReply(c, "x".repeat(900));
    await c.replyButtons!("y".repeat(200), [{ id: "sí", title: "Sí" }]);
    expect(sent.map((s) => s.split(":")[0])).toEqual(["text", "buttons"]);
  });

  it("sin withLead (contexto armado a mano), holdReply responde en el momento", async () => {
    const { ctx, sent } = fakeCtx();
    await holdReply(ctx, "A");
    expect(sent).toEqual(["text:A"]);
  });
});
