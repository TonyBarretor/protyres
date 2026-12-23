/**
 * Corrida T (parte C) — bot_no_entendidos contra Postgres (paridad con el store JSON): alta con todos los campos, lista por
 * fecha (más reciente primero, desde, límite), confirmación una sola vez (aunque dos instancias lo intenten a la vez),
 * marcar como enseñados y la agrupación de la pantalla de /portal/datos.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agruparNoEntendidos, ensenar } from "../lib/portal/bot/interprete/aprender";
import { JsonPortalStore } from "../lib/portal/store/json-portal-store";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { PortalStore } from "../lib/portal/store/types";
import { testDbUrl, truncateAll } from "./harness";
import { bothTraces, diffTraces } from "./parity";

const NOW = new Date("2026-12-20T15:00:00Z");
const at = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
let a: PgPortalStore;
let b: PgPortalStore;

beforeAll(async () => {
  await truncateAll(testDbUrl());
  a = PgPortalStore.connect(testDbUrl());
  b = PgPortalStore.connect(testDbUrl());
});

afterAll(async () => {
  await a.close();
  await b.close();
});

async function scenario(s: PortalStore, trace: (label: string, value: unknown) => void): Promise<void> {
  const u = await s.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
  const r1 = await s.addNoEntendido({ userId: u.id, phone: "51900000001", texto: "¿Qué hay pa hoy?", resolucion: "sugerencias", motivo: "sin_modelo", intento: 1, at: at(5) });
  const r2 = await s.addNoEntendido({ userId: u.id, phone: "51900000001", texto: "que hay pa hoy", resolucion: "comando", comando: "agenda", paso: "agendar_fecha", intento: 2, at: at(2) });
  const r3 = await s.addNoEntendido({ userId: null, phone: "51900000002", texto: "estado de septa bus", voz: true, transcripcion: true, resolucion: "nada", at: at(1) });
  trace("alta", [r1, r2, r3].map(({ id: _id, ...rest }) => rest));
  trace("confirmar", (await s.setNoEntendidoConfirmado(r2.id, true))?.confirmado);
  trace("confirmar otra vez", await s.setNoEntendidoConfirmado(r2.id, false));
  trace("lista", (await s.listNoEntendidos()).map((r) => r.texto));
  trace("desde", (await s.listNoEntendidos({ desde: at(3) })).map((r) => r.texto));
  trace("limite", (await s.listNoEntendidos({ limit: 1 })).map((r) => r.texto));
  const g = agruparNoEntendidos(await s.listNoEntendidos());
  trace("grupos", g.map(({ ids: _ids, ...rest }) => rest));
  trace("enseñar", await ensenar(s, { ids: g[0].ids, termino: g[0].texto, significado: "agenda", by: u.id, at: NOW }));
  trace("enseñados", (await s.listNoEntendidos()).map((r) => [r.texto, r.ensenadoComo, r.ensenadoAt?.toISOString() ?? null]));
  trace("marcar vacío", await s.markNoEntendidosEnsenados([], { by: null, como: "x", at: NOW }));
}

describe("bot_no_entendidos", () => {
  it("paridad JSON / Postgres", async () => {
    const t = await bothTraces<PortalStore>(JsonPortalStore.memory(), a, scenario);
    expect(diffTraces(t.json, t.pg)).toEqual([]);
    expect(t.pg["confirmar otra vez"]).toBeNull();
    expect(t.pg["marcar vacío"]).toBe(0);
  });

  it("confirmar a la vez desde dos instancias: gana una", async () => {
    const r = await a.addNoEntendido({ userId: null, phone: "51900000001", texto: "algo", resolucion: "comando", comando: "agenda" });
    const [x, y] = await Promise.all([a.setNoEntendidoConfirmado(r.id, true), b.setNoEntendidoConfirmado(r.id, false)]);
    expect([x, y].filter(Boolean)).toHaveLength(1);
  });
});
