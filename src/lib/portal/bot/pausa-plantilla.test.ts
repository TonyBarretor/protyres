/**
 * Corrida T (parte D) — plantilla de WhatsApp del aviso de una pausa por vencer: configuración (sin variables el canal se
 * salta sin error), `portal:whatsapp-template-check` con fetch inyectado (aprobada, pendiente, rechazada, otro idioma, no
 * existe), el botón de respuesta rápida de la plantilla que vuelve por el webhook como botón del portal, y la página del
 * enlace del correo por la ruta /r/<token>.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET, POST } from "../../../app/r/[token]/route";
import { JsonPortalStore, __setPortalStoreForTests } from "../store";
import { parseWebhook } from "../../whatsapp/webhook";
import { firmarEnlacePausa } from "./pausa-enlace";
import { revisarPlantilla } from "../../../cli/portal-whatsapp-template-check";
import { enviarPlantilla, limpiarVariable, PLANTILLA_TEXTO, plantillaConfig } from "./pausa-plantilla";
import { addPaused, pausedOf } from "./state";

const CFG = { WHATSAPP_TEMPLATE_RECORDATORIO: "recordatorio_pendiente", WHATSAPP_TEMPLATE_LANG: "es", WHATSAPP_TOKEN: "tok", WHATSAPP_BUSINESS_ACCOUNT_ID: "777", WHATSAPP_PHONE_NUMBER_ID: "123" };

function graph(data: unknown, status = 200) {
  const calls: string[] = [];
  const f = (async (url: string) => (calls.push(String(url)), new Response(JSON.stringify(data), { status }))) as unknown as typeof fetch;
  return { f, calls };
}

const tpl = (o: { status?: string; language?: string; category?: string; body?: string; buttons?: number } = {}) => ({
  name: "recordatorio_pendiente",
  status: o.status ?? "APPROVED",
  language: o.language ?? "es",
  category: o.category ?? "UTILITY",
  components: [
    { type: "BODY", text: o.body ?? PLANTILLA_TEXTO.cuerpo },
    { type: "FOOTER", text: PLANTILLA_TEXTO.pie },
    { type: "BUTTONS", buttons: Array.from({ length: o.buttons ?? 3 }, (_, i) => ({ type: "QUICK_REPLY", text: PLANTILLA_TEXTO.botones[i] ?? "x" })) },
  ],
});

describe("configuración", () => {
  it("sin nombre o sin idioma el canal está apagado (y enviar no llama a la red)", async () => {
    expect(plantillaConfig({})).toBeNull();
    expect(plantillaConfig({ WHATSAPP_TEMPLATE_RECORDATORIO: "x" })).toBeNull();
    expect(plantillaConfig({ WHATSAPP_TEMPLATE_RECORDATORIO: " x ", WHATSAPP_TEMPLATE_LANG: "es_PE" })).toEqual({ nombre: "x", idioma: "es_PE" });
    const g = graph({});
    expect(await enviarPlantilla("51900000001", ["a", "b"], ["continuar 1"], { env: {}, fetch: g.f })).toEqual({ ok: false, error: "plantilla sin configurar" });
    expect(g.calls).toEqual([]);
  });

  it("las variables van sin saltos de línea (Meta los rechaza)", () => {
    expect(limpiarVariable("pedido de\nZBUSS\t(falta)")).toBe("pedido de ZBUSS (falta)");
  });

  it("el texto a registrar: utilidad, 2 variables, 3 botones de respuesta rápida", () => {
    expect(PLANTILLA_TEXTO.categoria).toBe("UTILITY");
    expect(PLANTILLA_TEXTO.cuerpo.match(/\{\{\d\}\}/g)).toEqual(["{{1}}", "{{2}}"]);
    expect(PLANTILLA_TEXTO.botones).toEqual(["Continuar", "Guardar 48 h más", "Descartar"]);
    expect(PLANTILLA_TEXTO.botones.every((b) => b.length <= 20)).toBe(true);
  });
});

describe("portal:whatsapp-template-check (solo lectura, fetch inyectado)", () => {
  it("sin configurar: dice qué registrar, sin llamar a la red", async () => {
    const g = graph({});
    const r = await revisarPlantilla({ WHATSAPP_TOKEN: "t" }, { fetch: g.f });
    expect(r.estado).toBe("sin_configurar");
    expect(r.lineas.join("\n")).toContain(PLANTILLA_TEXTO.cuerpo);
    expect(g.calls).toEqual([]);
  });

  it("aprobada en su idioma (consulta la cuenta de WhatsApp Business por nombre)", async () => {
    const g = graph({ data: [tpl()] });
    const r = await revisarPlantilla(CFG, { fetch: g.f });
    expect(r.estado).toBe("aprobada");
    expect(g.calls[0]).toMatch(/^https:\/\/graph\.facebook\.com\/v22\.0\/777\/message_templates\?name=recordatorio_pendiente&/);
    expect(r.lineas.join("\n")).not.toContain("⚠️");
  });

  it("pendiente, rechazada, en otro idioma, inexistente, con otras variables o de marketing", async () => {
    expect((await revisarPlantilla(CFG, { fetch: graph({ data: [tpl({ status: "PENDING" })] }).f })).estado).toBe("pendiente");
    expect((await revisarPlantilla(CFG, { fetch: graph({ data: [{ ...tpl({ status: "REJECTED" }), rejected_reason: "INVALID_FORMAT" }] }).f })).lineas.join("\n")).toContain("Rechazada (INVALID_FORMAT)");
    expect((await revisarPlantilla(CFG, { fetch: graph({ data: [tpl({ language: "es_PE" })] }).f })).estado).toBe("otro_idioma");
    expect((await revisarPlantilla(CFG, { fetch: graph({ data: [] }).f })).estado).toBe("no_existe");
    const raro = await revisarPlantilla(CFG, { fetch: graph({ data: [tpl({ body: "Hola {{1}}", category: "MARKETING", buttons: 1 })] }).f });
    expect(raro.lineas.join("\n")).toMatch(/1 variables[\s\S]*1 botones[\s\S]*marketing/);
  });

  it("errores de la Graph API y sin credenciales", async () => {
    expect((await revisarPlantilla(CFG, { fetch: graph({ error: { message: "Invalid OAuth access token" } }, 401).f })).lineas[0]).toContain("401: Invalid OAuth access token");
    expect((await revisarPlantilla({ ...CFG, WHATSAPP_BUSINESS_ACCOUNT_ID: "" })).estado).toBe("sin_credenciales");
  });
});

describe("botón de la plantilla por el webhook", () => {
  it("payload del portal → botón del portal (`continuar 2`), como un interactivo; sin payload del portal, el texto como siempre", () => {
    const msg = (button: unknown) => parseWebhook({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { messages: [{ id: "w1", from: "51900000001", timestamp: "1", type: "button", button }] } }] }] }).messages[0];
    expect(msg({ text: "Guardar 48 h más", payload: "pt:prorrogar 2" })).toMatchObject({ type: "interactive", interactiveType: "button_reply", interactiveId: "pt:prorrogar 2", interactiveTitle: "Guardar 48 h más", text: "prorrogar 2" });
    expect(msg({ text: "Sí", payload: "OTRA_COSA" })).toMatchObject({ type: "button", text: "Sí" });
  });
});

describe("/r/<token> con un enlace de pausa", () => {
  const SECRET = "test-secret-0123456789abcdef";
  const saved: Record<string, string | undefined> = {};
  let store: JsonPortalStore;
  beforeEach(() => {
    for (const k of ["PORTAL_SESSION_SECRET", "PORTAL_BOT_WHATSAPP"]) saved[k] = process.env[k];
    process.env.PORTAL_SESSION_SECRET = SECRET;
    process.env.PORTAL_BOT_WHATSAPP = "51999000111";
    store = JsonPortalStore.memory();
    __setPortalStoreForTests(store);
  });
  afterEach(() => {
    __setPortalStoreForTests(null);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("GET muestra el proceso y los tres botones sin cambiar nada; POST descartar lo saca", async () => {
    const u = await store.upsertUser({ nombre: "Frank", whatsapp: "51900000001", rol: "vendedor" });
    const at = new Date();
    const p = await addPaused(store, "51900000001", { step: { kind: "intent_choice", text: "hola", occurredAt: at.toISOString(), createdAt: at.toISOString() }, companyId: null, label: "pedido de ZBUSS", missing: "falta fecha de entrega", pausedAt: at.toISOString() });
    const token = firmarEnlacePausa({ userId: u.id, ref: p.ref, pausedAt: p.pausedAt, vence: new Date(at.getTime() + 96 * 3600_000) });
    const params = Promise.resolve({ token });
    const get = await GET(new Request(`https://portal.example.pe/r/${token}`), { params });
    const html = await get.text();
    expect(get.status).toBe(200);
    expect(html).toContain("Quedó a medias en el bot");
    expect(html).toContain("pedido de ZBUSS");
    expect(html).toContain('href="https://wa.me/51999000111?text=continuar%201"');
    expect(html).toContain('value="prorrogar">Guardar 48 h más');
    expect(html).toContain('value="descartar">Descartar');
    expect(get.headers.get("x-robots-tag")).toContain("noindex");
    expect(pausedOf(await store.getPortalConversation("51900000001"))).toHaveLength(1);
    const fd = new FormData();
    fd.set("opcion", "descartar");
    const post = await POST(new Request(`https://portal.example.pe/r/${token}`, { method: "POST", body: fd }), { params });
    expect(await post.text()).toContain("Descarté: pedido de ZBUSS. No guardé nada.");
    expect(pausedOf(await store.getPortalConversation("51900000001"))).toEqual([]);
  });

  it("un token cualquiera sigue siendo un enlace de la Agenda (404 de siempre)", async () => {
    const res = await GET(new Request("https://portal.example.pe/r/abc.def"), { params: Promise.resolve({ token: "abc.def" }) });
    expect(res.status).toBe(404);
  });
});

