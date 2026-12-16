/**
 * Corrida S, parte 4 — correo programado de Resend como respaldo del aviso a la hora (mailer simulado: nunca un correo
 * real): programar al agendar con hora, PATCH al reprogramar, cancelar al completar/cancelar, nada con el teléfono
 * activo, y el disparador no repite lo que ya va programado.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { completeNextAction } from "../../agenda/complete";
import { atLimaHour } from "../../agenda/fechas";
import { posponer } from "../../agenda/reschedule";
import { scheduleNextAction } from "../../agenda/schedule";
import { cancelRowsForAppointment, followAppointmentMove } from "../../agenda/sync";
import { JsonPortalStore } from "../../store";
import type { PortalUser } from "../../store/types";
import { configureAvisosMailer, type AvisoEmail } from "../email";
import { registerPushChannel, type PushPayload } from "../notify";
import { correrDisparador } from "./core";
import { configureProgramados, esperarProgramados, reconciliarProgramados, sincronizarProgramado } from "./programados";

const lima = (day: string, hm: string) => atLimaHour(day, hm)!;
const DAY = "2026-12-16";
const at = (hm: string) => lima(DAY, hm);
const ENV = { RESEND_API_KEY: "re_prueba", EMAIL_FROM: "Agenda <agenda@ejemplo.pe>" };

let store: JsonPortalStore;
let frank: PortalUser;
let P: number;
let mails: (AvisoEmail & { from: string })[];
let cancels: string[];
let patches: { id: string; at: string }[];
let pushes: PushPayload[];
let patchOk: boolean;

const u = (x: PortalUser) => ({ id: x.id, nombre: x.nombre, rol: x.rol });

/** Un día laborable (no domingo: día sin avisos por defecto) a `dias` o más días de hoy (reloj real). */
function diaFuturo(dias: number): string {
  for (let d = dias; ; d++) {
    const day = new Date(Date.now() + d * 24 * 3600_000).toISOString().slice(0, 10);
    if (new Date(`${day}T15:00:00Z`).getUTCDay() !== 0) return day;
  }
}

beforeEach(async () => {
  store = JsonPortalStore.memory();
  frank = await store.upsertUser({ nombre: "Frank", whatsapp: "51900000001", rol: "vendedor", email: "frank@ejemplo.pe" });
  const { ids } = await store.upsertCompanies([{ ruc: "20100000001", razonSocial: "TRANSPORTES PRISMA SAC" }]);
  P = ids["20100000001"];
  await store.setOwner(P, frank.id);
  mails = [];
  cancels = [];
  patches = [];
  pushes = [];
  patchOk = true;
  configureAvisosMailer(
    async (m) => (mails.push(m), { sent: true, id: `re_${mails.length}` }),
    async (id) => (cancels.push(id), { ok: true }),
    async (id, when) => (patches.push({ id, at: when.toISOString() }), patchOk ? { ok: true } : { ok: false, error: "ya enviado" }),
  );
  registerPushChannel({ available: () => true, send: async (_s, _u, p) => (pushes.push(p), { delivered: 1 }) });
  configureProgramados(true);
});

afterEach(() => {
  configureProgramados(null);
  configureAvisosMailer(null);
  registerPushChannel(null);
});

/** Con reloj fijo: el gancho (que mira la hora real) queda apagado y cada prueba sincroniza con su `now`. */
async function llamar(hm: string, now = at("08:00")) {
  configureProgramados(false);
  const r = await scheduleNextAction(store, { companyId: P, tipo: "llamar", user: u(frank), dueAt: at(hm), conHora: true, origen: "agenda", now });
  configureProgramados(true);
  if (!r.ok) throw new Error(r.text);
  return r.action!;
}

const programados = async () => store.listReminderSends({ tipo: "tarea_con_hora", canal: "correo" });

describe("correo programado (sin teléfono activo)", () => {
  it("al agendar con hora: 'En 10 minutos: llamar a…' programado a la hora − 10 min, con providerId y actionId", async () => {
    // el gancho usa el reloj real: la tarea va lejos en el futuro
    const day = diaFuturo(3);
    const r = await scheduleNextAction(store, { companyId: P, tipo: "llamar", user: u(frank), dueAt: lima(day, "11:00"), conHora: true, origen: "agenda" });
    // sin RESEND_API_KEY en el entorno de la prueba el gancho usa el mailer simulado (configureAvisosMailer)
    await esperarProgramados();
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "frank@ejemplo.pe", subject: "En 10 minutos: llamar a TRANSPORTES PRISMA SAC" });
    expect(mails[0].scheduledAt?.toISOString()).toBe(new Date(lima(day, "11:00").getTime() - 10 * 60_000).toISOString());
    const [row] = await programados();
    expect(row).toMatchObject({ estado: "programado", providerId: "re_1", actionId: r.ok ? r.action!.id : -1 });
    expect(row.programadoPara?.toISOString()).toBe(mails[0].scheduledAt?.toISOString());
  });

  it("reprogramar (posponer): PATCH de la hora en Resend, mismo correo", async () => {
    const a = await llamar("15:00");
    expect((await sincronizarProgramado(store, a.id, { now: at("08:00"), env: ENV })).resultado).toBe("programado");
    await store.updateNextAction(a.id, { dueAt: at("16:00") });
    expect((await sincronizarProgramado(store, a.id, { now: at("08:05"), env: ENV })).resultado).toBe("reprogramado");
    expect(patches).toEqual([{ id: "re_1", at: at("15:50").toISOString() }]);
    expect(mails).toHaveLength(1);
    const [row] = await programados();
    expect(row.programadoPara?.toISOString()).toBe(at("15:50").toISOString());
    // sin cambios: nada
    expect((await sincronizarProgramado(store, a.id, { now: at("08:06"), env: ENV })).resultado).toBe("sin_cambio");
  });

  it("si Resend no acepta el PATCH: cancela ese y programa otro", async () => {
    const a = await llamar("15:00");
    await sincronizarProgramado(store, a.id, { now: at("08:00"), env: ENV });
    patchOk = false;
    await store.updateNextAction(a.id, { dueAt: at("16:00") });
    expect((await sincronizarProgramado(store, a.id, { now: at("08:05"), env: ENV })).resultado).toBe("programado");
    expect(cancels).toEqual(["re_1"]);
    expect(mails).toHaveLength(2);
    const rows = await programados();
    expect(rows.map((r) => r.estado).sort()).toEqual(["cancelado", "programado"]);
  });

  it("completar o cancelar la tarea cancela el correo programado", async () => {
    const a = await llamar("15:00");
    await sincronizarProgramado(store, a.id, { now: at("08:00"), env: ENV });
    await store.updateNextAction(a.id, { estado: "hecha", resultado: "contesto", doneAt: at("09:00") });
    expect((await sincronizarProgramado(store, a.id, { now: at("09:00"), env: ENV })).resultado).toBe("cancelado");
    expect(cancels).toEqual(["re_1"]);
    expect((await programados())[0].estado).toBe("cancelado");
  });

  it("con el teléfono activo no se programa correo (y si había uno, se cancela)", async () => {
    const a = await llamar("15:00");
    await sincronizarProgramado(store, a.id, { now: at("08:00"), env: ENV });
    await store.upsertPushSubscription({ userId: frank.id, endpoint: "https://fcm.googleapis.com/fcm/send/1", p256dh: "k", auth: "a" });
    expect((await sincronizarProgramado(store, a.id, { now: at("08:10"), env: ENV })).resultado).toBe("cancelado");
    expect(cancels).toEqual(["re_1"]);
  });

  it("sin hora, muy pronto o fuera de horario: no se programa", async () => {
    configureProgramados(false);
    const r = await scheduleNextAction(store, { companyId: P, tipo: "llamar", user: u(frank), dueAt: at("09:00"), conHora: false, origen: "agenda", now: at("08:00") });
    configureProgramados(true);
    expect((await sincronizarProgramado(store, r.ok ? r.action!.id : -1, { now: at("08:00"), env: ENV })).detalle).toBe("sin hora");
    const pronto = await llamar("08:11");
    expect((await sincronizarProgramado(store, pronto.id, { now: at("08:00"), env: ENV })).detalle).toBe("muy pronto (lo avisa el disparador)");
    const noche = await llamar("20:30");
    expect((await sincronizarProgramado(store, noche.id, { now: at("08:00"), env: ENV })).detalle).toBe("fuera de horario");
    expect(mails).toHaveLength(0);
  });

  it("el disparador no repite el aviso de una tarea que ya tiene su correo programado", async () => {
    const a = await llamar("15:00");
    await sincronizarProgramado(store, a.id, { now: at("08:00"), env: ENV });
    const r = await correrDisparador(store, { now: at("14:52"), env: ENV });
    expect(r.omitidos.programado).toBe(1);
    expect(mails).toHaveLength(1); // solo el programado
    expect(r.avisos).toHaveLength(0);
  });

  it("el repaso del disparador programa lo que faltó y cancela lo que ya no aplica", async () => {
    const a = await llamar("15:00");
    const b = await llamar("16:00"); // reemplaza a la de las 15:00 (un paso pendiente por empresa)
    expect((await store.getNextAction(a.id))?.estado).toBe("reemplazada");
    const r1 = await reconciliarProgramados(store, { now: at("08:00"), env: ENV });
    expect(r1.cambios).toEqual({ programado: 1 });
    expect(mails.map((m) => m.scheduledAt?.toISOString())).toEqual([at("15:50").toISOString()]);
    await store.updateNextAction(b.id, { estado: "cancelada" });
    const r2 = await reconciliarProgramados(store, { now: at("08:10"), env: ENV });
    expect(r2.cambios).toEqual({ cancelado: 1 });
  });
});

describe("ganchos del núcleo de la Agenda (reloj real, tareas en el futuro)", () => {
  const future = () => diaFuturo(2);

  it("agendar → programa; posponer → PATCH; completar → cancela", async () => {
    const day = future();
    const r = await scheduleNextAction(store, { companyId: P, tipo: "llamar", user: u(frank), dueAt: lima(day, "11:00"), conHora: true, origen: "agenda" });
    await esperarProgramados();
    expect(mails).toHaveLength(1);
    const id = r.ok ? r.action!.id : -1;
    await posponer(store, { actionId: id, user: u(frank), dueAt: lima(day, "12:00"), conHora: true });
    await esperarProgramados();
    expect(patches).toEqual([{ id: "re_1", at: new Date(lima(day, "12:00").getTime() - 10 * 60_000).toISOString() }]);
    await completeNextAction(store, { actionId: id, user: u(frank), resultado: "contesto" });
    await esperarProgramados();
    expect(cancels).toEqual(["re_1"]);
  });

  it("la cita movida por el bot mueve el correo; cancelada, lo cancela", async () => {
    const day = future();
    const r = await scheduleNextAction(store, { companyId: P, tipo: "visita", user: u(frank), dueAt: lima(day, "11:00"), conHora: true, origen: "agenda" });
    await esperarProgramados();
    expect(mails.map((m) => m.subject)).toEqual(["En 60 minutos: visitar a TRANSPORTES PRISMA SAC"]);
    const apptId = r.ok ? r.appointment!.id : -1;
    await followAppointmentMove(store, apptId, lima(day, "15:00"));
    await esperarProgramados();
    expect(patches.map((p) => p.at)).toEqual([lima(day, "14:00").toISOString()]);
    await cancelRowsForAppointment(store, apptId, { userId: frank.id, at: new Date() });
    await esperarProgramados();
    expect(cancels).toEqual(["re_1"]);
  });

  it("apagado (por defecto en las pruebas): los ganchos no hacen nada", async () => {
    configureProgramados(false);
    await scheduleNextAction(store, { companyId: P, tipo: "llamar", user: u(frank), dueAt: lima(future(), "11:00"), conHora: true, origen: "agenda" });
    await esperarProgramados();
    expect(mails).toHaveLength(0);
  });
});
