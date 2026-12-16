import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store";
import type { PortalUser } from "../store/types";
import { configureAvisosMailer, type AvisoEmail } from "./email";
import { notifyUser, registerPushChannel, type PushPayload } from "./notify";
import { avisosGenerales, prefsDe, setAvisosGenerales, setPrefs } from "./prefs";

// miércoles 16/12/2026 10:00 de Lima
const NOW = new Date("2026-12-16T15:00:00Z");
const SUNDAY = new Date("2026-12-20T15:00:00Z");
const NIGHT = new Date("2026-12-17T02:00:00Z"); // 21:00 de Lima

let store: JsonPortalStore;
let frank: PortalUser;
let mails: AvisoEmail[];
let pushes: PushPayload[];

const correo = { subject: "Tu día: 1 llamada", html: "<p>x</p>", text: "x" };
const push = { title: "Llamar a Prisma", body: "En 10 minutos", url: "/portal/agenda" };

beforeEach(async () => {
  store = JsonPortalStore.memory();
  frank = await store.upsertUser({ nombre: "Frank", whatsapp: "51900000001", rol: "vendedor", email: "frank@ejemplo.pe" });
  mails = [];
  pushes = [];
  configureAvisosMailer(async (m) => {
    mails.push(m);
    return { sent: true, id: `re_${mails.length}` };
  });
});

afterEach(() => {
  configureAvisosMailer(null);
  registerPushChannel(null);
});

function fakePush(delivered = 1) {
  registerPushChannel({
    available: () => true,
    send: async (_s, _u, p) => {
      pushes.push(p);
      return { delivered };
    },
  });
}

describe("notifyUser", () => {
  it("sin teléfono: por correo, y una sola vez por dedupeKey (idempotente)", async () => {
    const r = await notifyUser(store, frank, "tu_dia", { dedupeKey: "tu_dia:1:2026-12-16", correo, push }, { now: NOW });
    expect(r).toMatchObject({ ok: true, canales: ["correo"] });
    const again = await notifyUser(store, frank, "tu_dia", { dedupeKey: "tu_dia:1:2026-12-16", correo, push }, { now: NOW });
    expect(again).toMatchObject({ ok: false, omitido: "ya_enviado" });
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toBe("frank@ejemplo.pe");
    const [log] = await store.listReminderSends({ userId: frank.id });
    expect(log).toMatchObject({ tipo: "tu_dia", canal: "correo", estado: "enviado", providerId: "re_1", dia: "2026-12-16" });
  });

  it("con teléfono activo: solo push (nunca los dos), salvo que pida también por correo", async () => {
    fakePush();
    await store.upsertPushSubscription({ userId: frank.id, endpoint: "https://push.example/1", p256dh: "k", auth: "a" });
    expect(await notifyUser(store, frank, "tarea_con_hora", { dedupeKey: "hora:1", correo, push }, { now: NOW })).toMatchObject({ ok: true, canales: ["push"] });
    expect(mails).toHaveLength(0);
    await setPrefs(store, frank.id, { tambienPorCorreo: true });
    expect(await notifyUser(store, frank, "tarea_con_hora", { dedupeKey: "hora:2", correo, push }, { now: NOW })).toMatchObject({ ok: true, canales: ["push", "correo"] });
  });

  it("si el teléfono no recibe, cae al correo", async () => {
    fakePush(0);
    await store.upsertPushSubscription({ userId: frank.id, endpoint: "https://push.example/1", p256dh: "k", auth: "a" });
    expect(await notifyUser(store, frank, "como_te_fue", { dedupeKey: "ctf:1", correo, push }, { now: NOW })).toMatchObject({ ok: true, canales: ["correo"] });
  });

  it("freno: interruptor general, domingo, horario, tipo apagado y tope de correos de Agenda", async () => {
    expect(await notifyUser(store, frank, "tu_dia", { dedupeKey: "a", correo }, { now: SUNDAY })).toMatchObject({ ok: false, omitido: "dia_sin_avisos" });
    expect(await notifyUser(store, frank, "vencidas", { dedupeKey: "b", correo }, { now: NIGHT })).toMatchObject({ ok: false, omitido: "fuera_de_horario" });
    expect(await notifyUser(store, frank, "cierre", { dedupeKey: "b2", correo, ignorarHorario: true }, { now: NIGHT })).toMatchObject({ ok: true });
    await setPrefs(store, frank.id, { correoManana: false });
    expect(await notifyUser(store, frank, "tu_dia", { dedupeKey: "c", correo }, { now: NOW })).toMatchObject({ ok: false, omitido: "tipo_apagado" });
    await setPrefs(store, frank.id, { correoManana: true });
    // tope por defecto: 2 correos de Agenda al día (el cierre de arriba ya cuenta: mismo día de Lima)
    expect(await notifyUser(store, frank, "tu_dia", { dedupeKey: "d", correo }, { now: NOW })).toMatchObject({ ok: true });
    expect(await notifyUser(store, frank, "cierre", { dedupeKey: "e", correo }, { now: NOW })).toMatchObject({ ok: false, omitido: "tope" });
    await setAvisosGenerales(store, { activo: false }, 99);
    expect(await notifyUser(store, frank, "vencidas", { dedupeKey: "f", correo }, { now: NOW })).toMatchObject({ ok: false, omitido: "apagado" });
  });

  it("sin correo ni teléfono: sin canal (no falla)", async () => {
    const sin = await store.upsertUser({ nombre: "Sin correo", whatsapp: "51900000002", rol: "vendedor" });
    expect(await notifyUser(store, sin, "tu_dia", { dedupeKey: "g", correo }, { now: NOW })).toMatchObject({ ok: false, omitido: "sin_canal" });
  });

  it("preferencias: valores por defecto, cambio del usuario y del administrador", async () => {
    const gen = await avisosGenerales(store);
    expect(gen).toMatchObject({ activo: true, horaCierre: "18:00", topeCorreosDia: 2 });
    expect((await prefsDe(store, frank.id)).diasSinAvisos).toEqual([0]);
    await setAvisosGenerales(store, { prefs: { diasSinAvisos: [0, 6] } }, 99);
    expect((await prefsDe(store, frank.id)).diasSinAvisos).toEqual([0, 6]);
    await setPrefs(store, frank.id, { diasSinAvisos: [] });
    expect((await prefsDe(store, frank.id)).diasSinAvisos).toEqual([]);
    await expect(setPrefs(store, frank.id, { calendario: "fax" })).rejects.toThrow(/no válidas/);
  });
});

describe("store: recordatorios (JSON)", () => {
  it("enlaces de un toque: el primer uso gana", async () => {
    const a = await store.useReminderLink({ jti: "j1", userId: 1, taskKey: "na:5", accion: "hecho", resultado: "Hecho" });
    const b = await store.useReminderLink({ jti: "j1", userId: 1, taskKey: "na:5", accion: "no_contesto", resultado: "No contestó" });
    expect(a.first).toBe(true);
    expect(b).toMatchObject({ first: false, use: { accion: "hecho" } });
  });

  it("calendario: regenerar reemplaza el hash; suscripciones push por endpoint", async () => {
    await store.setCalendarFeed(1, "h1");
    await store.setCalendarFeed(1, "h2");
    expect(await store.getCalendarFeedByHash("h1")).toBeNull();
    expect(await store.getCalendarFeedByHash("h2")).toMatchObject({ userId: 1 });
    await store.upsertPushSubscription({ userId: 1, endpoint: "e1", p256dh: "k", auth: "a" });
    await store.upsertPushSubscription({ userId: 2, endpoint: "e1", p256dh: "k2", auth: "a2" });
    expect(await store.listPushSubscriptions({ userId: 1 })).toHaveLength(0);
    expect(await store.deletePushSubscription("e1", 1)).toBe(false);
    expect(await store.deletePushSubscription("e1", 2)).toBe(true);
  });
});

describe("enlaces firmados", async () => {
  const { enlaceTarea, firmarEnlace, leerEnlace } = await import("./enlaces");
  const env = { PORTAL_SESSION_SECRET: "test-secret-0123456789abcdef", PORTAL_BASE_URL: "https://portal.example.pe" };
  it("válido, vencido, manipulado y con otro secreto", () => {
    const url = enlaceTarea({ userId: 7, taskKey: "na:55", accion: "hecho", now: NOW, horas: 72, env });
    expect(url.startsWith("https://portal.example.pe/r/")).toBe(true);
    const token = url.split("/r/")[1];
    expect(leerEnlace(token, NOW, env)).toMatchObject({ ok: true, payload: { u: 7, k: "na:55", a: "hecho" } });
    expect(leerEnlace(token, new Date(NOW.getTime() + 72 * 3600_000), env)).toEqual({ ok: false, motivo: "vencido" });
    const [body, sig] = token.split(".");
    const otro = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), u: 8 })).toString("base64url");
    expect(leerEnlace(`${otro}.${sig}`, NOW, env)).toEqual({ ok: false, motivo: "firma" });
    expect(leerEnlace(token, NOW, { ...env, PORTAL_SESSION_SECRET: "otro-secreto-0123456789abcdef" })).toEqual({ ok: false, motivo: "firma" });
    expect(leerEnlace("basura", NOW, env)).toEqual({ ok: false, motivo: "forma" });
    expect(firmarEnlace({ u: 1, k: "x", a: "manana", vence: NOW }, env)).not.toBe(firmarEnlace({ u: 1, k: "x", a: "manana", vence: NOW }, env));
  });
});
