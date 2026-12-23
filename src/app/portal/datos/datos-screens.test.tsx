/**
 * Corrida O — /portal/datos (server component real) con los stores JSON en memoria: base vacía, parcial y completa; acceso
 * negado al vendedor; las subidas con vista previa; lo que se carga en el servidor dice "contacta al administrador" y no
 * hay comandos ni nombres técnicos en pantalla. Solo se reemplazan la sesión, los stores y las server actions.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { hasTechText } from "@/lib/guard/user-text";
import { partialStores, row } from "@/lib/portal/datos/__fixtures__/data";
import type { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import { JsonPortalStore as Portal } from "@/lib/portal/store/json-portal-store";
import type { PortalUser } from "@/lib/portal/store/types";
import { JsonStore } from "@/lib/store/json-store";

let portal: JsonPortalStore;
let prices: JsonStore;
let user: PortalUser;

vi.mock("@/lib/portal/auth/session", async (orig) => ({ ...(await orig<object>()), requireUser: async () => user }));
vi.mock("@/lib/portal/store", () => ({ getPortalStore: async () => portal }));
vi.mock("@/lib/store", () => ({ getStore: async () => prices }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("./actions", () => ({ previewDataUpload: async () => ({ ok: false, error: "" }), confirmDataUpload: async () => ({ ok: false, error: "" }) }));

const visible = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/g, " ");

async function render(): Promise<string> {
  const { default: Page } = await import("./page");
  return renderToStaticMarkup(await Page());
}

let admin: PortalUser;
let vendedor: PortalUser;

beforeAll(async () => {
  const s = await partialStores();
  prices = s.prices;
  portal = s.portal;
  admin = (await portal.getUserByWhatsapp("51900000009"))!;
  vendedor = (await portal.getUserByWhatsapp("51900000001"))!;
});

describe("/portal/datos", () => {
  it("base parcial (administrador): tarjetas por fuente con semáforo, fecha, quién y las subidas", async () => {
    user = admin;
    const html = await render();
    const text = visible(html);
    expect(text).toContain("Datos del sistema");
    for (const g of ["Cotizador", "Ventas", "Empresas y clientes", "Match Venta y puntajes", "Equipo"]) expect(text).toContain(g);
    expect(html).toMatch(/<h3 id="dt-stock">Stock propio<\/h3><span class="dt-badge" data-estado="desactualizado">Desactualizado hace \d+ días<\/span>/);
    expect(text).toContain("2 productos · 36 unidades");
    expect(text).toContain("23/11/2026 (del archivo)");
    expect(text).toContain("quién: desconocido");
    expect(text).toContain("STOCK PROTYRES 23112026.pdf");
    expect(text).toContain("siguen contando como stock");
    expect(html).toMatch(/<h3 id="dt-ventas">Ventas reales<\/h3><span class="dt-badge" data-estado="falta">Falta cargar<\/span>/);
    // subidas: stock, proveedores y contactos aquí; ventas en "Subir ventas"
    for (const id of ["subir-stock", "subir-proveedores", "subir-contactos"]) expect(html).toContain(`id="${id}"`);
    expect(html).toContain('href="/portal/ventas"');
    expect(text).toContain("Vista previa");
    // lo del servidor (padrón del MTC, SUNAT): contacta al administrador, sin comandos
    expect(text).toContain("contacta al administrador");
    // el nombre de un archivo subido ("STOCK PROTYRES 23112026.pdf") es un dato, no un comando ni una variable
    const tech = text
      .replace(/\S+\.(?:pdf|xlsx|csv)\b/gi, " ")
      .split(/\s{2,}/)
      .filter((t) => hasTechText(t));
    expect(tech).toEqual([]);
  });

  it("base vacía: todo lo que se carga con un archivo dice Falta cargar", async () => {
    const savedP = portal;
    const savedS = prices;
    portal = Portal.memory();
    prices = JsonStore.memory();
    admin = await portal.upsertUser({ nombre: "Ana Admin", whatsapp: "51900000009", rol: "admin" });
    user = admin;
    const html = await render();
    // stock, lista propia, precios, proveedores, ventas, MTC, SUNAT, contactos y prioritarios; Match Venta y puntajes se calculan
    expect((html.match(/data-estado="falta">Falta cargar/g) ?? []).length).toBe(9);
    expect((html.match(/data-estado="falta">Falta calcular/g) ?? []).length).toBe(2);
    expect(visible(html)).toContain("Nunca se cargó el reporte de Odoo");
    portal = savedP;
    prices = savedS;
    admin = (await portal.getUserByWhatsapp("51900000009"))!;
  });

  it("base completa: el stock de hoy queda al día y dice quién lo subió", async () => {
    const today = new Date().toISOString().slice(0, 10);
    await prices.upsertRows([row("p1", { priceDate: today, sourceRef: "STOCK_HOY.pdf" })]);
    await portal.recordDataLoad({ fuente: "stock", archivo: "STOCK_HOY.pdf", filas: 1, canal: "portal", usuario: "Ana Admin", userId: admin.id });
    user = admin;
    const html = await render();
    expect(html).toMatch(/<h3 id="dt-stock">Stock propio<\/h3><span class="dt-badge" data-estado="al_dia">Al día<\/span>/);
    expect(visible(html)).toContain("· Ana Admin");
  });

  it("vendedor: acceso negado, sin datos ni subidas", async () => {
    user = vendedor;
    const html = await render();
    expect(visible(html)).toContain("Esta página es para el supervisor y el administrador.");
    expect(html).not.toContain("dt-card");
    expect(html).not.toContain("subir-stock");
  });

  it("corrida M: tarjeta Correo en lenguaje llano y 'Enviar aviso de prueba' solo para el administrador", async () => {
    const prev = { ...process.env };
    try {
      Object.assign(process.env, { RESEND_API_KEY: "re_test", EMAIL_FROM: "Cotizaciones <cotizaciones@envios.example-360.pe>", EMAIL_REDIRECT_TO: "pruebas@example.pe" });
      delete process.env.SURVEY_NOTIFY_TO;
      user = admin;
      const html = await render();
      const text = visible(html).replace(/\s+/g, " ");
      expect(html).toContain('id="correo"');
      expect(text).toContain("El envío de correo está activo. Sale desde cotizaciones@envios.example-360.pe");
      expect(text).toContain("Desviado a pruebas@example.pe");
      expect(text).toContain("Avisos de encuesta por correo: sin destinatarios");
      expect(text).toContain("Enviar aviso de prueba");
      const card = html.slice(html.indexOf('id="correo"'), html.indexOf("</article>", html.indexOf('id="correo"')));
      expect(hasTechText(visible(card))).toBe(false);
    } finally {
      for (const k of ["RESEND_API_KEY", "EMAIL_FROM", "EMAIL_REDIRECT_TO"]) if (prev[k] === undefined) delete process.env[k];
      Object.assign(process.env, prev);
    }
  });

  it("corrida T (parte C): «Lo que el bot no entendió», con Enseñar, solo para el administrador; la voz aparte", async () => {
    const vico = (await portal.getUserByWhatsapp("51900000001"))!;
    await portal.addNoEntendido({ userId: vico.id, phone: "51900000001", texto: "¿Qué hay pa hoy?", resolucion: "sugerencias" });
    await portal.addNoEntendido({ userId: vico.id, phone: "51900000001", texto: "que hay pa hoy", resolucion: "comando", comando: "agenda" });
    await portal.addNoEntendido({ userId: vico.id, phone: "51900000001", texto: "estado de septa bus", voz: true, transcripcion: true, resolucion: "nada" });
    user = admin;
    const html = await render();
    const card = html.slice(html.indexOf('id="no-entendidos"'), html.indexOf("</article>", html.indexOf('id="no-entendidos"')));
    const t = visible(card).replace(/\s+/g, " ");
    expect(t).toContain("Lo que el bot no entendió");
    expect(t).toContain("«que hay pa hoy» 2 veces · 1 persona");
    expect(t).toContain("Posibles errores de transcripción (voz)");
    expect(t).toContain("«estado de septa bus» 1 vez");
    expect((card.match(/>Enseñar</g) ?? []).length).toBe(2);
    expect(card).toContain('name="ids" value="2,1"');
    expect(card).toContain('value="que hay pa hoy"');
    expect(hasTechText(t)).toBe(false);
    // el supervisor ve Datos pero no esta tarjeta
    const juan = await portal.upsertUser({ nombre: "Juan Supervisor", whatsapp: "51900000008", rol: "supervisor", email: "juan@ejemplo.pe" });
    user = juan;
    expect(await render()).not.toContain('id="no-entendidos"');
  });

  it("corrida S: dice qué usuarios activos no tienen correo (no reciben los recordatorios; sí el resumen por WhatsApp)", async () => {
    user = admin;
    const card = (html: string) => visible(html.slice(html.indexOf('id="sin-correo"'), html.indexOf("</article>", html.indexOf('id="sin-correo"')))).replace(/\s+/g, " ");
    let t = card(await render());
    expect(t).toContain("Recordatorios por correo");
    expect(t).toContain("2 sin correo");
    expect(t).toContain("Ana Admin (admin)");
    expect(t).toContain("Vico Vendedor (vendedor)");
    expect(t).toContain("les sigue llegando el resumen por WhatsApp");
    expect(hasTechText(t)).toBe(false);
    await portal.upsertUser({ nombre: "Vico Vendedor", whatsapp: "51900000001", rol: "vendedor", email: "vico@ejemplo.pe" });
    t = card(await render());
    expect(t).toContain("1 sin correo");
    expect(t).not.toContain("Vico Vendedor");
    await portal.upsertUser({ nombre: "Vico Vendedor", whatsapp: "51900000001", rol: "vendedor", email: null });
  });
});
