/**
 * Corrida U, sección 6 — aviso semanal "Tienes N empresas asignadas sin contactar" al vendedor (una vez por semana, se
 * apaga en Avisos) y la sección de empresas sin contactar en el correo semanal del supervisor. Reloj inyectado, correo
 * falso.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store/json-portal-store";
import type { PortalUser } from "../store/types";
import { configureAvisosMailer, type AvisoEmail } from "../avisos/email";
import { setPrefs } from "../avisos/prefs";
import { runSemanal } from "../avisos/correos/semanal";
import { DAILY_JOBS } from "../notify/jobs";
import { addDays } from "../ui/time";
import { lunesDe, runSinContactarSemanal } from "./aviso-semanal";

const LUNES = new Date("2026-12-21T13:00:00Z"); // lunes 21/12, 8:00 de Lima
const ENV = { PORTAL_BASE_URL: "https://portal.example.pe" };
let store: JsonPortalStore;
let frank: PortalUser;
let mails: AvisoEmail[];
const log = () => undefined;

beforeEach(async () => {
  store = JsonPortalStore.memory();
  mails = [];
  configureAvisosMailer(async (m) => {
    mails.push(m);
    return { sent: true, id: `re_${mails.length}` };
  });
  await store.upsertUser({ nombre: "Juan Supervisor", whatsapp: "51900000009", rol: "supervisor", email: "juan@ejemplo.pe" });
  frank = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor", email: "frank@ejemplo.pe" });
  const { ids } = await store.upsertCompanies([
    { ruc: "20100000001", razonSocial: "QUIETA UNO SAC" },
    { ruc: "20100000002", razonSocial: "QUIETA DOS SAC" },
  ]);
  for (const id of Object.values(ids)) {
    await store.setOwner(id, frank.id);
    await store.addActivity({ companyId: id, tipo: "nota", texto: "Juan asignó la empresa a Frank Prueba.", data: { evento: "asignacion" }, occurredAt: addDays(LUNES, -9) });
  }
});

afterEach(() => configureAvisosMailer(null));

describe("aviso semanal al vendedor", () => {
  it("el lunes de la semana (Lima)", () => {
    expect(lunesDe(LUNES)).toBe("2026-12-21");
    expect(lunesDe(new Date("2026-12-26T20:00:00Z"))).toBe("2026-12-21");
    expect(lunesDe(new Date("2026-12-21T04:00:00Z"))).toBe("2026-12-14"); // domingo 20 a las 23:00 de Lima
  });

  it("'Tienes 2 empresas asignadas sin contactar', una sola vez por semana", async () => {
    const r = await runSinContactarSemanal({ store, now: LUNES, dryRun: false, env: ENV, log });
    expect(r.enviados).toBe(1);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "frank@ejemplo.pe", subject: "Tienes 2 empresas asignadas sin contactar" });
    expect(mails[0].text).toContain("QUIETA UNO SAC · Asignada hace 9 días, sin ningún contacto");
    expect(mails[0].html).toContain("https://portal.example.pe/portal/agenda#sin-contactar");
    // el martes y el sábado de la misma semana, no otra vez
    await runSinContactarSemanal({ store, now: addDays(LUNES, 1), dryRun: false, env: ENV, log });
    await runSinContactarSemanal({ store, now: addDays(LUNES, 5), dryRun: false, env: ENV, log });
    expect(mails).toHaveLength(1);
    // la semana siguiente, sí
    await runSinContactarSemanal({ store, now: addDays(LUNES, 7), dryRun: false, env: ENV, log });
    expect(mails).toHaveLength(2);
    expect(DAILY_JOBS.map((j) => j.name)).toContain("sin_contactar");
  });

  it("se apaga en Avisos (tipo propio)", async () => {
    await setPrefs(store, frank.id, { sinContactar: false });
    const r = await runSinContactarSemanal({ store, now: LUNES, dryRun: false, env: ENV, log });
    expect(r.resultados).toMatchObject([{ userId: frank.id, status: "tipo_apagado" }]);
    expect(mails).toHaveLength(0);
  });

  it("al supervisor le llega en su correo semanal, con el enlace a Reparto de cartera", async () => {
    await runSemanal({ store, now: LUNES, dryRun: false, env: ENV, log });
    const m = mails.find((x) => x.to === "juan@ejemplo.pe");
    expect(m).toBeTruthy();
    expect(m!.text).toContain("Sin contactar: 2 empresas asignadas");
    expect(m!.html).toContain("https://portal.example.pe/portal/reparto");
  });
});
