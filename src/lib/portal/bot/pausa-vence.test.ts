/**
 * Corrida T (parte D, 2d-ter) — aviso antes de que venza un proceso en pausa, con reloj inyectado: cuándo toca (24 h antes,
 * o la ventana de WhatsApp por cerrarse), dentro y fuera de la ventana, sin correo, con y sin plantilla, teléfono primero,
 * horario 8:00–20:00 de Lima, día sin avisos, que no sale dos veces (ni con dos corridas a la vez), la prórroga (una sola,
 * con su propio aviso), los botones desde WhatsApp y desde el enlace del correo, y "vence hoy" en el resumen de la mañana.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { atLimaHour } from "../agenda/fechas";
import { configureAvisosMailer, type AvisoEmail } from "../avisos/email";
import { registerPushChannel, type PushPayload } from "../avisos/notify";
import { setPrefs } from "../avisos/prefs";
import { buildDailyDigest } from "../notify/daily";
import { JsonPortalStore } from "../store";
import type { PortalUser } from "../store/types";
import { correrDisparador } from "../avisos/disparador/core";
import { firmarEnlace } from "../avisos/enlaces";
import { routePortal } from ".";
import { firmarEnlacePausa } from "./pausa-enlace";
import {
  __resetPausaVence,
  abrirEnlacePausa,
  confirmarEnlacePausa,
  cuandoVence,
  parseProrroga,
  planAviso,
  prorrogarPausa,
  revisarPausas,
  venceLinea,
  type WaSender,
} from "./pausa-vence";
import { addPaused, pausedOf, type PausedProcess } from "./state";
import type { ReplyButton } from "../../whatsapp/interactive";

const lima = (day: string, hm: string) => atLimaHour(day, hm)!;
const H = 3600_000;
const FRANK = "51900000001";
const ANA = "51900000002";
const SECRET = "test-secret-0123456789abcdef";
const ENV = { PORTAL_SESSION_SECRET: SECRET, PORTAL_BASE_URL: "https://portal.example.pe", PORTAL_BOT_WHATSAPP: "51999000111" };
/** Pausado el miércoles 16/12 a las 10:00 de Lima: vence el viernes 18/12 a las 10:00. */
const PAUSA = lima("2026-12-16", "10:00");

let store: JsonPortalStore;
let frank: PortalUser;
let ana: PortalUser;
let wa: { to: string; body: string; buttons: ReplyButton[] }[];
let mails: AvisoEmail[];
let pushes: { userId: number; p: PushPayload }[];
let fetches: { url: string; body: unknown }[];

const sender: WaSender = { enviar: async (to, body, buttons) => void wa.push({ to, body, buttons }) };
const fakeFetch = (async (url: string, init?: { body?: string }) => {
  fetches.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
  return new Response(JSON.stringify({ messages: [{ id: "wamid.t" }] }), { status: 200 });
}) as unknown as typeof fetch;

async function pausar(phone = FRANK, at = PAUSA, label = "pedido de ZBUSS", missing = "falta fecha de entrega"): Promise<PausedProcess> {
  return addPaused(store, phone, { step: { kind: "intent_choice", text: "hola", occurredAt: at.toISOString(), createdAt: at.toISOString() }, companyId: null, label, missing, pausedAt: at.toISOString() });
}

function revisar(now: Date, o: { ultimo?: Date | null; env?: Record<string, string | undefined>; userIds?: number[] } = {}) {
  return revisarPausas(store, { now, env: { ...ENV, ...(o.env ?? {}) }, whatsapp: sender, ultimoEntrante: async () => o.ultimo ?? null, fetch: fakeFetch, userIds: o.userIds });
}

beforeEach(async () => {
  store = JsonPortalStore.memory();
  frank = await store.upsertUser({ nombre: "Frank", whatsapp: FRANK, rol: "vendedor", email: "frank@ejemplo.pe" });
  ana = await store.upsertUser({ nombre: "Ana", whatsapp: ANA, rol: "vendedor" });
  wa = [];
  mails = [];
  pushes = [];
  fetches = [];
  configureAvisosMailer(async (m) => (mails.push(m), { sent: true, id: `re_${mails.length}` }));
  registerPushChannel({ available: () => true, send: async (_s, user, p) => (pushes.push({ userId: user.id, p }), { delivered: 1 }) });
  __resetPausaVence();
});

afterEach(() => {
  configureAvisosMailer(null);
  registerPushChannel(null);
  __resetPausaVence();
});

describe("planAviso (puro)", () => {
  const vence = lima("2026-12-18", "10:00");
  it("faltando menos de 24 h toca; antes no (sin dispositivo ni ventana)", () => {
    expect(planAviso({ now: lima("2026-12-17", "09:59"), vence, ultimoEntrante: null, hayDispositivo: false })).toEqual({ avisar: false, motivo: "aun_no" });
    expect(planAviso({ now: lima("2026-12-17", "10:00"), vence, ultimoEntrante: null, hayDispositivo: false })).toEqual({ avisar: true, canales: ["plantilla", "correo"] });
  });

  it("con la ventana abierta y por cerrarse (menos de 2 h) sale por WhatsApp aunque falten más de 24 h (no a la hora 47)", () => {
    const ultimo = lima("2026-12-16", "11:00"); // la ventana se cierra el jueves 11:00
    expect(planAviso({ now: lima("2026-12-17", "08:59"), vence, ultimoEntrante: ultimo, hayDispositivo: false })).toEqual({ avisar: false, motivo: "aun_no" });
    expect(planAviso({ now: lima("2026-12-17", "09:00"), vence, ultimoEntrante: ultimo, hayDispositivo: false })).toEqual({ avisar: true, canales: ["whatsapp", "plantilla", "correo"] });
    // ya cerrada: plantilla o correo cuando toca
    expect(planAviso({ now: lima("2026-12-17", "11:00"), vence, ultimoEntrante: ultimo, hayDispositivo: false })).toEqual({ avisar: true, canales: ["plantilla", "correo"] });
  });

  it("con dispositivo activo: el teléfono primero y solo cuando toca", () => {
    const ultimo = lima("2026-12-17", "12:00");
    expect(planAviso({ now: lima("2026-12-17", "09:00"), vence, ultimoEntrante: lima("2026-12-16", "10:00"), hayDispositivo: true })).toEqual({ avisar: false, motivo: "aun_no" });
    expect(planAviso({ now: lima("2026-12-17", "13:00"), vence, ultimoEntrante: ultimo, hayDispositivo: true })).toEqual({ avisar: true, canales: ["push", "whatsapp", "plantilla", "correo"] });
    expect(planAviso({ now: lima("2026-12-17", "13:00"), vence, ultimoEntrante: null, hayDispositivo: true })).toEqual({ avisar: true, canales: ["push", "plantilla", "correo"] });
  });

  it("horario 8:00–20:00 de Lima (bordes) y lo vencido", () => {
    const ultimo = lima("2026-12-17", "07:00");
    expect(planAviso({ now: lima("2026-12-17", "07:59"), vence, ultimoEntrante: ultimo, hayDispositivo: false })).toEqual({ avisar: false, motivo: "fuera_de_horario" });
    expect(planAviso({ now: lima("2026-12-17", "08:00"), vence, ultimoEntrante: ultimo, hayDispositivo: false }).avisar).toBe(false); // aún no toca (26 h)
    expect(planAviso({ now: lima("2026-12-17", "19:59"), vence, ultimoEntrante: ultimo, hayDispositivo: false }).avisar).toBe(true);
    expect(planAviso({ now: lima("2026-12-17", "20:00"), vence, ultimoEntrante: ultimo, hayDispositivo: false })).toEqual({ avisar: false, motivo: "fuera_de_horario" });
    expect(planAviso({ now: lima("2026-12-18", "10:00"), vence, ultimoEntrante: ultimo, hayDispositivo: false })).toEqual({ avisar: false, motivo: "vencido" });
  });

  it("textos de cuándo vence", () => {
    expect(cuandoVence(vence, lima("2026-12-18", "08:00"))).toBe("hoy a las 10:00");
    expect(cuandoVence(vence, lima("2026-12-17", "19:00"))).toBe("mañana a las 10:00");
    expect(cuandoVence(vence, lima("2026-12-16", "12:00"))).toBe("el vie 18/12 a las 10:00");
    expect(venceLinea({ pausedAt: PAUSA.toISOString() }, lima("2026-12-18", "08:00"))).toBe("*vence hoy* a las 10:00");
    expect(venceLinea({ pausedAt: PAUSA.toISOString() }, lima("2026-12-16", "12:00"))).toBe("vence 18/12/2026 10:00");
  });
});

describe("revisarPausas: canales", () => {
  it("dentro de la ventana: un WhatsApp con Continuar / Guardar 48 h más / Descartar; no sale por los demás canales", async () => {
    await pausar();
    const r = await revisar(lima("2026-12-17", "11:00"), { ultimo: lima("2026-12-17", "10:30"), env: { WHATSAPP_TEMPLATE_RECORDATORIO: "recordatorio_pendiente", WHATSAPP_TEMPLATE_LANG: "es" } });
    expect(r.avisos).toEqual([{ userId: frank.id, ref: "1", canal: "whatsapp" }]);
    expect(wa).toHaveLength(1);
    expect(wa[0].to).toBe(FRANK);
    expect(wa[0].body).toBe("⏳ Quedó a medias: *pedido de ZBUSS* (falta fecha de entrega). Se descarta *mañana a las 10:00*. ¿Lo continúas?");
    expect(wa[0].buttons).toEqual([
      { id: "continuar 1", title: "Continuar" },
      { id: "prorrogar 1", title: "Guardar 48 h más" },
      { id: "descartar 1", title: "Descartar" },
    ]);
    expect(fetches).toHaveLength(0);
    expect(mails).toHaveLength(0);
    expect((await store.getPauseNotice(FRANK, "1", PAUSA.toISOString()))?.canal).toBe("whatsapp");
  });

  it("fuera de la ventana y sin plantilla configurada: el canal se salta sin error y va por correo con el enlace firmado", async () => {
    await pausar();
    const r = await revisar(lima("2026-12-17", "11:00"), { ultimo: lima("2026-12-15", "09:00") });
    expect(r.errores).toEqual([]);
    expect(r.avisos.map((a) => a.canal)).toEqual(["correo"]);
    expect(wa).toHaveLength(0);
    expect(fetches).toHaveLength(0);
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toBe("Se descarta mañana a las 10:00: pedido de ZBUSS");
    expect(mails[0].text).toContain("https://wa.me/51999000111?text=continuar%201");
    expect(mails[0].text).toMatch(/Guardar 48 h más: https:\/\/portal\.example\.pe\/r\/[\w-]+\.[\w-]+/);
    const mark = await store.getPauseNotice(FRANK, "1", PAUSA.toISOString());
    expect(mark).toMatchObject({ estado: "enviado", canal: "correo", detalle: "plantilla: sin_plantilla" });
  });

  it("fuera de la ventana con plantilla configurada: la plantilla (2 variables y los 3 payloads del portal), sin correo", async () => {
    await pausar();
    const env = { WHATSAPP_TEMPLATE_RECORDATORIO: "recordatorio_pendiente", WHATSAPP_TEMPLATE_LANG: "es", WHATSAPP_TOKEN: "tok", WHATSAPP_PHONE_NUMBER_ID: "123" };
    const r = await revisar(lima("2026-12-17", "11:00"), { env });
    expect(r.avisos.map((a) => a.canal)).toEqual(["plantilla"]);
    expect(mails).toHaveLength(0);
    expect(fetches).toHaveLength(1);
    expect(fetches[0].url).toBe("https://graph.facebook.com/v22.0/123/messages");
    expect(fetches[0].body).toMatchObject({
      to: FRANK,
      type: "template",
      template: {
        name: "recordatorio_pendiente",
        language: { code: "es" },
        components: [
          { type: "body", parameters: [{ type: "text", text: "pedido de ZBUSS (falta fecha de entrega)" }, { type: "text", text: "mañana a las 10:00" }] },
          { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: "pt:continuar 1" }] },
          { type: "button", sub_type: "quick_reply", index: "1", parameters: [{ type: "payload", payload: "pt:prorrogar 1" }] },
          { type: "button", sub_type: "quick_reply", index: "2", parameters: [{ type: "payload", payload: "pt:descartar 1" }] },
        ],
      },
    });
  });

  it("plantilla rechazada por WhatsApp: cae al correo", async () => {
    await pausar();
    const env = { WHATSAPP_TEMPLATE_RECORDATORIO: "x", WHATSAPP_TEMPLATE_LANG: "es", WHATSAPP_TOKEN: "tok", WHATSAPP_PHONE_NUMBER_ID: "123" };
    const r = await revisarPausas(store, { now: lima("2026-12-17", "11:00"), env: { ...ENV, ...env }, whatsapp: sender, ultimoEntrante: async () => null, fetch: (async () => new Response(JSON.stringify({ error: { message: "Template name does not exist" } }), { status: 404 })) as unknown as typeof fetch });
    expect(r.avisos.map((a) => a.canal)).toEqual(["correo"]);
    expect((await store.getPauseNotice(FRANK, "1", PAUSA.toISOString()))?.detalle).toContain("plantilla: WhatsApp API 404");
  });

  it("sin correo, sin plantilla y con la ventana cerrada: nada sale, queda para reintentar; cuando escribe (ventana abierta) sale por WhatsApp", async () => {
    await pausar(ANA);
    const r1 = await revisar(lima("2026-12-17", "11:00"));
    expect(r1.avisos).toEqual([]);
    expect(r1.omitidos.sin_canal).toBe(1);
    expect(r1.errores).toEqual([]);
    expect(await store.getPauseNotice(ANA, "1", PAUSA.toISOString())).toMatchObject({ estado: "reintentar", detalle: "plantilla: sin_plantilla · correo: sin_correo" });
    const r2 = await revisar(lima("2026-12-17", "15:00"), { ultimo: lima("2026-12-17", "14:58") });
    expect(r2.avisos).toEqual([{ userId: ana.id, ref: "1", canal: "whatsapp" }]);
    expect(wa.map((m) => m.to)).toEqual([ANA]);
    expect(await store.getPauseNotice(ANA, "1", PAUSA.toISOString())).toMatchObject({ estado: "enviado", intentos: 2 });
  });

  it("con dispositivo activo: la notificación del teléfono, nada más (abre el enlace del proceso)", async () => {
    await store.upsertPushSubscription({ userId: frank.id, endpoint: "https://fcm.googleapis.com/fcm/send/1", p256dh: "k", auth: "a" });
    await pausar();
    const r = await revisar(lima("2026-12-17", "11:00"), { ultimo: lima("2026-12-17", "10:30") });
    expect(r.avisos.map((a) => a.canal)).toEqual(["push"]);
    expect(pushes).toHaveLength(1);
    expect(pushes[0].p).toMatchObject({ title: "Quedó a medias en el bot", body: "Pedido de ZBUSS (falta fecha de entrega). Se descarta mañana a las 10:00.", url: expect.stringMatching(/^\/r\/[\w-]+\.[\w-]+$/) });
    expect(wa).toHaveLength(0);
    expect(mails).toHaveLength(0);
  });

  it("no se envía dos veces: dos corridas seguidas, a la vez y por el disparador", async () => {
    await pausar();
    const ultimo = lima("2026-12-17", "10:30");
    await Promise.all([revisar(lima("2026-12-17", "11:00"), { ultimo }), revisar(lima("2026-12-17", "11:00"), { ultimo })]);
    await revisar(lima("2026-12-17", "15:00"), { ultimo });
    const d = await correrDisparador(store, { now: lima("2026-12-17", "16:00"), env: ENV });
    expect(d.pausas?.omitidos.ya_avisado).toBe(1);
    expect(wa).toHaveLength(1);
    expect(mails).toHaveLength(0);
  });

  it("horario: a las 20:00 y a las 7:59 no lee ni avisa; a las 8:00 sí", async () => {
    await pausar(FRANK, lima("2026-12-16", "12:00")); // vence el viernes 12:00
    expect((await revisar(lima("2026-12-17", "20:00"))).avisos).toEqual([]);
    expect((await revisar(lima("2026-12-18", "07:59"))).omitidos).toEqual({ fuera_de_horario: 1 });
    expect((await revisar(lima("2026-12-18", "08:00"))).avisos.map((a) => a.canal)).toEqual(["correo"]);
    expect(mails[0].subject).toContain("hoy a las 12:00");
  });

  it("aún lejos del vencimiento y sin ventana por cerrarse: nada", async () => {
    await pausar();
    const r = await revisar(lima("2026-12-16", "18:00"), { ultimo: lima("2026-12-16", "10:00") });
    expect(r.avisos).toEqual([]);
    expect(r.omitidos.aun_no).toBe(1);
    expect(await store.getPauseNotice(FRANK, "1", PAUSA.toISOString())).toBeNull();
  });

  it("día sin avisos (domingo): espera al lunes si para entonces sigue vivo; si vence antes, avisa igual", async () => {
    await pausar(FRANK, lima("2026-12-18", "12:00"), "pedido de ZETA"); // vence el domingo 20/12 12:00
    await pausar(FRANK, lima("2026-12-19", "09:00"), "contacto de ROCA", "falta el nombre"); // vence el lunes 21/12 09:00
    const r = await revisar(lima("2026-12-20", "10:00"));
    expect(r.omitidos.dia_sin_avisos).toBe(1);
    expect(mails.map((m) => m.subject)).toEqual([]); // el correo también respeta el domingo (notifyUser)…
    expect(r.omitidos.sin_canal).toBe(1); // …así que el que vence hoy queda para reintentar (no se pierde la marca)
    await setPrefs(store, frank.id, { diasSinAvisos: [] });
    await revisar(lima("2026-12-20", "10:05"));
    expect(mails.map((m) => m.subject)).toEqual(["Se descarta hoy a las 12:00: pedido de ZETA", "Se descarta mañana a las 09:00: contacto de ROCA"]);
  });

  it("dryRun: dice qué haría y no marca", async () => {
    await pausar();
    const r = await revisarPausas(store, { now: lima("2026-12-17", "11:00"), env: ENV, whatsapp: sender, ultimoEntrante: async () => null, dryRun: true });
    expect(r.avisos).toEqual([{ userId: frank.id, ref: "1", canal: "plantilla", simulado: true }]);
    expect(await store.getPauseNotice(FRANK, "1", PAUSA.toISOString())).toBeNull();
    expect(mails).toHaveLength(0);
  });
});

describe("prórroga (una sola)", () => {
  it("Guardar 48 h más: vence 48 h después de ahora y tiene su propio aviso, ya sin el botón de prórroga; la segunda no se da", async () => {
    await pausar();
    const ultimo = lima("2026-12-17", "10:30");
    await revisar(lima("2026-12-17", "11:00"), { ultimo });
    const r = await prorrogarPausa(store, FRANK, { ref: "1" }, lima("2026-12-17", "11:05"));
    expect(r.ok).toBe(true);
    const [p] = pausedOf(await store.getPortalConversation(FRANK));
    expect(p.pausedAt).toBe(lima("2026-12-17", "11:05").toISOString());
    expect(p).toMatchObject({ prorrogado: true, pausadoPrimero: PAUSA.toISOString() });
    // vence el sábado 11:05: el viernes a las 11:00 faltan más de 24 h (nada); el sábado sale el aviso nuevo, una vez
    await revisar(lima("2026-12-18", "11:00"), { ultimo: lima("2026-12-18", "10:00") });
    expect(wa).toHaveLength(1);
    await revisar(lima("2026-12-19", "09:00"), { ultimo: lima("2026-12-19", "08:50") });
    await revisar(lima("2026-12-19", "09:30"), { ultimo: lima("2026-12-19", "08:50") });
    expect(wa).toHaveLength(2);
    expect(wa[1].body).toContain("Se descarta *hoy a las 11:05*");
    expect(wa[1].body).toContain("_Ya usaste la prórroga de 48 h._");
    expect(wa[1].buttons.map((b) => b.id)).toEqual(["continuar 1", "descartar 1"]);
    expect(await prorrogarPausa(store, FRANK, { ref: "1" }, lima("2026-12-19", "09:31"))).toMatchObject({ ok: false, motivo: "ya_usada" });
  });

  it("texto que el bot entiende", () => {
    expect(parseProrroga("prorrogar 2")).toEqual({ arg: "2" });
    expect(parseProrroga("Guardar 48 h más")).toEqual({ arg: "" });
    expect(parseProrroga("guardar 48h zbuss")).toEqual({ arg: "zbuss" });
    expect(parseProrroga("guardar 48 horas más 3")).toEqual({ arg: "3" });
    expect(parseProrroga("guardar 2")).toBeNull();
    expect(parseProrroga("continuar 2")).toBeNull();
  });
});

describe("en el bot (routePortal): botones del aviso y el disparo por mensaje entrante", () => {
  async function send(text: string, o: { from?: string; now?: Date; env?: Record<string, string | undefined>; button?: boolean } = {}) {
    const out: string[] = [];
    const deferred: (() => Promise<void>)[] = [];
    const others: { to: string; body: string }[] = [];
    const from = o.from ?? FRANK;
    const msg = o.button
      ? { id: `w${Math.random()}`, from, timestamp: "1", type: "interactive", interactiveType: "button_reply", interactiveId: `pt:${text}`, text, forwarded: false }
      : { id: `w${Math.random()}`, from, timestamp: "1", type: "text", text, forwarded: false };
    const handled = await routePortal({
      from,
      text,
      msg,
      store,
      now: o.now ?? lima("2026-12-17", "11:00"),
      env: { ...ENV, ...(o.env ?? {}) },
      reply: async (b) => void out.push(b),
      replyInteractive: async (m) => void out.push(`${m.body} ${m.type === "button" ? m.buttons.map((b) => `[${b.title}|${b.id}]`).join(" ") : ""}`),
      sendTextTo: async (to, body) => void others.push({ to, body }),
      defer: (fn) => void deferred.push(fn),
    });
    return { handled, out, deferred, others };
  }

  it("*Guardar 48 h más* (botón `prorrogar 1`): lo guarda y ofrece Continuar / Descartar; la segunda vez dice que ya se usó", async () => {
    await pausar();
    const a = await send("prorrogar 1", { button: true });
    expect(a.handled).toBe(true);
    expect(a.out.join("\n")).toContain("⏸ Lo guardo 48 h más: *pedido de ZBUSS* (falta fecha de entrega). Ahora se descarta *el sáb 19/12 a las 11:00*. Es la única prórroga.");
    expect(a.out.join("\n")).toContain("[Continuar|pt:continuar 1] [Descartar|pt:descartar 1]");
    const b = await send("guardar 48 h más", { now: lima("2026-12-17", "11:10") });
    expect(b.out.join("\n")).toContain("Ya usaste la prórroga de *pedido de ZBUSS*: se descarta *el sáb 19/12 a las 11:00*.");
    const c = await send("prorrogar 9");
    expect(c.out.join("\n")).toContain("No encuentro «9» en pausa. Tienes: *1.* pedido de ZBUSS");
  });

  it("*Descartar* del aviso (`descartar 1`) usa el descarte de siempre", async () => {
    await pausar();
    const a = await send("descartar 1", { button: true });
    expect(a.out.join("\n")).toContain("🗑 Descarté: pedido de ZBUSS. No guardé nada.");
    expect(pausedOf(await store.getPortalConversation(FRANK))).toEqual([]);
  });

  it("cada mensaje de un vendedor deja programada la revisión de todos (después de responder): Ana recibe su aviso; a lo más una vez por minuto", async () => {
    await pausar(ANA);
    const env = { PAUSA_VENCE_AL_MENSAJE: "1" };
    const a = await send("hola", { env, now: lima("2026-12-17", "11:00") });
    expect(a.deferred).toHaveLength(1);
    // Ana sin correo ni ventana conocida (en pruebas no se lee messages): queda para reintentar
    await a.deferred[0]();
    expect(a.others).toEqual([]);
    // Ana escribe: su ventana está abierta (es quien escribe) y le llega con botones
    const b = await send("hola", { from: ANA, env, now: lima("2026-12-17", "11:00") });
    expect(b.deferred).toHaveLength(0); // freno de un minuto
    const c = await send("hola", { from: ANA, env, now: lima("2026-12-17", "11:01") });
    expect(c.deferred).toHaveLength(1);
    await c.deferred[0]();
    expect(c.out.join("\n")).toContain("⏳ Quedó a medias: *pedido de ZBUSS* (falta fecha de entrega). Se descarta *mañana a las 10:00*. ¿Lo continúas? [Continuar|pt:continuar 1] [Guardar 48 h más|pt:prorrogar 1] [Descartar|pt:descartar 1]");
  });
});

describe("enlace del correo (/r/<token>)", () => {
  const env = ENV;
  const token = (p: PausedProcess, vence = lima("2026-12-20", "10:00")) => firmarEnlacePausa({ userId: frank.id, ref: p.ref, pausedAt: p.pausedAt, vence }, env);

  it("abrir no cambia nada; Guardar 48 h más una vez; repetirlo no prorroga de nuevo; Descartar lo saca (también con el enlace anterior a la prórroga)", async () => {
    const p = await pausar();
    const t = token(p);
    const now = lima("2026-12-17", "11:00");
    expect(await abrirEnlacePausa(store, t, { now, env })).toMatchObject({ kind: "abierto", label: "pedido de ZBUSS", cuando: "mañana a las 10:00", prorrogaUsada: false, chat: "https://wa.me/51999000111?text=continuar%201" });
    expect(pausedOf(await store.getPortalConversation(FRANK))[0].pausedAt).toBe(PAUSA.toISOString());
    expect(await confirmarEnlacePausa(store, t, "prorrogar", { now, env })).toMatchObject({ kind: "prorrogado", cuando: "el sáb 19/12 a las 11:00", yaUsada: false });
    expect(await confirmarEnlacePausa(store, t, "prorrogar", { now: lima("2026-12-17", "12:00"), env })).toMatchObject({ kind: "prorrogado", cuando: "el sáb 19/12 a las 11:00", yaUsada: true });
    expect(await abrirEnlacePausa(store, t, { now, env })).toMatchObject({ kind: "abierto", prorrogaUsada: true });
    expect(await confirmarEnlacePausa(store, t, "descartar", { now, env, log: () => undefined })).toMatchObject({ kind: "descartado", texto: "🗑 Descarté: pedido de ZBUSS. No guardé nada." });
    expect(pausedOf(await store.getPortalConversation(FRANK))).toEqual([]);
    expect(await confirmarEnlacePausa(store, t, "descartar", { now, env })).toEqual({ kind: "no_esta" });
  });

  it("un enlace de la Agenda no es de pausa (null: lo atiende la ruta de siempre); vencido y otro proceso con la misma referencia", async () => {
    const p = await pausar();
    const agenda = firmarEnlace({ u: frank.id, k: "na:1", a: "hecho", vence: lima("2026-12-30", "10:00") }, env);
    expect(await abrirEnlacePausa(store, agenda, { env })).toBeNull();
    expect(await abrirEnlacePausa(store, `${token(p).slice(0, -2)}xx`, { env })).toBeNull();
    expect(await abrirEnlacePausa(store, token(p, lima("2026-12-17", "10:00")), { now: lima("2026-12-17", "11:00"), env })).toEqual({ kind: "vencido" });
    const viejo = firmarEnlacePausa({ userId: frank.id, ref: "1", pausedAt: lima("2026-12-10", "10:00").toISOString(), vence: lima("2026-12-30", "10:00") }, env);
    expect(await confirmarEnlacePausa(store, viejo, "descartar", { now: lima("2026-12-17", "11:00"), env })).toEqual({ kind: "no_esta" });
    expect(pausedOf(await store.getPortalConversation(FRANK))).toHaveLength(1);
  });
});

describe("siempre visible: el resumen de la mañana dice «vence hoy»", () => {
  it("un proceso que vence hoy sale con *vence hoy* y la hora", async () => {
    await pausar(FRANK, lima("2026-12-16", "15:00"));
    const d = await buildDailyDigest(store, frank, lima("2026-12-18", "08:00"), { env });
    expect(d?.text).toContain("• pedido de ZBUSS (falta fecha de entrega) · *vence hoy* a las 15:00");
  });
});

const env = ENV;
