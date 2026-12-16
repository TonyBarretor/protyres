/**
 * Corrida S, parte 4 — Web Push: suscripción (validada y ligada al usuario de la sesión), envío con un proveedor
 * simulado (nunca push real), baja en 404/410, last_ok_at/last_error, canal en notifyUser y /api/health.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import webpush from "web-push";
import { JsonPortalStore } from "../../store";
import type { PortalUser } from "../../store/types";
import { configureAvisosMailer, type AvisoEmail } from "../email";
import { notifyUser, registerPushChannel } from "../notify";
import { configurePushSender, pushBody, pushStatus, sendPushToUser, webPushChannel, type PushSender } from "./channel";
import { pushHealth } from "./health";
import { checkSubscription, guardarSuscripcion, iosVersion, nombreDispositivo, quitarDispositivo, IOS_MIN_PUSH } from "./subscriptions";

const NOW = new Date("2026-12-16T15:00:00Z"); // miércoles 10:00 de Lima
const KEYS = webpush.generateVAPIDKeys();
const ENV = { VAPID_PUBLIC_KEY: KEYS.publicKey, VAPID_PRIVATE_KEY: KEYS.privateKey, VAPID_SUBJECT: "mailto:avisos@ejemplo.pe" };

// claves de un navegador de verdad (forma válida): P-256 sin comprimir (65 bytes) y auth de 16 bytes
const P256DH = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString("base64url");
const AUTH = Buffer.alloc(16, 3).toString("base64url");
const sub = (n: number, host = "fcm.googleapis.com") => ({ endpoint: `https://${host}/fcm/send/dispositivo-${n}`, keys: { p256dh: P256DH, auth: AUTH } });

let store: JsonPortalStore;
let frank: PortalUser;
let ana: PortalUser;
let sent: { endpoint: string; body: string }[];
let mails: AvisoEmail[];
let respuestas: Record<string, number>;

const fake: PushSender = async (s, body) => {
  sent.push({ endpoint: s.endpoint, body });
  const code = respuestas[s.endpoint] ?? 201;
  if (code >= 400) throw Object.assign(new Error(`Received unexpected response code`), { statusCode: code });
  return { statusCode: code };
};

beforeEach(async () => {
  store = JsonPortalStore.memory();
  frank = await store.upsertUser({ nombre: "Frank", whatsapp: "51900000001", rol: "vendedor", email: "frank@ejemplo.pe" });
  ana = await store.upsertUser({ nombre: "Ana", whatsapp: "51900000002", rol: "vendedor", email: "ana@ejemplo.pe" });
  sent = [];
  mails = [];
  respuestas = {};
  configurePushSender(fake);
  configureAvisosMailer(async (m) => (mails.push(m), { sent: true, id: `re_${mails.length}` }));
});

afterEach(() => {
  configurePushSender(null);
  configureAvisosMailer(null);
  registerPushChannel(null);
});

describe("claves VAPID", () => {
  it("sin claves el canal está apagado (sin error) y /api/health lo dice", () => {
    expect(pushStatus({})).toMatchObject({ ready: false });
    expect(webPushChannel.available({})).toBe(false);
    expect(pushHealth({})).toEqual({ ready: false, reason: "faltan las claves VAPID (pública y privada)" });
    expect(pushHealth(ENV)).toEqual({ ready: true });
  });

  it("claves con forma rara o sin sujeto: apagado; el sujeto cae a la dirección https del portal", () => {
    expect(pushStatus({ ...ENV, VAPID_PUBLIC_KEY: "abc" })).toMatchObject({ ready: false, reason: expect.stringContaining("pública") });
    expect(pushStatus({ ...ENV, VAPID_SUBJECT: "" })).toMatchObject({ ready: false, reason: expect.stringContaining("sujeto") });
    expect(pushStatus({ ...ENV, VAPID_SUBJECT: "", PORTAL_BASE_URL: "https://portal.ejemplo.pe" })).toMatchObject({ ready: true, keys: { subject: "https://portal.ejemplo.pe" } });
  });

  it("sin claves no se intenta enviar", async () => {
    await guardarSuscripcion(store, frank.id, sub(1));
    const r = await sendPushToUser(store, frank, { title: "x", body: "y", url: "/portal/agenda" }, {});
    expect(r.delivered).toBe(0);
    expect(sent).toHaveLength(0);
  });
});

describe("suscripción", () => {
  it("acepta solo https de servicios de push conocidos y claves con forma válida", () => {
    expect(checkSubscription(sub(1)).ok).toBe(true);
    expect(checkSubscription(sub(1, "web.push.apple.com")).ok).toBe(true);
    expect(checkSubscription(sub(1, "updates.push.services.mozilla.com")).ok).toBe(true);
    expect(checkSubscription(sub(1, "wns2-bl2p.notify.windows.com")).ok).toBe(true);
    expect(checkSubscription(sub(1, "evil.example.com"))).toMatchObject({ ok: false, error: "servicio de push no reconocido" });
    expect(checkSubscription(sub(1, "fcm.googleapis.com.evil.com")).ok).toBe(false);
    expect(checkSubscription({ endpoint: "http://fcm.googleapis.com/x", keys: { p256dh: P256DH, auth: AUTH } }).ok).toBe(false);
    expect(checkSubscription({ endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: "corta", auth: AUTH } }).ok).toBe(false);
    expect(checkSubscription(null).ok).toBe(false);
  });

  it("se guarda para el usuario dado (el de la sesión); el mismo dispositivo no se duplica", async () => {
    await guardarSuscripcion(store, frank.id, sub(1), { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) Safari/604.1" });
    await guardarSuscripcion(store, frank.id, sub(1));
    const mine = await store.listPushSubscriptions({ userId: frank.id });
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ userId: frank.id, endpoint: sub(1).endpoint });
    expect(await store.listPushSubscriptions({ userId: ana.id })).toHaveLength(0);
  });

  it("aislamiento: nadie quita el dispositivo de otro", async () => {
    const r = await guardarSuscripcion(store, frank.id, sub(1));
    if (!r.ok) throw new Error(r.error);
    expect(await quitarDispositivo(store, ana.id, { id: r.row.id })).toBe(false);
    expect(await store.listPushSubscriptions({ userId: frank.id })).toHaveLength(1);
    expect(await quitarDispositivo(store, frank.id, { id: r.row.id })).toBe(true);
    expect(await store.listPushSubscriptions({ userId: frank.id })).toHaveLength(0);
  });

  it("nombre del dispositivo y versión de iOS (Web Push desde 16.4)", () => {
    expect(nombreDispositivo("Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X) AppleWebKit/605.1.15 Version/16.3 Mobile/15E148 Safari/604.1")).toBe("iPhone · Safari");
    expect(nombreDispositivo("Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36")).toBe("Android · Chrome");
    expect(iosVersion("Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X)")! < IOS_MIN_PUSH).toBe(true);
    expect(iosVersion("Mozilla/5.0 (iPhone; CPU iPhone OS 16_4 like Mac OS X)")! >= IOS_MIN_PUSH).toBe(true);
    expect(iosVersion("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1_1 like Mac OS X)")! >= IOS_MIN_PUSH).toBe(true);
    expect(iosVersion("Mozilla/5.0 (Linux; Android 14)")).toBeNull();
  });
});

describe("envío (proveedor simulado)", () => {
  it("llega a cada dispositivo del usuario, y solo del usuario; marca last_ok_at", async () => {
    await guardarSuscripcion(store, frank.id, sub(1));
    await guardarSuscripcion(store, frank.id, sub(2, "web.push.apple.com"));
    await guardarSuscripcion(store, ana.id, sub(3));
    const r = await sendPushToUser(store, frank, { title: "Llamar a Prisma", body: "En 10 minutos", url: "/portal/agenda?tarea=na%3A5", tag: "tarea-na:5" }, ENV, NOW);
    expect(r).toMatchObject({ delivered: 2, removed: 0, failed: 0 });
    expect(sent.map((s) => s.endpoint).sort()).toEqual([sub(1).endpoint, sub(2, "web.push.apple.com").endpoint].sort());
    expect(JSON.parse(sent[0].body)).toEqual({ title: "Llamar a Prisma", body: "En 10 minutos", url: "/portal/agenda?tarea=na%3A5", tag: "tarea-na:5" });
    for (const s of await store.listPushSubscriptions({ userId: frank.id })) expect(s.lastOkAt?.toISOString()).toBe(NOW.toISOString());
  });

  it("404/410 del servicio de push: borra la suscripción; otro error queda en last_error", async () => {
    await guardarSuscripcion(store, frank.id, sub(1));
    await guardarSuscripcion(store, frank.id, sub(2));
    await guardarSuscripcion(store, frank.id, sub(3));
    respuestas[sub(1).endpoint] = 410;
    respuestas[sub(2).endpoint] = 404;
    respuestas[sub(3).endpoint] = 500;
    const r = await sendPushToUser(store, frank, { title: "x", body: "y", url: "/portal/agenda" }, ENV, NOW);
    expect(r).toMatchObject({ delivered: 0, removed: 2, failed: 1 });
    const left = await store.listPushSubscriptions({ userId: frank.id });
    expect(left.map((s) => s.endpoint)).toEqual([sub(3).endpoint]);
    expect(left[0].lastError).toContain("HTTP 500");
  });

  it("el cuerpo lleva solo título, texto, dirección y hasta 2 acciones", () => {
    const b = JSON.parse(pushBody({ title: "t", body: "b", url: "/u", actions: [{ action: "a", title: "A" }, { action: "b", title: "B" }, { action: "c", title: "C" }] }));
    expect(b.actions).toHaveLength(2);
    expect(Object.keys(b).sort()).toEqual(["actions", "body", "title", "url"]);
  });
});

describe("notifyUser con el canal de Web Push", () => {
  const push = { title: "Llamar a Prisma", body: "En 10 minutos", url: "/portal/agenda" };
  const correo = { subject: "En 10 minutos: llamar a Prisma", html: "<p>x</p>", text: "x" };

  it("sin nadie registrado, notifyUser usa Web Push por defecto: con dispositivo y claves, solo push", async () => {
    registerPushChannel(webPushChannel);
    await guardarSuscripcion(store, frank.id, sub(1));
    const r = await notifyUser(store, frank, "tarea_con_hora", { dedupeKey: "hora:1", push, correo }, { now: NOW, env: ENV });
    expect(r).toMatchObject({ ok: true, canales: ["push"] });
    expect(sent).toHaveLength(1);
    expect(mails).toHaveLength(0);
  });

  it("el mismo aviso otra vez (segunda corrida del disparador): nada, ni push ni correo de respaldo", async () => {
    registerPushChannel(webPushChannel);
    await guardarSuscripcion(store, frank.id, sub(1));
    expect(await notifyUser(store, frank, "tarea_con_hora", { dedupeKey: "hora:9", push, correo }, { now: NOW, env: ENV })).toMatchObject({ ok: true, canales: ["push"] });
    expect(await notifyUser(store, frank, "tarea_con_hora", { dedupeKey: "hora:9", push, correo }, { now: NOW, env: ENV })).toMatchObject({ ok: false, omitido: "ya_enviado" });
    expect(sent).toHaveLength(1);
    expect(mails).toHaveLength(0);
    expect(await store.listReminderSends({ userId: frank.id })).toHaveLength(1);
  });

  it("sin claves: correo, sin error", async () => {
    registerPushChannel(webPushChannel);
    await guardarSuscripcion(store, frank.id, sub(1));
    const r = await notifyUser(store, frank, "tarea_con_hora", { dedupeKey: "hora:2", push, correo }, { now: NOW, env: {} });
    expect(r).toMatchObject({ ok: true, canales: ["correo"] });
    expect(sent).toHaveLength(0);
  });

  it("si el único teléfono se dio de baja (410): se borra y el aviso cae al correo", async () => {
    registerPushChannel(webPushChannel);
    await guardarSuscripcion(store, frank.id, sub(1));
    respuestas[sub(1).endpoint] = 410;
    const r = await notifyUser(store, frank, "como_te_fue", { dedupeKey: "ctf:1", push, correo }, { now: NOW, env: ENV });
    expect(r).toMatchObject({ ok: true, canales: ["correo"] });
    expect(await store.listPushSubscriptions({ userId: frank.id })).toHaveLength(0);
  });

  it("aviso de prueba: sale fuera de horario y solo al usuario que lo pidió", async () => {
    registerPushChannel(webPushChannel);
    await guardarSuscripcion(store, frank.id, sub(1));
    await guardarSuscripcion(store, ana.id, sub(2));
    const night = new Date("2026-12-17T03:00:00Z");
    const r = await notifyUser(store, frank, "prueba", { dedupeKey: "prueba:1", push: { title: "Aviso de prueba", body: "Así llegan", url: "/portal/avisos" } }, { now: night, env: ENV });
    expect(r).toMatchObject({ ok: true, canales: ["push"] });
    expect(sent.map((s) => s.endpoint)).toEqual([sub(1).endpoint]);
  });
});
