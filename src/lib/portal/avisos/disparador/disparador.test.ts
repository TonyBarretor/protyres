/**
 * Corrida S, parte 4 — disparador de avisos con reloj inyectado: ventanas (bordes incluidos), idempotencia (dos corridas
 * → un aviso), lo vencido no se manda tarde, "¿Cómo te fue?" una vez, atrasadas los días 1, 3 y semanal (no si salió «Tu día»), encuesta nueva,
 * aislamiento entre usuarios, el freno de "al usar" y la ruta /api/cron/avisos (secreto y límite de intentos).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { atLimaHour } from "../../agenda/fechas";
import { scheduleNextAction } from "../../agenda/schedule";
import { loadPortalConfig } from "../../config";
import { JsonPortalStore, __setPortalStoreForTests } from "../../store";
import type { PortalUser } from "../../store/types";
import { configureAvisosMailer, type AvisoEmail } from "../email";
import { registerPushChannel, type PushPayload } from "../notify";
import { setPrefs } from "../prefs";
import { runTuDia } from "../correos/tu-dia";
import { __resetAlUsar, avisosAlUsar, correrDisparador, dispararAlUsar, estadoDisparador } from "./core";
import { GET as cronGET, POST as cronPOST } from "../../../../app/api/cron/avisos/route";

const lima = (day: string, hm: string) => atLimaHour(day, hm)!;
const DAY = "2026-12-16"; // miércoles
const at = (hm: string) => lima(DAY, hm);

let store: JsonPortalStore;
let frank: PortalUser;
let ana: PortalUser;
let P: number;
let C: number;
let pushes: { userId: number; p: PushPayload }[];
let mails: AvisoEmail[];

const u = (x: PortalUser) => ({ id: x.id, nombre: x.nombre, rol: x.rol });

beforeEach(async () => {
  store = JsonPortalStore.memory();
  frank = await store.upsertUser({ nombre: "Frank", whatsapp: "51900000001", rol: "vendedor", email: "frank@ejemplo.pe" });
  ana = await store.upsertUser({ nombre: "Ana", whatsapp: "51900000002", rol: "vendedor", email: "ana@ejemplo.pe" });
  const { ids } = await store.upsertCompanies([
    { ruc: "20100000001", razonSocial: "TRANSPORTES PRISMA SAC" },
    { ruc: "20100000004", razonSocial: "CIVA SAC" },
  ]);
  P = ids["20100000001"];
  C = ids["20100000004"];
  await store.setOwner(P, frank.id);
  await store.setOwner(C, ana.id);
  pushes = [];
  mails = [];
  registerPushChannel({
    available: () => true,
    send: async (_s, user, p) => (pushes.push({ userId: user.id, p }), { delivered: 1 }),
  });
  configureAvisosMailer(async (m) => (mails.push(m), { sent: true, id: `re_${mails.length}` }));
  for (const x of [frank, ana]) await store.upsertPushSubscription({ userId: x.id, endpoint: `https://fcm.googleapis.com/fcm/send/${x.id}`, p256dh: "k", auth: "a" });
});

afterEach(() => {
  registerPushChannel(null);
  configureAvisosMailer(null);
  __resetAlUsar();
});

async function llamar(user: PortalUser, companyId: number, hm: string, day = DAY) {
  const r = await scheduleNextAction(store, { companyId, tipo: "llamar", user: u(user), dueAt: lima(day, hm), conHora: true, origen: "agenda", now: at("08:00") });
  if (!r.ok) throw new Error(r.text);
  return r.action;
}

describe("tarea con hora (10 minutos antes; visitas 60)", () => {
  it("ventana [hora − 10 min, hora): el borde de abajo entra, la hora misma ya no; un minuto antes de la ventana, nada", async () => {
    await llamar(frank, P, "10:30");
    await correrDisparador(store, { now: at("10:19") });
    expect(pushes).toHaveLength(0);
    await correrDisparador(store, { now: at("10:20") });
    expect(pushes).toHaveLength(1);
    // corrida U: la hora absoluta dice "(hora de Lima)" (el comportamiento pedido cambió: hay quien usa el teléfono en otra zona)
    expect(pushes[0].p).toMatchObject({ title: "Llamar a TRANSPORTES PRISMA SAC", body: "Hoy a las 10:30 (hora de Lima), en 10 min.", url: expect.stringMatching(/^\/portal\/agenda\?tarea=na%3A\d+$/) });
    expect(pushes[0].p.actions?.map((a) => a.action)).toEqual(["hecho", "reprogramar"]);
  });

  it("idempotente: dos corridas en la ventana (o a la vez) avisan una sola vez", async () => {
    await llamar(frank, P, "10:30");
    await Promise.all([correrDisparador(store, { now: at("10:22") }), correrDisparador(store, { now: at("10:22") })]);
    await correrDisparador(store, { now: at("10:27") });
    expect(pushes.filter((x) => x.p.title.startsWith("Llamar"))).toHaveLength(1);
  });

  it("lo vencido no se manda tarde (el disparador no corrió en la ventana)", async () => {
    await llamar(frank, P, "10:30");
    await correrDisparador(store, { now: at("10:30") });
    await correrDisparador(store, { now: at("10:40") });
    expect(pushes.filter((x) => x.p.title.startsWith("Llamar"))).toHaveLength(0);
  });

  it("visita: 60 minutos antes, con su botón Reprogramar", async () => {
    const r = await scheduleNextAction(store, { companyId: P, tipo: "visita", user: u(frank), dueAt: at("12:00"), conHora: true, origen: "agenda", now: at("08:00") });
    expect(r.ok).toBe(true);
    await correrDisparador(store, { now: at("10:59") });
    expect(pushes).toHaveLength(0);
    await correrDisparador(store, { now: at("11:00") });
    expect(pushes.map((x) => x.p.title)).toEqual(["Visitar a TRANSPORTES PRISMA SAC"]);
    expect(pushes[0].p.actions).toEqual([{ action: "reprogramar", title: "Reprogramar" }]);
  });

  it("si la reprogramó, avisa a la nueva hora (otro aviso)", async () => {
    const a = await llamar(frank, P, "10:30");
    await correrDisparador(store, { now: at("10:25") });
    await store.updateNextAction(a!.id, { dueAt: at("11:00") });
    await correrDisparador(store, { now: at("10:55") });
    // corrida U: "(hora de Lima)" en la hora absoluta (cambio pedido)
    expect(pushes.map((x) => x.p.body)).toEqual(["Hoy a las 10:30 (hora de Lima), en 5 min.", "Hoy a las 11:00 (hora de Lima), en 5 min."]);
  });

  it("sin teléfono: correo corto con los botones de un toque y sin costos", async () => {
    await store.deletePushSubscription(`https://fcm.googleapis.com/fcm/send/${frank.id}`);
    await llamar(frank, P, "10:30");
    await correrDisparador(store, { now: at("10:20"), env: { PORTAL_SESSION_SECRET: "s".repeat(32), PORTAL_BASE_URL: "https://portal.ejemplo.pe" } });
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toBe("En 10 minutos: llamar a TRANSPORTES PRISMA SAC");
    expect(mails[0].html).toContain("https://portal.ejemplo.pe/r/");
    expect(mails[0].html).toContain("Abrir en la Agenda");
    expect(mails[0].html).not.toMatch(/S\/|US\$|costo|margen/i);
  });

  it("el tipo apagado en Avisos no se manda (ni por correo)", async () => {
    await setPrefs(store, frank.id, { push: { tareaConHora: false } });
    await llamar(frank, P, "10:30");
    await correrDisparador(store, { now: at("10:25") });
    expect(pushes).toHaveLength(0);
    expect(mails).toHaveLength(0);
  });

  it("fuera de horario (21:00 de Lima) no avisa", async () => {
    await llamar(frank, P, "21:05");
    const r = await correrDisparador(store, { now: at("21:00") });
    expect(r.fueraDeHorario).toBe(true);
    expect(pushes).toHaveLength(0);
  });

  it("en seco: dice qué haría sin enviar ni registrar", async () => {
    await llamar(frank, P, "10:30");
    const r = await correrDisparador(store, { now: at("10:25"), dryRun: true });
    expect(r.avisos).toHaveLength(1);
    expect(pushes).toHaveLength(0);
    expect(await store.listReminderSends({})).toHaveLength(0);
  });
});

describe("¿Cómo te fue?", () => {
  it("llamada sin registrar 15 min después de la hora: una vez; el mismo día", async () => {
    await llamar(frank, P, "10:00");
    await correrDisparador(store, { now: at("10:14") });
    expect(pushes.filter((x) => x.p.title.startsWith("¿"))).toHaveLength(0);
    await correrDisparador(store, { now: at("10:15") });
    await correrDisparador(store, { now: at("10:40") });
    const q = pushes.filter((x) => x.p.title.startsWith("¿"));
    expect(q.map((x) => x.p.title)).toEqual(["¿Llamaste a TRANSPORTES PRISMA SAC?"]);
  });

  it("visita: 60 min después, con Sí, fui / No fui", async () => {
    await scheduleNextAction(store, { companyId: P, tipo: "visita", user: u(frank), dueAt: at("09:00"), conHora: true, origen: "agenda", now: at("07:00") });
    await correrDisparador(store, { now: at("10:00") });
    const q = pushes.find((x) => x.p.title.startsWith("¿Fuiste"));
    expect(q?.p.actions?.map((a) => a.action)).toEqual(["fui", "no_fui"]);
  });

  it("si ya la registró, no pregunta", async () => {
    const a = await llamar(frank, P, "10:00");
    await store.updateNextAction(a!.id, { estado: "hecha", resultado: "contesto", doneAt: at("10:05") });
    await correrDisparador(store, { now: at("10:30") });
    expect(pushes).toHaveLength(0);
  });
});

describe("atrasadas y encuestas", () => {
  // corrida U (teléfono real, 19/12): antes avisaba todos los días sin tope ("1 día", "2 días"…). Regla nueva, configurable
  // (avisos.vencidasDias / vencidasCadaDias): el día 1, el día 3 y luego una vez por semana (7, 14, 21…), desde las 9:00.
  it("atrasadas: el día 1, el día 3 y luego una vez por semana, desde las 9:00", async () => {
    await scheduleNextAction(store, { companyId: P, tipo: "llamar", user: u(frank), dueAt: lima("2026-12-14", "09:00"), conHora: false, origen: "agenda", now: lima("2026-12-14", "08:00") });
    await correrDisparador(store, { now: lima("2026-12-15", "08:30") });
    expect(pushes).toHaveLength(0);
    await correrDisparador(store, { now: lima("2026-12-15", "09:00") });
    await correrDisparador(store, { now: lima("2026-12-15", "15:00") });
    expect(pushes.map((x) => x.p.title)).toEqual(["Tienes 1 tarea atrasada"]);
    expect(pushes[0].p.body).toBe("Llamar a TRANSPORTES PRISMA SAC (1 día).");
    const dias = ["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-21", "2026-12-22", "2026-12-28"]; // sin el domingo 20 ni el 27
    for (const d of dias) await correrDisparador(store, { now: lima(d, "09:30") });
    expect(pushes.map((x) => x.p.body)).toEqual(["Llamar a TRANSPORTES PRISMA SAC (1 día).", "Llamar a TRANSPORTES PRISMA SAC (3 días).", "Llamar a TRANSPORTES PRISMA SAC (7 días).", "Llamar a TRANSPORTES PRISMA SAC (14 días)."]);
  });

  it("atrasadas: varias tareas van en UNA notificación, aunque solo a una le toque ese día", async () => {
    const { ids } = await store.upsertCompanies([{ ruc: "20100000008", razonSocial: "ZBUSS SAC" }, { ruc: "20100000009", razonSocial: "ANCRO SRL" }]);
    for (const id of Object.values(ids)) await store.setOwner(id, frank.id);
    for (const [d, c] of [["2026-12-14", P], ["2026-12-15", ids["20100000008"]], ["2026-12-11", ids["20100000009"]]] as const)
      await scheduleNextAction(store, { companyId: c, tipo: "llamar", user: u(frank), dueAt: lima(d, "09:00"), conHora: false, origen: "agenda", now: lima(d, "08:00") });
    await correrDisparador(store, { now: lima("2026-12-17", "09:30") }); // atrasos 3, 2 y 6: le toca a la de 3
    expect(pushes).toHaveLength(1);
    expect(pushes[0].p.title).toBe("Tienes 3 tareas atrasadas");
    await correrDisparador(store, { now: lima("2026-12-17", "12:00") });
    expect(pushes).toHaveLength(1);
  });

  it("atrasadas: si ese día ya salió «Tu día» (que las incluye), no sale el aviso aparte", async () => {
    await scheduleNextAction(store, { companyId: P, tipo: "llamar", user: u(frank), dueAt: lima("2026-12-15", "09:00"), conHora: false, origen: "agenda", now: lima("2026-12-15", "08:00") });
    await runTuDia({ store, now: lima("2026-12-16", "08:37"), dryRun: false, env: { PORTAL_BASE_URL: "https://portal.example.pe", PORTAL_SESSION_SECRET: "test-secret-0123456789abcdef" }, log: () => undefined });
    expect(pushes.map((x) => x.p.title)).toEqual(["Tu día: 1 atrasada"]);
    const r = await correrDisparador(store, { now: lima("2026-12-16", "09:00") });
    expect(pushes).toHaveLength(1);
    expect(r.omitidos.incluida_en_tu_dia).toBe(1);
    // Ana no recibió «Tu día» (nada para hoy en ese momento): su atrasada sí se avisa aparte
    await scheduleNextAction(store, { companyId: C, tipo: "llamar", user: u(ana), dueAt: lima("2026-12-17", "09:00"), conHora: false, origen: "agenda", now: lima("2026-12-17", "08:00") });
    await correrDisparador(store, { now: lima("2026-12-18", "09:00") });
    expect(pushes.filter((x) => x.userId === ana.id).map((x) => x.p.title)).toEqual(["Tienes 1 tarea atrasada"]);
  });

  it("respuesta nueva de encuesta: al dueño de la empresa, sin la nota, una vez", async () => {
    const vr = await store.createValueResponse({ origen: "empresa", companyId: P, respondentHash: "h1", answers: { nps: 3 }, at: at("09:50") });
    await store.saveValueResponse(vr.id, { completar: true }, at("09:50"));
    await correrDisparador(store, { now: at("10:00") });
    await correrDisparador(store, { now: at("10:05") });
    const e = pushes.filter((x) => x.p.title.includes("encuesta"));
    expect(e.map((x) => [x.userId, x.p.title])).toEqual([[frank.id, "TRANSPORTES PRISMA SAC respondió la encuesta"]]);
    expect(JSON.stringify(e[0].p)).not.toMatch(/\b3\b|recomendaci/);
  });
});

describe("aislamiento entre usuarios", () => {
  it("cada uno recibe solo lo suyo", async () => {
    await llamar(frank, P, "10:30");
    await llamar(ana, C, "10:30");
    await correrDisparador(store, { now: at("10:25") });
    expect(pushes.map((x) => [x.userId, x.p.title]).sort()).toEqual(
      [
        [frank.id, "Llamar a TRANSPORTES PRISMA SAC"],
        [ana.id, "Llamar a CIVA SAC"],
      ].sort(),
    );
  });
});

describe("al usar el portal o el bot", () => {
  it("a lo más una vez por minuto por instancia, y nunca dos a la vez", async () => {
    let t = 1_000_000;
    const runs: number[] = [];
    let release!: () => void;
    const slow = () => new Promise<void>((r) => (release = r));
    const p1 = dispararAlUsar(async () => (runs.push(t), slow()), { clock: () => t });
    expect(p1).not.toBeNull();
    t += 70_000;
    expect(dispararAlUsar(async () => runs.push(t), { clock: () => t })).toBeNull(); // la anterior sigue corriendo
    release();
    await p1;
    const p2 = dispararAlUsar(async () => runs.push(t), { clock: () => t });
    expect(p2).not.toBeNull();
    await p2;
    t += 30_000;
    expect(dispararAlUsar(async () => runs.push(t), { clock: () => t })).toBeNull();
    t += 31_000;
    expect(dispararAlUsar(async () => runs.push(t), { clock: () => t })).not.toBeNull();
    expect(runs).toHaveLength(3);
  });

  it("corre el mismo núcleo; un error no sale de ahí", async () => {
    await llamar(frank, P, "10:30");
    const clock = () => at("10:25").getTime();
    await avisosAlUsar(async () => store, { clock, env: {} });
    expect(pushes).toHaveLength(1);
    __resetAlUsar();
    const p = avisosAlUsar(async () => {
      throw new Error("sin base");
    }, { clock, env: {} });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(p).resolves.toBeUndefined();
    vi.restoreAllMocks();
  });

  it("si el de cada 5 minutos corrió hace poco, al usar no repite el trabajo", async () => {
    await llamar(frank, P, "10:30");
    await store.setPortalSetting("avisos:disparador", { cron: at("10:22").toISOString() }, null);
    await avisosAlUsar(async () => store, { clock: () => at("10:25").getTime(), env: {} });
    expect(pushes).toHaveLength(0);
    expect((await estadoDisparador(store, at("10:25"))).instalado).toBe(true);
    expect((await estadoDisparador(store, at("11:00"))).instalado).toBe(false);
  });

  it("AVISOS_AL_USAR=0 lo apaga", () => {
    expect(avisosAlUsar(async () => store, { env: { AVISOS_AL_USAR: "0" } })).toBeNull();
  });
});

describe("/api/cron/avisos", () => {
  const SECRET = "secreto-del-disparador";
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.CRON_SECRET;
    process.env.CRON_SECRET = SECRET;
    __setPortalStoreForTests(store);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(() => {
    __setPortalStoreForTests(null);
    vi.restoreAllMocks();
    if (saved === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved;
  });
  const req = (ip: string, auth?: string, q = "", method = "GET") => new Request(`https://x.example/api/cron/avisos${q}`, { method, headers: { "x-forwarded-for": ip, ...(auth ? { authorization: auth } : {}) } });

  it("sin el secreto: 401; con él (GET o POST): 200 y queda anotado para Avisos", async () => {
    expect((await cronGET(req("198.51.100.1"))).status).toBe(401);
    expect((await cronGET(req("198.51.100.1", "Bearer otro"))).status).toBe(401);
    const r = await cronPOST(req("198.51.100.1", `Bearer ${SECRET}`, "", "POST"));
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body).toMatchObject({ ok: true, origen: "cron" });
    // también corre el correo de cierre respetando avisos.horaCierre (correos/cierre.ts)
    expect(body.cierre).not.toBeNull();
    expect((await estadoDisparador(store)).instalado).toBe(true);
  });

  it("límite de intentos por IP (ámbito cronAvisos): 429 con Retry-After", async () => {
    const max = loadPortalConfig().publicInputs.rateLimits.cronAvisos.perIp;
    for (let i = 0; i < max; i++) await cronGET(req("198.51.100.9", "Bearer malo"));
    const r = await cronGET(req("198.51.100.9", `Bearer ${SECRET}`));
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
