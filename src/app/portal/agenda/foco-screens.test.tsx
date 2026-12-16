/**
 * Corrida S, parte 4 — al tocar un aviso del teléfono se abre la Agenda en esa tarea (?tarea=<clave>): resaltada arriba,
 * con Hecho / Reprogramar / No fui y "Responder por WhatsApp" (wa.me del bot con el texto ya escrito); el botón tocado en
 * la notificación (&accion=) abre su panel. Y la tarjeta "Recibir avisos en este teléfono" de Avisos.
 */
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import type { PortalUser } from "@/lib/portal/store/types";
import { scheduleNextAction } from "@/lib/portal/agenda/schedule";
import { atLimaHour } from "@/lib/portal/agenda/fechas";
import { addDays, limaDateKey } from "@/lib/portal/ui/time";
import { renderServer } from "../_test/render";
import { panelDe, responderWhatsapp, textoWhatsapp } from "./FocoTarea";

const store = JsonPortalStore.memory();
let user: PortalUser;

vi.mock("@/lib/portal/auth/session", async (orig) => ({ ...(await orig<object>()), requireUser: async () => user }));
vi.mock("@/lib/portal/store", () => ({ getPortalStore: async () => store }));
vi.mock("@/lib/portal/store/request-memo", () => ({ requestStore: async () => store }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  usePathname: () => "/portal/agenda",
}));

const { default: AgendaPage } = await import("./page");
const { default: AvisosPage } = await import("../avisos/page");
const sp = (v: Record<string, string> = {}) => Promise.resolve(v);
let llamada = "";
let visita = "";
const saved: Record<string, string | undefined> = {};

beforeAll(async () => {
  for (const k of ["PORTAL_BOT_WHATSAPP", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"]) saved[k] = process.env[k];
  process.env.PORTAL_BOT_WHATSAPP = "51 999 888 777";
  delete process.env.VAPID_PUBLIC_KEY;
  delete process.env.VAPID_PRIVATE_KEY;
  user = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
  const r = await store.upsertCompanies([
    { ruc: "20100000001", razonSocial: "ZBUSS SAC" },
    { ruc: "20100000002", razonSocial: "PRISMA SAC" },
  ]);
  for (const id of Object.values(r.ids)) await store.setOwner(id, user.id);
  const u = { id: user.id, nombre: user.nombre, rol: user.rol };
  const day = limaDateKey(addDays(new Date(), 1));
  const a = await scheduleNextAction(store, { companyId: r.ids["20100000001"], tipo: "llamar", user: u, dueAt: atLimaHour(day, "10:30")!, conHora: true, origen: "agenda" });
  const b = await scheduleNextAction(store, { companyId: r.ids["20100000002"], tipo: "visita", user: u, dueAt: atLimaHour(day, "11:00")!, conHora: true, origen: "agenda" });
  llamada = `na:${a.ok ? a.action!.id : 0}`;
  visita = `na:${b.ok ? b.action!.id : 0}`;
});

afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("Agenda abierta desde un aviso", () => {
  it("la tarea del aviso arriba, resaltada, con sus acciones y Responder por WhatsApp", async () => {
    const html = await renderServer(await AgendaPage({ searchParams: sp({ tarea: llamada }) }));
    const foco = html.slice(html.indexOf('id="foco"'), html.indexOf("</section>", html.indexOf('id="foco"')));
    expect(foco).toContain("Del aviso");
    expect(foco).toContain("ZBUSS SAC");
    expect(foco).toContain(">Hecho<");
    expect(foco).toContain(">Reprogramar<");
    expect(foco).not.toContain(">No fui<");
    expect(foco).toContain(`href="https://wa.me/51999888777?text=${encodeURIComponent("llamé a ZBUSS SAC, ")}"`);
    expect(foco).toContain("Responder por WhatsApp");
  });

  it("visita: Sí, fui · Reprogramar · No fui; el botón de la notificación abre su panel", async () => {
    const html = await renderServer(await AgendaPage({ searchParams: sp({ tarea: visita, accion: "no_fui" }) }));
    const foco = html.slice(html.indexOf('id="foco"'));
    expect(foco).toContain(">No fui<");
    expect(foco).toContain("¿Qué pasó?"); // panel de No fui abierto
  });

  it("una tarea que ya no está: lo dice, sin romper la Agenda", async () => {
    const html = await renderServer(await AgendaPage({ searchParams: sp({ tarea: "na:999999" }) }));
    expect(html).toContain("Esa tarea ya no está pendiente");
    expect(html).toContain("<h1>Agenda</h1>");
  });

  it("panel según el botón; texto de WhatsApp por tipo", () => {
    expect(panelDe({ tipo: "visita" }, undefined, false)).toBe("visita");
    expect(panelDe({ tipo: "visita" }, "fui", false)).toBe("como");
    expect(panelDe({ tipo: "llamar" }, "reprogramar", true)).toBe("fecha");
    expect(panelDe({ tipo: "llamar" }, "no_fui", true)).toBeNull();
    expect(textoWhatsapp({ tipo: "visita", titulo: "Visita", razonSocial: "PRISMA" })).toBe("visité PRISMA, ");
    expect(textoWhatsapp({ tipo: "whatsapp", titulo: "WhatsApp", razonSocial: "PRISMA" })).toBe("le escribí a PRISMA, ");
    expect(responderWhatsapp({ tipo: "llamar", titulo: "Llamar", razonSocial: "X" }, { PORTAL_BOT_WHATSAPP: "+51 999 000 111" })).toBe("https://wa.me/51999000111?text=llam%C3%A9%20a%20X%2C%20");
  });
});

describe("Avisos: Recibir avisos en este teléfono", () => {
  it("sin claves VAPID: lo dice; qué se avisa con sus casillas; degradación honesta sin el disparador", async () => {
    const html = await renderServer(await AvisosPage({ searchParams: sp() }));
    expect(html).toContain("Recibir avisos en este teléfono");
    expect(html).toContain('name="tareaConHora"');
    expect(html).toContain('name="tambienPorCorreo"');
    expect(html).toContain("los avisos a la hora salen cuando alguien usa el portal o el bot y en el cron diario");
  });

  it("con el disparador corriendo, no muestra la advertencia", async () => {
    await store.setPortalSetting("avisos:disparador", { cron: new Date().toISOString() }, null);
    const html = await renderServer(await AvisosPage({ searchParams: sp({ telefono: "guardado" }) }));
    expect(html).not.toContain("cuando alguien usa el portal o el bot");
    expect(html).toContain("Guardado.");
  });
});
