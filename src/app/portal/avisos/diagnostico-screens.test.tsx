/**
 * Corrida U — tarjetas "Mi correo" y "Últimos avisos" de Avisos (server components) y la server action de Mi correo
 * contra el store JSON en memoria. Solo se reemplazan la sesión, el store, revalidatePath y redirect.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hasTechText } from "@/lib/guard/user-text";
import { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import type { PortalUser } from "@/lib/portal/store/types";
import { avisosGenerales } from "@/lib/portal/avisos/prefs";
import { renderServer } from "../_test/render";

let store: JsonPortalStore;
let user: PortalUser;

vi.mock("@/lib/portal/auth/session", async (orig) => ({ ...(await orig<object>()), requireUser: async () => user }));
vi.mock("@/lib/portal/store", () => ({ getPortalStore: async () => store }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));

const { MiCorreoCard } = await import("./MiCorreoCard");
const { UltimosAvisosCard } = await import("./UltimosAvisosCard");
const { guardarMiCorreoAction } = await import("./diagnostico-actions");

const visible = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/g, " ").replace(/\s+/g, " ");
const T0 = new Date("2026-12-17T20:25:00Z"); // 15:25 de Lima

beforeEach(async () => {
  store = JsonPortalStore.memory();
  user = await store.upsertUser({ nombre: "Tony", whatsapp: "51900000009", rol: "admin" });
});

async function redirectOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const m = /^redirect (.+)$/.exec((e as Error).message);
    if (m) return decodeURIComponent(m[1]);
    throw e;
  }
  throw new Error("no redirigió");
}

describe("Mi correo", () => {
  it("sin correo: lo pide (sin respaldo); con correo: dice a dónde llegan", async () => {
    let t = visible(await renderServer(<MiCorreoCard user={user} searchParams={{}} />));
    expect(t).toContain("No tienes correo registrado");
    expect(t).toContain("no hay respaldo por correo");
    t = visible(await renderServer(<MiCorreoCard user={{ ...user, email: "tony@ejemplo.pe" }} searchParams={{ correo_ok: "Listo" }} />));
    expect(t).toContain("llegan a tony@ejemplo.pe");
    expect(t).toContain("Listo");
    expect(hasTechText(t)).toBe(false);
  });

  it("la acción guarda el correo del usuario de la sesión y valida el formato", async () => {
    const f = (v: string) => {
      const x = new FormData();
      x.set("email", v);
      return x;
    };
    expect(await redirectOf(guardarMiCorreoAction(f("tony@")))).toContain("correo_error=Ese correo no tiene un formato válido");
    expect((await store.getUser(user.id))?.email ?? null).toBeNull();
    expect(await redirectOf(guardarMiCorreoAction(f("tony@ejemplo.pe")))).toContain("correo_ok=");
    expect((await store.getUser(user.id))?.email).toBe("tony@ejemplo.pe");
  });
});

describe("Últimos avisos", () => {
  it("muestra qué era, cuándo debía salir, el canal y el estado; el administrador alterna a los de todos", async () => {
    const frank = await store.upsertUser({ nombre: "Frank", whatsapp: "51900000001", rol: "vendedor", email: "frank@ejemplo.pe" });
    const push = await store.claimReminderSend({ userId: user.id, tipo: "tarea_con_hora", canal: "push", dedupeKey: "hora:na:1:x:push", dia: "2026-12-17", asunto: "Llamar a PRISMA", estado: "enviado", at: T0 });
    await store.updateReminderSend(push!.id, { providerStatus: "201", motivo: "sin_correo" });
    await store.claimReminderSend({ userId: frank.id, tipo: "vencidas", canal: "push", dedupeKey: "vencidas:f:omitido", dia: "2026-12-17", asunto: "Tienes 2 tareas atrasadas", estado: "omitido", motivo: "tope", at: T0 });
    const generales = await avisosGenerales(store);
    let html = await renderServer(<UltimosAvisosCard user={user} generales={generales} searchParams={{}} />);
    let t = visible(html);
    expect(t).toContain("Últimos avisos");
    expect(t).toContain("Aviso de tarea con hora: Llamar a PRISMA");
    expect(t).toContain("Debía salir");
    expect(t).toContain("15:25");
    expect(t).toContain("Enviado al teléfono, sin confirmar que se mostró");
    expect(t).toContain("sin correo de respaldo");
    expect(t).not.toContain("Frank");
    expect(html).toContain('href="/portal/avisos?avisos=todos#ultimos"');
    html = await renderServer(<UltimosAvisosCard user={user} generales={generales} searchParams={{ avisos: "todos" }} />);
    t = visible(html);
    expect(t).toContain("Frank");
    expect(t).toContain("No salió");
    expect(t).toContain("se llegó al tope diario de avisos");
    // el vendedor no ve el botón ni los de otros
    html = await renderServer(<UltimosAvisosCard user={frank} generales={generales} searchParams={{ avisos: "todos" }} />);
    expect(html).not.toContain("avisos=todos");
    expect(visible(html)).not.toContain("Llamar a PRISMA");
  });
});
