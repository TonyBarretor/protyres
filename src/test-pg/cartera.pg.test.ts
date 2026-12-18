/**
 * Corrida U — reparto de cartera contra Postgres (paridad con el store JSON): cartera_repartos (alta, lista, deshacer
 * una sola vez aunque dos instancias lo intenten a la vez), el reparto asigna solo las sin dueño, se deshace dentro del
 * plazo, y "sin contacto" lee lo mismo que en JSON.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { PortalUser } from "../lib/portal/store/types";
import { defaultCarteraConfig } from "../lib/portal/cartera/config";
import { aplicarReparto, deshacerReparto } from "../lib/portal/cartera/servicio";
import { cargarSinContacto } from "../lib/portal/cartera/sin-contacto";
import { addDays } from "../lib/portal/ui/time";
import { testDbUrl, truncateAll } from "./harness";

const NOW = new Date("2026-12-17T15:00:00Z");
const cfg = defaultCarteraConfig();
let a: PgPortalStore;
let b: PgPortalStore;
let juan: PortalUser;
let frank: PortalUser;
let ids: Record<string, number>;

beforeAll(async () => {
  await truncateAll(testDbUrl());
  a = PgPortalStore.connect(testDbUrl());
  b = PgPortalStore.connect(testDbUrl());
  juan = await a.upsertUser({ nombre: "Juan Supervisor", whatsapp: "51900000009", rol: "supervisor" });
  frank = await a.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
  ids = (
    await a.upsertCompanies([
      { ruc: "20100000001", razonSocial: "UNO SAC" },
      { ruc: "20100000002", razonSocial: "DOS SAC" },
      { ruc: "20100000003", razonSocial: "AJENA SAC" },
    ])
  ).ids;
  await a.setOwner(ids["20100000003"], juan.id);
});

afterAll(async () => {
  await a.close();
  await b.close();
});

describe("cartera_repartos", () => {
  it("alta y lista con sus campos; criterios jsonb", async () => {
    const r = await a.addReparto({ vendedorUserId: frank.id, createdBy: juan.id, companyIds: [1, 2], origen: "bloque", criterios: { cantidad: 2, departamentos: ["LIMA"] }, at: NOW });
    expect(await b.getReparto(r.id)).toEqual({ id: r.id, vendedorUserId: frank.id, createdBy: juan.id, companyIds: [1, 2], origen: "bloque", criterios: { cantidad: 2, departamentos: ["LIMA"] }, createdAt: NOW, deshechoAt: null, deshechoBy: null });
    expect((await b.listRepartos({ vendedorUserId: frank.id, limit: 5 })).map((x) => x.id)).toContain(r.id);
    const [x, y] = await Promise.all([a.markRepartoDeshecho(r.id, juan.id, NOW), b.markRepartoDeshecho(r.id, juan.id, NOW)]);
    expect([x, y].filter(Boolean)).toHaveLength(1);
  });

  it("aplicar y deshacer: solo las sin dueño; vuelve a quedar como estaba", async () => {
    const r = await aplicarReparto(a, { by: juan, vendedorId: frank.id, companyIds: Object.values(ids), origen: "propuesta" }, { now: NOW, cfg, env: {} });
    if (!r.ok || !r.reparto) throw new Error("no se asignó");
    expect(r.asignadas.map((c) => c.razonSocial).sort()).toEqual(["DOS SAC", "UNO SAC"]);
    expect((await b.getCompany(ids["20100000003"]))!.ownerUserId).toBe(juan.id);
    const sin = await cargarSinContacto(b, { now: addDays(NOW, 8), cfg: cfg.sinContacto, ownerUserId: frank.id });
    expect(sin.map((s) => s.razonSocial).sort()).toEqual(["DOS SAC", "UNO SAC"]);
    const d = await deshacerReparto(b, { repartoId: r.reparto.id, by: juan }, { now: addDays(NOW, 0.5), cfg, env: {} });
    expect(d).toMatchObject({ ok: true, liberadas: 2 });
    expect((await a.getCompany(ids["20100000001"]))!.ownerUserId).toBeNull();
  });
});
