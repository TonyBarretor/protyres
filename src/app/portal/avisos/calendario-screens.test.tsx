/**
 * Corrida S, parte 3 — la tarjeta "Calendario" de Avisos (server component) y sus server actions contra el store JSON en
 * memoria: elegir suscripción crea la dirección y muestra los botones por proveedor con sus pasos y tiempos de refresco;
 * regenerar invalida la anterior; quitarla; elegir la suscripción cancela las invitaciones de llamadas que tenía.
 * Solo se reemplazan la sesión, el store, revalidatePath y redirect.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import type { PortalUser } from "@/lib/portal/store/types";
import { avisosGenerales, prefsDe, setPrefs } from "@/lib/portal/avisos/prefs";
import { feedTokenDe } from "@/lib/portal/avisos/calendario/token";
import { handleCalendarFeed } from "@/lib/portal/avisos/calendario/feed";
import { leerFormCalendario } from "@/lib/portal/avisos/calendario/ui";
import { configureCalendarMailer, type CalendarInviteMail } from "@/lib/portal/calendar/mail";
import { scheduleNextAction } from "@/lib/portal/agenda/schedule";
import { addDays } from "@/lib/portal/ui/time";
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

const { CalendarioCard } = await import("./CalendarioCard");
const actions = await import("./calendario-actions");

const ENV = { PORTAL_SESSION_SECRET: "test-secret-0123456789abcdef", PORTAL_BASE_URL: "https://portal.example.pe" };
const saved: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

beforeEach(async () => {
  store = JsonPortalStore.memory();
  user = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor", email: "frank@example.pe" });
});

async function card(sp: Record<string, string> = {}) {
  const generales = await avisosGenerales(store);
  const prefs = await prefsDe(store, user.id, generales);
  return renderServer(<CalendarioCard user={user} prefs={prefs} generales={generales} searchParams={sp} />);
}

async function redirectOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const m = /^redirect (.+)$/.exec((e as Error).message);
    if (m) return m[1];
    throw e;
  }
  throw new Error("no redirigió");
}

const form = (v: Record<string, string>) => {
  const f = new FormData();
  for (const [k, x] of Object.entries(v)) f.set(k, x);
  return f;
};

describe("tarjeta Calendario", () => {
  it("por defecto: invitaciones y solo visitas marcadas, sin dirección; explica que la suscripción es la recomendada", async () => {
    const html = await card();
    expect(html).toContain("Suscripción (recomendada)");
    expect(html).toMatch(/checked="" value="invitaciones"/);
    expect(html).toMatch(/checked="" value="visitas"/);
    expect(html).not.toContain("Tu dirección privada");
    expect(html).toContain("con las dos, cada evento saldría dos veces");
  });

  it("elegir la suscripción crea la dirección: botones por proveedor, pasos (Outlook de escritorio incluido) y tiempos de refresco", async () => {
    expect(await redirectOf(actions.guardarCalendario(form({ calendario: "suscripcion", calendarioAlcance: "todo_con_hora" })))).toBe("/portal/avisos?calendario=creada#calendario");
    const prefs = await prefsDe(store, user.id);
    expect(prefs).toMatchObject({ calendario: "suscripcion", calendarioAlcance: "todo_con_hora", feedSinHora: false });
    const token = (await feedTokenDe(store, user.id))!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const html = await card({ calendario: "creada" });
    expect(html).toContain("creé tu dirección privada");
    expect(html).toContain(`https://portal.example.pe/api/calendario/${token}.ics`);
    expect(html).toContain(`webcal://portal.example.pe/api/calendario/${token}.ics`);
    for (const b of ["Agregar a Google Calendar", "Agregar a Outlook (personal)", "Agregar a Outlook (trabajo)", "Agregar al iPhone", "Copiar dirección", "Regenerar dirección"]) expect(html).toContain(b);
    expect(html).toContain("https://calendar.google.com/calendar/r?cid=webcal%3A%2F%2Fportal.example.pe");
    expect(html).toContain("https://outlook.live.com/calendar/0/addfromweb?url=");
    expect(html).toContain("https://outlook.office.com/calendar/0/addfromweb?url=");
    expect(html).toContain("Solo este PC");
    expect(html).toContain("Desde Internet");
    expect(html).toContain("Calendarios de Internet");
    expect(html).toContain("Outlook: cada 3 a 6 horas, a veces más de 24 h.");
    expect(html).toContain("Google: puede tardar hasta un día.");
    expect(html).toContain("iPhone: según el ajuste del teléfono");
  });

  it("regenerar invalida la dirección anterior; quitarla deja «ninguno»", async () => {
    await redirectOf(actions.guardarCalendario(form({ calendario: "suscripcion", calendarioAlcance: "visitas" })));
    const t1 = (await feedTokenDe(store, user.id))!;
    expect(await redirectOf(actions.regenerarDireccion())).toBe("/portal/avisos?calendario=regenerada#calendario");
    const t2 = (await feedTokenDe(store, user.id))!;
    expect(t2).not.toBe(t1);
    const req = () => new Request("https://portal.example.pe/api/calendario/x.ics");
    expect((await handleCalendarFeed(req(), `${t1}.ics`, { store, env: ENV })).status).toBe(404);
    expect((await handleCalendarFeed(req(), `${t2}.ics`, { store, env: ENV })).status).toBe(200);
    expect(await card({ calendario: "regenerada" })).toContain("la anterior ya no sirve");

    expect(await redirectOf(actions.quitarDireccion())).toBe("/portal/avisos?calendario=quitada#calendario");
    expect(await store.getCalendarFeed(user.id)).toBeNull();
    expect((await prefsDe(store, user.id)).calendario).toBe("no");
    expect((await handleCalendarFeed(req(), `${t2}.ics`, { store, env: ENV })).status).toBe(404);
  });

  it("pasar de invitaciones a la suscripción cancela la invitación de una llamada con hora (no se ve dos veces)", async () => {
    const mails: CalendarInviteMail[] = [];
    configureCalendarMailer(async (m) => {
      mails.push(m);
      return { sent: true };
    });
    try {
      const { ids } = await store.upsertCompanies([{ ruc: "20100000002", razonSocial: "ZBUSS S.A.C." }]);
      await store.setOwner(ids["20100000002"], user.id);
      await setPrefs(store, user.id, { calendarioAlcance: "todo_con_hora" });
      const now = new Date();
      await scheduleNextAction(store, { companyId: ids["20100000002"], tipo: "llamar", user, dueAt: addDays(now, 2), conHora: true, origen: "agenda", now });
      expect(mails.map((m) => m.method)).toEqual(["REQUEST"]);
      await redirectOf(actions.guardarCalendario(form({ calendario: "suscripcion", calendarioAlcance: "todo_con_hora" })));
      expect(mails.map((m) => m.method)).toEqual(["REQUEST", "CANCEL"]);
    } finally {
      configureCalendarMailer(null);
    }
  });

  it("formulario inválido: no guarda", async () => {
    expect(leerFormCalendario(form({ calendario: "ambos", calendarioAlcance: "visitas" }))).toBeNull();
    expect(leerFormCalendario(form({ calendario: "no", calendarioAlcance: "x" }))).toBeNull();
    expect(leerFormCalendario(form({ calendario: "no", calendarioAlcance: "visitas", feedSinHora: "1" }))).toEqual({ calendario: "no", calendarioAlcance: "visitas", feedSinHora: true });
    expect(await redirectOf(actions.guardarCalendario(form({ calendario: "ambos", calendarioAlcance: "visitas" })))).toBe("/portal/avisos?calendario=invalido#calendario");
  });
});
