/**
 * Corrida S, parte 3 — la suscripción al calendario y las invitaciones de llamadas contra Postgres: el token se vuelve a
 * armar desde calendar_feeds (created_at exacto al milisegundo) en otra instancia (la ruta es otra función de Vercel),
 * la ruta responde con la Agenda, regenerar y revokeAccess la anulan, y las invitaciones quedan en reminder_sends sin
 * duplicados (clave única) aunque dos conciliaciones corran a la vez.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { PortalUser } from "../lib/portal/store/types";
import { atLimaHour } from "../lib/portal/agenda/fechas";
import { scheduleNextAction } from "../lib/portal/agenda/schedule";
import { revokeAccess } from "../lib/portal/auth/tokens";
import { configureCalendarMailer, type CalendarInviteMail } from "../lib/portal/calendar/mail";
import { setPrefs } from "../lib/portal/avisos/prefs";
import { feedTokenDe, regenerarFeed } from "../lib/portal/avisos/calendario/token";
import { handleCalendarFeed } from "../lib/portal/avisos/calendario/feed";
import { INVITE_CANCEL_TIPO, INVITE_TIPO, syncTaskInvites } from "../lib/portal/avisos/calendario/invitaciones";
import { testDbUrl, truncateAll } from "./harness";

const ENV = { PORTAL_SESSION_SECRET: "test-secret-0123456789abcdef", PORTAL_BASE_URL: "https://portal.example.pe" };
const NOW = new Date("2026-12-16T15:00:00Z");
let a: PgPortalStore;
let b: PgPortalStore;
let frank: PortalUser;
let Z: number;

beforeAll(async () => {
  await truncateAll(testDbUrl());
  a = PgPortalStore.connect(testDbUrl());
  b = PgPortalStore.connect(testDbUrl());
  frank = await a.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor", email: "frank@example.pe" });
  const { ids } = await a.upsertCompanies([
    { ruc: "20100000001", razonSocial: "TRANSPORTES PRISMA SAC" },
    { ruc: "20100000002", razonSocial: "ZBUSS S.A.C." },
  ]);
  await a.setOwner(ids["20100000001"], frank.id);
  await a.setOwner(ids["20100000002"], frank.id);
  Z = ids["20100000002"];
  await scheduleNextAction(a, { companyId: ids["20100000001"], tipo: "visita", user: frank, dueAt: atLimaHour("2026-12-18", "10:00")!, conHora: true, origen: "agenda", now: NOW });
});
afterAll(async () => {
  configureCalendarMailer(null);
  await Promise.all([a?.close(), b?.close()]);
});

const req = () => new Request("https://portal.example.pe/api/calendario/x.ics", { headers: { "x-forwarded-for": "200.1.2.3" } });

describe("suscripción al calendario (Postgres)", () => {
  it("el token se vuelve a armar desde la fila en otra instancia; la ruta responde; regenerar y revokeAccess la anulan", async () => {
    const t1 = await regenerarFeed(a, frank.id, { env: ENV, now: new Date("2026-12-16T15:00:00.123Z") });
    expect(await feedTokenDe(b, frank.id, ENV)).toBe(t1);
    const ok = await handleCalendarFeed(req(), `${t1}.ics`, { store: b, now: NOW, env: ENV });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("SUMMARY:Visita · TRANSPORTES PRISMA");
    const t2 = await regenerarFeed(b, frank.id, { env: ENV, now: new Date("2026-12-16T15:00:00.123Z") });
    expect(t2).not.toBe(t1);
    expect((await handleCalendarFeed(req(), t1, { store: a, now: NOW, env: ENV })).status).toBe(404);
    expect((await handleCalendarFeed(req(), t2, { store: a, now: NOW, env: ENV })).status).toBe(200);
    await revokeAccess(a, frank.id, { now: NOW });
    expect(await b.getCalendarFeed(frank.id)).toBeNull();
    expect((await handleCalendarFeed(req(), t2, { store: b, now: NOW, env: ENV })).status).toBe(404);
  });

  it("invitaciones de una llamada con hora: una sola aunque dos conciliaciones corran a la vez; la cancelación al reemplazarla", async () => {
    const mails: CalendarInviteMail[] = [];
    await setPrefs(a, frank.id, { calendarioAlcance: "todo_con_hora" }, NOW);
    // agendada sin correo configurado: nada sale; luego dos conciliaciones a la vez (dos funciones) mandan UNA invitación
    const r = await scheduleNextAction(a, { companyId: Z, tipo: "llamar", user: frank, dueAt: atLimaHour("2026-12-17", "11:00")!, conHora: true, origen: "agenda", now: NOW });
    expect(r.ok).toBe(true);
    configureCalendarMailer(async (m) => {
      mails.push(m);
      await new Promise((res) => setTimeout(res, 20));
      return { sent: true };
    });
    await Promise.all([syncTaskInvites(a, frank.id, { now: NOW }), syncTaskInvites(b, frank.id, { now: NOW })]);
    expect(mails).toHaveLength(1);
    await syncTaskInvites(b, frank.id, { now: NOW });
    expect(mails).toHaveLength(1);
    await scheduleNextAction(b, { companyId: Z, tipo: "whatsapp", user: frank, dueAt: atLimaHour("2026-12-17", "12:00")!, conHora: true, origen: "agenda", now: NOW });
    expect(mails.map((m) => m.method)).toEqual(["REQUEST", "REQUEST", "CANCEL"]);
    const rows = await a.listReminderSends({ userId: frank.id, tipos: [INVITE_TIPO, INVITE_CANCEL_TIPO] });
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((x) => x.dedupeKey)).size).toBe(3);
    expect(rows.every((x) => x.estado === "enviado")).toBe(true);
    configureCalendarMailer(null);
  });
});
