/**
 * Corrida U (avisos) — contra Postgres: columnas de diagnóstico de reminder_sends (código del servicio de push, motivo,
 * mostrado / abierto), la confirmación idempotente (dos a la vez anotan una vez y no se pisan) y paridad con el JSON.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import { JsonPortalStore } from "../lib/portal/store/json-portal-store";
import type { PortalStore, PortalUser } from "../lib/portal/store/types";
import { testDbUrl, truncateAll } from "./harness";

const T0 = new Date("2026-12-17T20:25:00Z");
const T1 = new Date("2026-12-17T20:26:00Z");
const T2 = new Date("2026-12-17T20:30:00Z");
let pg: PgPortalStore;
let pg2: PgPortalStore;

beforeAll(async () => {
  await truncateAll(testDbUrl());
  pg = PgPortalStore.connect(testDbUrl());
  pg2 = PgPortalStore.connect(testDbUrl());
});
afterAll(async () => {
  await pg?.close();
  await pg2?.close();
});

async function caso(store: PortalStore, user: PortalUser, key: string) {
  const r = await store.claimReminderSend({ userId: user.id, tipo: "tarea_con_hora", canal: "push", dedupeKey: key, dia: "2026-12-17", taskKeys: ["na:1"], actionId: 1, asunto: "Llamar", estado: "enviado", at: T0 });
  const om = await store.claimReminderSend({ userId: user.id, tipo: "tarea_con_hora", canal: "push", dedupeKey: `${key}:omitido`, dia: "2026-12-17", estado: "omitido", motivo: "fuera_de_horario", programadoPara: T0, at: T0 });
  await store.updateReminderSend(r!.id, { providerStatus: "201 · 410" });
  const m1 = await store.markReminderSendEvento(r!.id, "mostrado", T1);
  const m2 = await store.markReminderSendEvento(r!.id, "mostrado", T2);
  const ab = await store.markReminderSendEvento(r!.id, "abierto", T2);
  await store.updateReminderSend(r!.id, { motivo: "no_visible" });
  const got = await store.getReminderSend(r!.id);
  return {
    omitido: { estado: om!.estado, motivo: om!.motivo },
    m1: m1!.mostradoAt!.toISOString(),
    m2: m2!.mostradoAt!.toISOString(),
    abierto: ab!.abiertoAt!.toISOString(),
    got: { providerStatus: got!.providerStatus, motivo: got!.motivo, mostrado: got!.mostradoAt!.toISOString(), abierto: got!.abiertoAt!.toISOString() },
    nada: await store.getReminderSend(999999),
  };
}

describe("diagnóstico de avisos en Postgres", () => {
  it("las columnas nuevas y la confirmación idempotente, igual que el store JSON", async () => {
    const u = await pg.upsertUser({ nombre: "Tony", whatsapp: "51900000009", rol: "admin" });
    const json = JsonPortalStore.memory();
    const uj = await json.upsertUser({ nombre: "Tony", whatsapp: "51900000009", rol: "admin" });
    const a = await caso(pg, u, "hora:pg:1:push");
    const b = await caso(json, uj, "hora:pg:1:push");
    expect(a).toEqual(b);
    expect(a.m2).toBe(T1.toISOString());
  });

  it("dos confirmaciones a la vez: una sola fecha", async () => {
    const u = await pg.upsertUser({ nombre: "Frank", whatsapp: "51900000001", rol: "vendedor" });
    const r = await pg.claimReminderSend({ userId: u.id, tipo: "como_te_fue", canal: "push", dedupeKey: "ctf:pg:2:push", dia: "2026-12-17", estado: "enviado", at: T0 });
    await Promise.all([pg.markReminderSendEvento(r!.id, "mostrado", T1), pg2.markReminderSendEvento(r!.id, "mostrado", T2)]);
    const got = await pg.getReminderSend(r!.id);
    expect([T1.toISOString(), T2.toISOString()]).toContain(got!.mostradoAt!.toISOString());
    expect(got!.abiertoAt).toBeNull();
  });
});
