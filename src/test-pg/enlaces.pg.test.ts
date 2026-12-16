/**
 * Corrida S, parte 2 — el enlace de un toque del correo (/r/<token>, avisos/resolver.ts) contra Postgres: abrir no escribe,
 * confirmar registra con canal "correo" y guarda el uso (reminder_link_uses), y dos toques a la vez desde dos instancias
 * registran una sola vez.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { PortalUser } from "../lib/portal/store/types";
import { scheduleNextAction } from "../lib/portal/agenda/schedule";
import { firmarEnlace } from "../lib/portal/avisos/enlaces";
import { abrirEnlace, confirmarEnlace } from "../lib/portal/avisos/resolver";
import { testDbUrl, truncateAll } from "./harness";

const env = { PORTAL_SESSION_SECRET: "test-secret-0123456789abcdef" };
const calendar = () => async () => [];
let pg: PgPortalStore;
let pg2: PgPortalStore;
let frank: PortalUser;
let ids: Record<string, number>;

beforeAll(async () => {
  await truncateAll(testDbUrl());
  pg = PgPortalStore.connect(testDbUrl());
  pg2 = PgPortalStore.connect(testDbUrl());
  frank = await pg.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
  ids = (
    await pg.upsertCompanies([
      { ruc: "20400000001", razonSocial: "ENLACE UNO SAC" },
      { ruc: "20400000002", razonSocial: "ENLACE DOS SAC" },
    ])
  ).ids;
  await pg.setOwner(ids["20400000001"], frank.id);
  await pg.setOwner(ids["20400000002"], frank.id);
});
afterAll(async () => {
  await pg?.close();
  await pg2?.close();
});

const u = () => ({ id: frank.id, nombre: frank.nombre, rol: frank.rol });
const tok = (k: string, a: "hecho" | "sin_respuesta") => firmarEnlace({ u: frank.id, k, a, vence: new Date(Date.now() + 3600_000) }, env);

describe("enlace de un toque en Postgres", () => {
  it("abrir no escribe; confirmar registra con canal correo y guarda el uso", async () => {
    const r = await scheduleNextAction(pg, { companyId: ids["20400000001"], tipo: "llamar", user: u(), dueAt: new Date(), origen: "ficha" });
    if (!r.ok) throw new Error(r.text);
    const t = tok(`na:${r.action.id}`, "hecho");
    expect((await abrirEnlace(pg, t, { env })).kind).toBe("confirmar");
    expect(await pg.listReminderLinkUses({ userId: frank.id })).toHaveLength(0);
    expect((await pg.getNextAction(r.action.id))?.estado).toBe("pendiente");
    const v = await confirmarEnlace(pg, t, {}, { env, calendar });
    expect(v.kind).toBe("listo");
    expect(await pg.getNextAction(r.action.id)).toMatchObject({ estado: "hecha", resultado: "contesto" });
    const acts = await pg.listActivities({ companyIds: [ids["20400000001"]] });
    expect(acts.find((a) => (a.data as { nextActionId?: number }).nextActionId === r.action.id)?.canal).toBe("correo");
    const [use] = await pg.listReminderLinkUses({ userId: frank.id });
    expect(use).toMatchObject({ taskKey: `na:${r.action.id}`, accion: "hecho" });
    expect((await confirmarEnlace(pg2, t, {}, { env, calendar })).kind).toBe("registrado");
  });

  it("dos toques a la vez desde dos instancias: una sola actividad", async () => {
    const r = await scheduleNextAction(pg, { companyId: ids["20400000002"], tipo: "llamar", user: u(), dueAt: new Date(), origen: "ficha" });
    if (!r.ok) throw new Error(r.text);
    const t = tok(`na:${r.action.id}`, "sin_respuesta");
    const vs = await Promise.all([confirmarEnlace(pg, t, {}, { env, calendar }), confirmarEnlace(pg2, t, {}, { env, calendar })]);
    expect(vs.filter((v) => v.kind === "listo")).toHaveLength(1);
    expect(vs.every((v) => ["listo", "registrado", "resuelta"].includes(v.kind))).toBe(true);
    const acts = (await pg.listActivities({ companyIds: [ids["20400000002"]] })).filter((a) => (a.data as { nextActionId?: number }).nextActionId === r.action.id);
    expect(acts).toHaveLength(1);
  });
});
