/**
 * Corrida M — la próxima acción contra Postgres: a lo más un paso pendiente por empresa aunque dos instancias agenden a
 * la vez (índice único parcial + candado por empresa), y la empresa sin dueño que se asigna al agendar con dos
 * vendedores a la vez (solo uno la toma).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { PortalUser } from "../lib/portal/store/types";
import { scheduleNextAction } from "../lib/portal/agenda/schedule";
import { completeNextAction } from "../lib/portal/agenda/complete";
import { defaultProximaAccionConfig } from "../lib/portal/agenda/config";
import { testDbUrl, truncateAll } from "./harness";

let pg: PgPortalStore;
let pg2: PgPortalStore;
let frank: PortalUser;
let ana: PortalUser;
let ids: Record<string, number>;
const cfg = defaultProximaAccionConfig();
const NOW = new Date("2026-11-11T15:00:00Z");
const u = (x: PortalUser) => ({ id: x.id, nombre: x.nombre, rol: x.rol });

beforeAll(async () => {
  await truncateAll(testDbUrl());
  pg = PgPortalStore.connect(testDbUrl());
  pg2 = PgPortalStore.connect(testDbUrl());
  frank = await pg.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
  ana = await pg.upsertUser({ nombre: "Ana Prueba", whatsapp: "51900000003", rol: "vendedor" });
  ids = (
    await pg.upsertCompanies([
      { ruc: "20300000001", razonSocial: "AGENDA UNO SAC" },
      { ruc: "20300000002", razonSocial: "AGENDA DOS SAC" },
      { ruc: "20300000003", razonSocial: "AGENDA TRES SAC" },
    ])
  ).ids;
  await pg.setOwner(ids["20300000001"], frank.id);
});
afterAll(async () => {
  await pg?.close();
  await pg2?.close();
});

describe("próxima acción en Postgres", () => {
  it("12 pasos a la vez sobre la misma empresa desde dos instancias: queda uno pendiente y los demás reemplazados", async () => {
    const A = ids["20300000001"];
    const rs = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        (i % 2 ? pg2 : pg).createNextAction({ companyId: A, userId: frank.id, tipo: i % 3 ? "llamar" : "whatsapp", dueAt: new Date(NOW.getTime() + i * 60_000), origen: "agenda", at: NOW }, { replacePending: true }),
      ),
    );
    expect(rs.every((r) => r.action)).toBe(true);
    const pend = await pg.listNextActions({ companyId: A, estado: "pendiente", esPaso: true });
    expect(pend.length).toBe(1);
    const repl = await pg.listNextActions({ companyId: A, estado: "reemplazada" });
    expect(repl.length).toBe(11);
    expect(repl.every((r) => r.reemplazadaPor !== null)).toBe(true);
    // sin replacePending no crea: devuelve el que existe
    const again = await pg2.createNextAction({ companyId: A, userId: frank.id, tipo: "correo", dueAt: NOW, origen: "agenda" });
    expect(again.action).toBeNull();
    expect(again.existing?.id).toBe(pend[0].id);
    // el índice único parcial también protege fuera de createNextAction
    await expect(pg.updateNextAction(repl[0].id, { estado: "pendiente" })).rejects.toThrow();
  });

  it("empresa sin dueño, dos vendedores agendan a la vez (dos instancias): solo uno la toma y queda un solo paso", async () => {
    const B = ids["20300000002"];
    const [r1, r2] = await Promise.all([
      scheduleNextAction(pg, { companyId: B, tipo: "llamar", user: u(frank), dueAt: NOW, origen: "match", now: NOW, cfg }),
      scheduleNextAction(pg2, { companyId: B, tipo: "visita", user: u(ana), dueAt: NOW, conHora: true, origen: "match", now: NOW, cfg }),
    ]);
    const ok = [r1, r2].filter((r) => r.ok);
    expect(ok.length).toBe(1);
    const lost = [r1, r2].find((r) => !r.ok)!;
    expect(!lost.ok && lost.reason).toBe("otro_dueno");
    const company = await pg.getCompany(B);
    expect(company?.ownerUserId).toBe(ok[0].ok ? ok[0].action.userId : -1);
    expect((await pg.listNextActions({ companyId: B, estado: "pendiente" })).length).toBe(1);
    // una sola asignación anotada
    expect((await pg.listActivities({ companyId: B })).filter((a) => (a.data as { evento?: string } | null)?.evento === "asignacion").length).toBe(1);
  });

  it("completar dos veces a la vez: un solo registro y una sola actividad", async () => {
    const C = ids["20300000003"];
    const s = await scheduleNextAction(pg, { companyId: C, tipo: "llamar", user: u(frank), dueAt: NOW, origen: "agenda", now: NOW, cfg });
    if (!s.ok) throw new Error(s.text);
    const rs = await Promise.all([pg, pg2].map((st) => completeNextAction(st, { actionId: s.action.id, user: u(frank), resultado: "no_contesto", now: NOW, cfg })));
    expect(rs.filter((r) => r.ok).length).toBe(1);
    expect((await pg.listActivities({ companyId: C })).filter((a) => a.tipo === "llamada").length).toBe(1);
  });
});
