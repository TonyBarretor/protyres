/**
 * Corrida T (parte D) — la marca idempotente del aviso de un proceso en pausa por vencer (pause_notices) contra Postgres,
 * con la misma conducta que el store JSON: reservar una vez (también desde dos instancias a la vez), "reintentar" se puede
 * volver a reservar, "enviado" no, una reserva colgada (más de 10 min) sí; y la revisión completa avisa una sola vez.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JsonPortalStore } from "../lib/portal/store";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { PortalStore } from "../lib/portal/store/types";
import { revisarPausas } from "../lib/portal/bot/pausa-vence";
import { addPaused } from "../lib/portal/bot/state";
import { testDbUrl, truncateAll } from "./harness";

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

const T0 = new Date("2026-12-17T16:00:00Z"); // 11:00 de Lima

async function conducta(s: PortalStore, phone: string) {
  const base = { phone, userId: null, ref: "1", pausedAt: "2026-12-16T15:00:00.000Z", venceAt: new Date("2026-12-18T15:00:00Z") };
  const a = await s.claimPauseNotice({ ...base, at: T0 });
  const b = await s.claimPauseNotice({ ...base, at: new Date(T0.getTime() + 60_000) });
  await s.updatePauseNotice(a!.id, { estado: "reintentar", detalle: "plantilla: sin_plantilla", at: T0 });
  const c = await s.claimPauseNotice({ ...base, at: new Date(T0.getTime() + 120_000) });
  const colgada = await s.claimPauseNotice({ ...base, at: new Date(T0.getTime() + 13 * 60_000) });
  await s.updatePauseNotice(c!.id, { estado: "enviado", canal: "correo", at: T0 });
  const d = await s.claimPauseNotice({ ...base, at: new Date(T0.getTime() + 30 * 60_000) });
  const otra = await s.claimPauseNotice({ ...base, pausedAt: "2026-12-17T16:05:00.000Z", at: T0 });
  const got = await s.getPauseNotice(phone, "1", base.pausedAt);
  return {
    a: a && { estado: a.estado, intentos: a.intentos },
    b,
    c: c && { estado: c.estado, intentos: c.intentos, id: c.id === a!.id },
    colgada: colgada && { intentos: colgada.intentos },
    d,
    otra: otra && { estado: otra.estado },
    got: got && { estado: got.estado, canal: got.canal, detalle: got.detalle, intentos: got.intentos, venceAt: got.venceAt.toISOString() },
    nada: await s.getPauseNotice(phone, "9", base.pausedAt),
  };
}

describe("pause_notices en Postgres", () => {
  it("misma conducta que el store JSON", async () => {
    const want = await conducta(JsonPortalStore.memory(), "51900000001");
    expect(await conducta(pg, "51900000001")).toEqual(want);
    expect(want).toMatchObject({ a: { estado: "reservado", intentos: 1 }, b: null, c: { estado: "reservado", intentos: 2, id: true }, colgada: { intentos: 3 }, d: null, otra: { estado: "reservado" } });
  });

  it("dos instancias a la vez: una sola reserva", async () => {
    const base = { phone: "51900000002", userId: null, ref: "1", pausedAt: "2026-12-16T15:00:00.000Z", venceAt: new Date("2026-12-18T15:00:00Z"), at: T0 };
    const r = await Promise.all([pg.claimPauseNotice(base), pg2.claimPauseNotice(base), pg.claimPauseNotice(base), pg2.claimPauseNotice(base)]);
    expect(r.filter(Boolean)).toHaveLength(1);
  });

  it("la revisión completa contra Postgres: un solo WhatsApp aunque corran dos instancias", async () => {
    const u = await pg.upsertUser({ nombre: "Pausa Prueba", whatsapp: "51900000003", rol: "vendedor" });
    const at = new Date("2026-12-16T15:00:00Z");
    await addPaused(pg, "51900000003", { step: { kind: "intent_choice", text: "hola", occurredAt: at.toISOString(), createdAt: at.toISOString() }, companyId: null, label: "pedido de ZBUSS", missing: "falta fecha de entrega", pausedAt: at.toISOString() });
    const sent: string[] = [];
    const deps = { now: T0, env: {}, userIds: [u.id], whatsapp: { enviar: async (to: string) => void sent.push(to) }, ultimoEntrante: async () => new Date(T0.getTime() - 3600_000) };
    await Promise.all([revisarPausas(pg, deps), revisarPausas(pg2, deps)]);
    expect(sent).toEqual(["51900000003"]);
    expect((await pg.getPauseNotice("51900000003", "1", at.toISOString()))?.canal).toBe("whatsapp");
  });
});
