/**
 * Corrida S, parte "correos" — contra Postgres: "Tu día" se registra una sola vez por usuario y día de Lima (dos
 * instancias del cron a la vez), y la medición del Tablero lee envíos, usos de enlaces, tareas, citas y actividades.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { atLimaHour } from "../lib/portal/agenda/fechas";
import { configureAvisosMailer, type AvisoEmail } from "../lib/portal/avisos/email";
import { runTuDia } from "../lib/portal/avisos/correos";
import { loadMedicionAvisos } from "../lib/portal/avisos/correos/medicion";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { PortalUser } from "../lib/portal/store/types";
import { testDbUrl, truncateAll } from "./harness";

const env = { PORTAL_SESSION_SECRET: "test-secret-0123456789abcdef", PORTAL_BASE_URL: "https://portal.example.pe" };
const MANANA = new Date("2026-12-16T13:00:00Z");
let pg: PgPortalStore;
let pg2: PgPortalStore;
let frank: PortalUser;
const mails: AvisoEmail[] = [];

beforeAll(async () => {
  await truncateAll(testDbUrl());
  pg = PgPortalStore.connect(testDbUrl());
  pg2 = PgPortalStore.connect(testDbUrl());
  frank = await pg.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor", email: "frank@ejemplo.pe" });
  const { ids } = await pg.upsertCompanies([{ ruc: "20500000001", razonSocial: "CORREO UNO SAC" }]);
  await pg.setOwner(ids["20500000001"], frank.id);
  await pg.createNextAction({ companyId: ids["20500000001"], userId: frank.id, tipo: "llamar", dueAt: atLimaHour("2026-12-16", "10:00")!, conHora: true, origen: "agenda", at: new Date("2026-12-10T15:00:00Z") });
  configureAvisosMailer(async (m) => {
    mails.push(m);
    return { sent: true, id: `re_${mails.length}` };
  });
});
afterAll(async () => {
  configureAvisosMailer(null);
  await pg?.close();
  await pg2?.close();
});

describe("correos de la Agenda en Postgres", () => {
  it("Tu día: dos corridas a la vez envían una sola vez", async () => {
    const deps = (store: PgPortalStore) => ({ store, now: MANANA, dryRun: false, env, log: () => undefined });
    await Promise.all([runTuDia(deps(pg)), runTuDia(deps(pg2))]);
    expect(mails).toHaveLength(1);
    const sends = await pg.listReminderSends({ userId: frank.id, estado: "enviado" });
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({ tipo: "tu_dia", dia: "2026-12-16", canal: "correo" });
  });

  it("medición: con envíos lee la ventana (equipo y un vendedor)", async () => {
    await pg.useReminderLink({ jti: "pg-j1", userId: frank.id, taskKey: "na:1", accion: "hecho", resultado: "Hecho", at: MANANA });
    const now = new Date("2026-12-17T15:00:00Z");
    const equipo = await loadMedicionAvisos(pg, { scope: { kind: "equipo" }, now });
    expect(equipo).toMatchObject({ enviados: 1, porTipo: { tu_dia: 1 }, activadoDesde: "2026-12-16" });
    expect(equipo.resueltosDesdeCorreo).toBe(1);
    const uno = await loadMedicionAvisos(pg, { scope: { kind: "usuario", userId: frank.id + 999 }, now });
    expect(uno).toMatchObject({ enviados: 0, activadoDesde: null });
  });
});
