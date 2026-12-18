/**
 * Corrida U (avisos) — casos que fallaron en la prueba real, con reloj inyectado y canales falsos (nunca push ni correo
 * reales):
 *   - tarea creada o pospuesta dentro de la ventana del aviso previo: sale de inmediato con el tiempo real;
 *   - creada cuando la hora ya pasó: "¿Cómo te fue?" en el siguiente ciclo (cualquier tipo);
 *   - reprogramar rearma el previo y el posterior y deja sin efecto lo anterior;
 *   - el servicio de push con una respuesta que no es 2xx no cuenta como enviado; se guarda el código por envío;
 *   - cada aviso con su propia etiqueta (tag) y sin Topic: uno nuevo de la misma tarea no reemplaza al anterior sin sonar;
 *   - confirmación de entrega firmada e idempotente (/api/avisos/mostrado) y respaldo por correo a los 3 minutos;
 *   - "Últimos avisos": qué era, cuándo debía salir, por qué canal, o por qué no salió (y "sin correo de respaldo");
 *   - "Mi correo".
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { atLimaHour } from "../agenda/fechas";
import { posponer } from "../agenda/reschedule";
import { scheduleNextAction } from "../agenda/schedule";
import { JsonPortalStore } from "../store";
import type { NextActionTipo, PortalUser } from "../store/types";
import { configureAvisosMailer, type AvisoEmail } from "./email";
import { notifyUser, registerPushChannel, type PushPayload } from "./notify";
import { setPrefs } from "./prefs";
import { correrDisparador } from "./disparador/core";
import { avisoAlAgendar, configureProgramados, esperarProgramados } from "./disparador/programados";
import { respaldoSinMostrar } from "./disparador/respaldo";
import { configurePushSender, sendPushToUser, webPushChannel, type PushSender } from "./push/channel";
import { firmarAck, leerAck, registrarEventoAviso } from "./mostrado";
import { ultimosAvisos } from "./diagnostico";
import { guardarMiCorreo } from "./mi-correo";
import webpush from "web-push";
import { POST as mostradoPOST } from "../../../app/api/avisos/mostrado/route";
import { __setPortalStoreForTests } from "../store";

const lima = (day: string, hm: string) => atLimaHour(day, hm)!;
const DAY = "2026-12-17"; // jueves (el caso real)
const at = (hm: string) => lima(DAY, hm);
const SECRET_ENV = { PORTAL_SESSION_SECRET: "s".repeat(40), PORTAL_BASE_URL: "https://portal.ejemplo.pe" };

let store: JsonPortalStore;
let frank: PortalUser;
let tony: PortalUser;
let P: number;
let pushes: { userId: number; p: PushPayload }[];
let mails: AvisoEmail[];

const u = (x: PortalUser) => ({ id: x.id, nombre: x.nombre, rol: x.rol });

beforeEach(async () => {
  store = JsonPortalStore.memory();
  frank = await store.upsertUser({ nombre: "Frank", whatsapp: "51900000001", rol: "vendedor", email: "frank@ejemplo.pe" });
  tony = await store.upsertUser({ nombre: "Tony", whatsapp: "51900000009", rol: "admin" });
  const { ids } = await store.upsertCompanies([{ ruc: "20100000001", razonSocial: "TRANSPORTES PRISMA SAC" }]);
  P = ids["20100000001"];
  await store.setOwner(P, frank.id);
  pushes = [];
  mails = [];
  registerPushChannel({ available: () => true, send: async (_s, user, p) => (pushes.push({ userId: user.id, p }), { delivered: 1, status: "201" }) });
  configureAvisosMailer(async (m) => (mails.push(m), { sent: true, id: `re_${mails.length}` }));
  for (const x of [frank, tony]) await store.upsertPushSubscription({ userId: x.id, endpoint: `https://web.push.apple.com/${x.id}`, p256dh: "k", auth: "a" });
});

afterEach(() => {
  registerPushChannel(null);
  configureAvisosMailer(null);
  configureProgramados(null);
  configurePushSender(null);
  __setPortalStoreForTests(null);
});

/** Agenda con el gancho encendido (como en producción) y espera a que termine. */
async function agendar(tipo: NextActionTipo, hm: string, now: Date, user = frank) {
  configureProgramados(true);
  const r = await scheduleNextAction(store, { companyId: P, tipo, user: u(user), dueAt: at(hm), conHora: true, origen: "agenda", now });
  await esperarProgramados();
  if (!r.ok) throw new Error(r.text);
  return r.action!;
}

describe("tarea creada dentro de la ventana del aviso", () => {
  it("faltan 4 minutos: el aviso sale de inmediato con el tiempo real", async () => {
    await agendar("llamar", "15:35", at("15:31"));
    expect(pushes).toHaveLength(1);
    expect(pushes[0].p.title).toBe("Llamar a TRANSPORTES PRISMA SAC");
    expect(pushes[0].p.body).toBe("Hoy a las 15:35 (hora de Lima), en 4 min.");
    // el disparador de las 15:35 no lo repite
    await correrDisparador(store, { now: at("15:32") });
    expect(pushes.filter((x) => x.p.title.startsWith("Llamar"))).toHaveLength(1);
  });

  it("sin teléfono: el correo dice el tiempo real ('En 1 minuto', en singular)", async () => {
    await store.deletePushSubscription(`https://web.push.apple.com/${frank.id}`);
    await agendar("llamar", "15:35", lima(DAY, "15:34"));
    expect(mails.map((m) => m.subject)).toEqual(["En 1 minuto: llamar a TRANSPORTES PRISMA SAC"]);
  });

  it("justo en la hora o ya pasada: ningún previo; '¿Cómo te fue?' en el siguiente ciclo, para cualquier tipo", async () => {
    await agendar("whatsapp", "15:35", at("15:35"));
    expect(pushes).toHaveLength(0);
    await correrDisparador(store, { now: at("15:40") });
    expect(pushes.map((x) => x.p.title)).toEqual(["¿Cómo te fue con TRANSPORTES PRISMA SAC?"]);
    await correrDisparador(store, { now: at("15:45") });
    expect(pushes).toHaveLength(1);
  });

  it("nunca una tarea con hora sin aviso: un WhatsApp con hora tiene su previo (y la llamada su '¿Llamaste?')", async () => {
    await agendar("whatsapp", "16:00", at("08:00"));
    await correrDisparador(store, { now: at("15:52") });
    expect(pushes.map((x) => x.p.title)).toEqual(["Escribir por WhatsApp a TRANSPORTES PRISMA SAC"]);
  });
});

describe("reprogramar o posponer rearma los avisos", () => {
  it("posponer dentro de la ventana: aviso inmediato a la hora nueva; el '¿Llamaste?' es el de la hora nueva", async () => {
    const a = await agendar("llamar", "15:00", at("08:00"));
    await correrDisparador(store, { now: at("14:52") });
    expect(pushes.map((x) => x.p.body)).toEqual(["Hoy a las 15:00 (hora de Lima), en 8 min."]);
    configureProgramados(true);
    await posponer(store, { actionId: a.id, user: u(frank), dueAt: at("15:35"), conHora: true, now: at("15:28") });
    await esperarProgramados();
    expect(pushes.map((x) => x.p.body)).toEqual(["Hoy a las 15:00 (hora de Lima), en 8 min.", "Hoy a las 15:35 (hora de Lima), en 7 min."]);
    // a las 15:15 ya no corresponde el "¿Llamaste?" de las 15:00 (se pospuso); a las 15:50 sí el de las 15:35
    await correrDisparador(store, { now: at("15:50") });
    expect(pushes.filter((x) => x.p.title.startsWith("¿")).map((x) => x.p.body)).toEqual(["Era a las 15:35 (hora de Lima). Regístralo con un toque."]);
  });

  it("un aviso que no iba a salir (fuera de horario) queda anotado y se deja sin efecto al reprogramar", async () => {
    const a = await agendar("llamar", "21:00", at("08:00"));
    let rows = await store.listReminderSends({ actionId: a.id });
    expect(rows.map((r) => [r.estado, r.motivo])).toEqual([["omitido", "fuera_de_horario"]]);
    configureProgramados(true);
    await posponer(store, { actionId: a.id, user: u(frank), dueAt: at("11:00"), conHora: true, now: at("08:05") });
    await esperarProgramados();
    rows = await store.listReminderSends({ actionId: a.id });
    expect(rows.map((r) => [r.estado, r.motivo])).toEqual([["cancelado", "reprogramada"]]);
  });

  it("cada aviso lleva su propia etiqueta: el de la hora nueva no reemplaza al anterior en el teléfono", async () => {
    const a = await agendar("llamar", "15:00", at("08:00"));
    await correrDisparador(store, { now: at("14:52") });
    configureProgramados(true);
    await posponer(store, { actionId: a.id, user: u(frank), dueAt: at("15:35"), conHora: true, now: at("15:28") });
    await esperarProgramados();
    const tags = pushes.map((x) => x.p.tag);
    expect(new Set(tags).size).toBe(2);
    await correrDisparador(store, { now: at("15:50") });
    expect(new Set(pushes.map((x) => x.p.tag)).size).toBe(3);
  });

  it("avisoAlAgendar de una tarea cerrada o sin hora no hace nada", async () => {
    configureProgramados(false);
    const r = await scheduleNextAction(store, { companyId: P, tipo: "llamar", user: u(frank), dueAt: at("15:35"), conHora: false, origen: "agenda", now: at("15:31") });
    expect((await avisoAlAgendar(store, r.ok ? r.action!.id : -1, { now: at("15:31") })).resultado).toBe("nada");
    expect(pushes).toHaveLength(0);
  });
});

describe("servicio de push: código de respuesta", () => {
  const KEYS = webpush.generateVAPIDKeys();
  const ENV = { VAPID_PUBLIC_KEY: KEYS.publicKey, VAPID_PRIVATE_KEY: KEYS.privateKey, VAPID_SUBJECT: "mailto:avisos@ejemplo.pe" };
  let codes: number[];
  let topics: (string | undefined)[];
  const sender: PushSender = async (_s, _b, o) => (topics.push(o.topic), { statusCode: codes.shift() ?? 201 });

  beforeEach(() => {
    codes = [];
    topics = [];
    configurePushSender(sender);
  });

  it("una respuesta que no es 2xx (sin excepción) no cuenta como enviado", async () => {
    codes = [400];
    const r = await sendPushToUser(store, frank, { title: "x", body: "y", url: "/portal/agenda" }, ENV, at("10:00"));
    expect(r.delivered).toBe(0);
    expect(r.status).toBe("400");
  });

  it("el código de cada dispositivo queda en el registro del aviso; sin Topic (no reemplaza avisos pendientes)", async () => {
    await store.upsertPushSubscription({ userId: frank.id, endpoint: "https://web.push.apple.com/otro", p256dh: "k", auth: "a" });
    codes = [201, 410];
    registerPushChannel(webPushChannel);
    const r = await notifyUser(store, frank, "tarea_con_hora", { dedupeKey: "hora:na:1:x", push: { title: "Llamar", body: "b", url: "/portal/agenda", tag: "hora:na:1:x" } }, { now: at("10:00"), env: ENV });
    expect(r.ok).toBe(true);
    const [row] = await store.listReminderSends({ userId: frank.id });
    expect(row.providerStatus).toBe("201 · 410");
    expect(topics).toEqual([undefined, undefined]);
  });
});

describe("confirmación de entrega y respaldo por correo", () => {
  async function avisoEnviado(user: PortalUser, hm: string, now: Date) {
    await agendar("llamar", hm, at("08:00"), user);
    await correrDisparador(store, { now, env: SECRET_ENV });
    const [row] = await store.listReminderSends({ userId: user.id, canal: "push" });
    return row;
  }

  it("el aviso lleva una confirmación firmada; mostrado y abierto se anotan una vez (idempotente)", async () => {
    const row = await avisoEnviado(frank, "15:35", at("15:25"));
    const ack = pushes[0].p.ack!;
    expect(leerAck(ack, SECRET_ENV)).toBe(row.id);
    expect(leerAck(`${row.id}.firma-mala`, SECRET_ENV)).toBeNull();
    expect(leerAck(`${row.id + 1}.${ack.split(".")[1]}`, SECRET_ENV)).toBeNull();
    expect(await registrarEventoAviso(store, { t: ack, ev: "mostrado" }, { now: at("15:25"), env: SECRET_ENV })).toMatchObject({ ok: true });
    expect(await registrarEventoAviso(store, { t: ack, ev: "mostrado" }, { now: at("15:27"), env: SECRET_ENV })).toMatchObject({ ok: true });
    await registrarEventoAviso(store, { t: ack, ev: "abierto" }, { now: at("15:30"), env: SECRET_ENV });
    const after = await store.getReminderSend(row.id);
    expect(after?.mostradoAt?.toISOString()).toBe(at("15:25").toISOString());
    expect(after?.abiertoAt?.toISOString()).toBe(at("15:30").toISOString());
    expect(await registrarEventoAviso(store, { t: "basura", ev: "mostrado" }, { now: at("15:30"), env: SECRET_ENV })).toMatchObject({ ok: false, status: 403 });
    expect(firmarAck(row.id, SECRET_ENV)).toBe(ack);
  });

  it("/api/avisos/mostrado: 204 con firma buena, 403 con firma mala, 400 sin cuerpo", async () => {
    const saved = process.env.PORTAL_SESSION_SECRET;
    process.env.PORTAL_SESSION_SECRET = SECRET_ENV.PORTAL_SESSION_SECRET;
    try {
      __setPortalStoreForTests(store);
      const row = await avisoEnviado(frank, "15:35", at("15:25"));
      const post = (body: string) => mostradoPOST(new Request("https://x.example/api/avisos/mostrado", { method: "POST", headers: { "content-type": "application/json" }, body }));
      expect((await post(JSON.stringify({ t: pushes[0].p.ack, ev: "mostrado" }))).status).toBe(204);
      expect((await post(JSON.stringify({ t: `${row.id}.mala`, ev: "mostrado" }))).status).toBe(403);
      expect((await post("no es json"))).toHaveProperty("status", 400);
      expect((await store.getReminderSend(row.id))?.mostradoAt).not.toBeNull();
    } finally {
      if (saved === undefined) delete process.env.PORTAL_SESSION_SECRET;
      else process.env.PORTAL_SESSION_SECRET = saved;
    }
  });

  it("enviado y a los 3 minutos sin confirmar: va el correo de respaldo (una vez); confirmado: no", async () => {
    await avisoEnviado(frank, "15:35", at("15:25"));
    await respaldoSinMostrar(store, { now: at("15:27"), env: SECRET_ENV });
    expect(mails).toHaveLength(0);
    await respaldoSinMostrar(store, { now: at("15:28"), env: SECRET_ENV });
    await respaldoSinMostrar(store, { now: at("15:30"), env: SECRET_ENV });
    expect(mails.map((m) => m.subject)).toEqual(["En 7 minutos: llamar a TRANSPORTES PRISMA SAC"]);
    const [push] = await store.listReminderSends({ userId: frank.id, canal: "push" });
    expect(push.motivo).toBe("respaldo_correo");
  });

  it("confirmado como mostrado: no hay respaldo", async () => {
    await avisoEnviado(frank, "15:35", at("15:25"));
    await registrarEventoAviso(store, { t: pushes[0].p.ack!, ev: "mostrado" }, { now: at("15:25"), env: SECRET_ENV });
    await respaldoSinMostrar(store, { now: at("15:30"), env: SECRET_ENV });
    expect(mails).toHaveLength(0);
  });

  it("el disparador corre el respaldo en cada ciclo", async () => {
    await avisoEnviado(frank, "15:35", at("15:25"));
    await correrDisparador(store, { now: at("15:30"), env: SECRET_ENV });
    expect(mails).toHaveLength(1);
  });

  it("si la tarea se registró o se movió, no hay respaldo", async () => {
    const row = await avisoEnviado(frank, "15:35", at("15:25"));
    await store.updateNextAction(row.actionId!, { estado: "hecha", resultado: "contesto", doneAt: at("15:26") });
    await respaldoSinMostrar(store, { now: at("15:30"), env: SECRET_ENV });
    expect(mails).toHaveLength(0);
  });

  it("el caso del 17/12: administrador sin correo → 'sin correo de respaldo' (no calla)", async () => {
    await store.setOwner(P, tony.id);
    await avisoEnviado(tony, "15:35", at("15:25"));
    await respaldoSinMostrar(store, { now: at("15:30"), env: SECRET_ENV });
    expect(mails).toHaveLength(0);
    const [push] = await store.listReminderSends({ userId: tony.id, canal: "push" });
    expect(push.motivo).toBe("sin_correo");
    const lista = await ultimosAvisos(store, tony, { now: at("15:31") });
    expect(lista[0].estado).toBe("Enviado al teléfono, sin confirmar que se mostró");
    expect(lista[0].detalle).toContain("sin correo de respaldo");
  });
});

describe("Últimos avisos", () => {
  it("20 del usuario, más recientes primero; qué era, cuándo debía salir, canal y estado", async () => {
    await agendar("llamar", "15:35", at("08:00"));
    await correrDisparador(store, { now: at("15:25"), env: SECRET_ENV });
    await registrarEventoAviso(store, { t: pushes[0].p.ack!, ev: "abierto" }, { now: at("15:26"), env: SECRET_ENV });
    const lista = await ultimosAvisos(store, frank, { now: at("15:30") });
    expect(lista[0]).toMatchObject({ que: "Aviso de tarea con hora: Llamar a TRANSPORTES PRISMA SAC", canal: "Teléfono", estado: "Abierto en el teléfono" });
    expect(lista[0].debiaSalir.toISOString()).toBe(at("15:25").toISOString());
    for (let i = 0; i < 25; i++) await notifyUser(store, frank, "prueba", { dedupeKey: `prueba:${i}`, push: { title: "Prueba", body: "x", url: "/portal/avisos" } }, { now: at("15:40") });
    expect(await ultimosAvisos(store, frank, { now: at("15:41") })).toHaveLength(20);
  });

  it("por qué no salió: domingo, fuera de horario, tipo apagado, sin dispositivo ni correo, tope", async () => {
    // domingo
    const dom = "2026-12-20";
    configureProgramados(true);
    await scheduleNextAction(store, { companyId: P, tipo: "llamar", user: u(frank), dueAt: lima(dom, "10:00"), conHora: true, origen: "agenda", now: at("08:00") });
    await esperarProgramados();
    let lista = await ultimosAvisos(store, frank, { now: at("08:01") });
    expect(lista[0]).toMatchObject({ estado: "No salió", detalle: "domingo (día sin avisos)" });
    // tipo apagado
    await setPrefs(store, frank.id, { push: { tareaConHora: false } });
    await agendar("llamar", "11:00", at("08:02"));
    lista = await ultimosAvisos(store, frank, { now: at("08:03") });
    expect(lista[0].detalle).toBe("ese tipo de aviso está apagado");
    // sin dispositivo ni correo (el administrador)
    await store.deletePushSubscription(`https://web.push.apple.com/${tony.id}`);
    const r = await notifyUser(store, tony, "tarea_con_hora", { dedupeKey: "hora:x", push: { title: "Llamar", body: "b", url: "/portal/agenda" }, correo: { subject: "s", html: "h", text: "t" } }, { now: at("10:00"), registrar: true });
    expect(r).toMatchObject({ ok: false, omitido: "sin_canal" });
    expect((await ultimosAvisos(store, tony, { now: at("10:01") }))[0].detalle).toBe("sin teléfono activo y sin correo de respaldo");
  });

  it("el administrador puede ver los de todos (con el nombre); el vendedor solo los suyos", async () => {
    await notifyUser(store, frank, "prueba", { dedupeKey: "prueba:f", push: { title: "Prueba", body: "x", url: "/portal/avisos" } }, { now: at("10:00") });
    await notifyUser(store, tony, "prueba", { dedupeKey: "prueba:t", push: { title: "Prueba", body: "x", url: "/portal/avisos" } }, { now: at("10:01") });
    // el vendedor que pide "todos" ve solo los suyos (sin la columna de nombre)
    expect((await ultimosAvisos(store, frank, { now: at("10:02"), todos: true })).map((x) => x.usuario)).toEqual([null]);
    expect((await ultimosAvisos(store, tony, { now: at("10:02"), todos: true })).map((x) => x.usuario)).toEqual(["Tony", "Frank"]);
  });
});

describe("Mi correo", () => {
  it("cada usuario guarda el suyo; valida el formato; vacío lo quita", async () => {
    expect(await guardarMiCorreo(store, tony, "no-es-correo")).toMatchObject({ ok: false });
    expect(await guardarMiCorreo(store, tony, "  Tony@Ejemplo.PE ")).toMatchObject({ ok: true });
    expect((await store.getUser(tony.id))?.email).toBe("tony@ejemplo.pe");
    expect((await store.getUser(frank.id))?.email).toBe("frank@ejemplo.pe");
    expect(await guardarMiCorreo(store, tony, "")).toMatchObject({ ok: true });
    expect((await store.getUser(tony.id))?.email ?? null).toBeNull();
  });
});
