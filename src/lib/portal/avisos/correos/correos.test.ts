/**
 * Corrida S, parte "correos" — "Tu día" (8:00), "¿Cómo te fue hoy?" (18:00), el semanal del supervisor y el
 * administrador, `whatsappCorto` en el resumen de WhatsApp y la medición del Tablero. Store JSON en memoria, reloj fijo y
 * envío simulado (configureAvisosMailer): nunca sale un correo real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { atLimaHour } from "../../agenda/fechas";
import { loadAgenda } from "../../agenda/load";
import { __setPortalStoreForTests, JsonPortalStore } from "../../store";
import type { PortalUser } from "../../store/types";
import { DAILY_JOBS } from "../../notify/jobs";
import { runDailyDigest } from "../../notify/send";
import { FakeWhatsAppClient } from "../../../whatsapp/client";
import { configureAvisosMailer, type AvisoEmail } from "../email";
import { leerEnlace } from "../enlaces";
import { registerPushChannel, type PushPayload } from "../notify";
import { setAvisosGenerales, setPrefs } from "../prefs";
import { construirCierre, construirTuDia, contactosDeTareas, runCierre, runSemanal, runTuDia, preguntaDe } from ".";
import { medicionAvisos } from "./medicion";

const ENV = { PORTAL_SESSION_SECRET: "test-secret-0123456789abcdef", PORTAL_BASE_URL: "https://portal.example.pe" };
// miércoles 16/12/2026: 8:00 y 18:00 de Lima
const MANANA = new Date("2026-12-16T13:00:00Z");
const TARDE = new Date("2026-12-16T23:00:00Z");
const DOMINGO = new Date("2026-12-20T13:00:00Z");
// lunes 21/12/2026, 8:00 de Lima
const LUNES = new Date("2026-12-21T13:00:00Z");
const lima = (day: string, hm: string) => atLimaHour(day, hm)!;

let store: JsonPortalStore;
let frank: PortalUser;
let juan: PortalUser;
let tony: PortalUser;
let sinCorreo: PortalUser;
let mails: (AvisoEmail & { from: string })[];
let ids: Record<string, number>;
let na: Record<string, number>;

async function world() {
  store = JsonPortalStore.memory();
  frank = await store.upsertUser({ nombre: "Frank Rodríguez", whatsapp: "51900000001", rol: "vendedor", email: "frank@ejemplo.pe" });
  juan = await store.upsertUser({ nombre: "Juan Bustios", whatsapp: "51900000002", rol: "supervisor", email: "juan@ejemplo.pe" });
  tony = await store.upsertUser({ nombre: "Tony Admin", whatsapp: "51900000004", rol: "admin", email: "tony@ejemplo.pe" });
  sinCorreo = await store.upsertUser({ nombre: "Pedro Sin Correo", whatsapp: "51900000003", rol: "vendedor" });
  const r = await store.upsertCompanies([
    { ruc: "20100000001", razonSocial: "TRANSPORTES PRISMA SAC" },
    { ruc: "20100000002", razonSocial: "ZBUSS SAC" },
    { ruc: "20100000003", razonSocial: "CIVA SAC" },
    { ruc: "20100000004", razonSocial: "ANCRO SRL" },
    { ruc: "20100000005", razonSocial: "MOVIL BUS SAC" },
    { ruc: "20100000006", razonSocial: "NOCHE TOURS SAC" },
    { ruc: "20100000007", razonSocial: "SIN PASO EIRL" },
  ]);
  ids = { P: r.ids["20100000001"], Z: r.ids["20100000002"], C: r.ids["20100000003"], A: r.ids["20100000004"], M: r.ids["20100000005"], N: r.ids["20100000006"], S: r.ids["20100000007"] };
  for (const k of Object.keys(ids)) await store.setOwner(ids[k], frank.id);
  await store.addContact({ companyId: ids.P, nombre: "Carlos Pérez", telefono: "987654321" });
  await store.addContact({ companyId: ids.Z, nombre: "Rosa Díaz", telefono: "912345678" });
  const mk = async (companyId: number, tipo: Parameters<JsonPortalStore["createNextAction"]>[0]["tipo"], dueAt: Date, conHora: boolean, nota: string | null = null) =>
    (await store.createNextAction({ companyId, userId: frank.id, tipo, dueAt, conHora, nota, origen: "agenda", at: new Date("2026-12-10T15:00:00Z") })).action!.id;
  na = {
    llamarZ: await mk(ids.Z, "llamar", lima("2026-12-16", "10:00"), true, "Preguntar por la flota nueva"),
    visitaP: await mk(ids.P, "visita", lima("2026-12-16", "15:00"), true),
    cotizC: await mk(ids.C, "cotizacion", lima("2026-12-16", "09:00"), false),
    llamarA: await mk(ids.A, "llamar", lima("2026-12-14", "09:00"), false),
    // 22:00 del miércoles en Lima (03:00 UTC del jueves): es de HOY
    whatsN: await mk(ids.N, "whatsapp", new Date("2026-12-17T03:00:00Z"), true),
    // 01:00 del jueves en Lima: es de MAÑANA
    llamarM: await mk(ids.M, "llamar", new Date("2026-12-17T06:00:00Z"), true),
  };
}

const fakeMailer = () =>
  configureAvisosMailer(async (m) => {
    mails.push(m);
    return { sent: true, id: `re_${mails.length}` };
  });

beforeEach(async () => {
  mails = [];
  await world();
  fakeMailer();
});

afterEach(() => {
  configureAvisosMailer(null);
  registerPushChannel(null);
});

const visible = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
const tokensIn = (html: string) => [...html.matchAll(/https:\/\/portal\.example\.pe\/r\/([A-Za-z0-9_.-]+)/g)].map((m) => leerEnlace(m[1], MANANA, ENV));

describe("Tu día (correo de la mañana)", () => {
  it("asunto con números; atrasadas primero con sus días; hoy por tipo y por hora (Lima); mañana en una línea; botones de un toque", async () => {
    const agenda = await loadAgenda(store, frank, { now: MANANA, sugerencias: false });
    const c = construirTuDia({ user: frank, agenda, now: MANANA, env: ENV, horas: 72, contactos: await contactosDeTareas(store, agenda.pendientes) })!;
    expect(c).not.toBeNull();
    // corrida U (teléfono real, 19/12): "Tu día: 1 atrasada" como título y "1 atrasada." al empezar el texto se repetían;
    // ahora el título une todo con comas y el texto dice la primera tarea concreta con su hora
    expect(c.subject).toBe("Tu día: 1 llamada, 1 WhatsApp, 1 visita, 1 tarea, 1 atrasada");
    const t = visible(c.html);
    // atrasadas primero, con cuántos días
    expect(t.indexOf("Atrasadas")).toBeGreaterThan(-1);
    expect(t.indexOf("ANCRO")).toBeLessThan(t.indexOf("ZBUSS"));
    expect(t).toMatch(/ANCRO SRL.*hace 2 días/);
    // hoy: Llamadas, WhatsApp, Visitas, Tareas; horas de Lima
    expect(t.indexOf("Llamadas")).toBeLessThan(t.indexOf("Visitas"));
    expect(t.indexOf("Visitas")).toBeLessThan(t.indexOf("Tareas"));
    expect(t).toMatch(/ZBUSS SAC.*Llamar.*10:00/);
    expect(t).toContain("Preguntar por la flota nueva");
    expect(t).toMatch(/NOCHE TOURS SAC.*22:00/);
    expect(t).toMatch(/TRANSPORTES PRISMA SAC.*Visita.*15:00/);
    expect(t).toMatch(/CIVA SAC.*Enviar cotización/);
    // persona y teléfono (la visita usa el contacto de la empresa)
    expect(t).toContain("Rosa Díaz");
    expect(t).toContain("+51 912 345 678");
    expect(t).toContain("Carlos Pérez");
    expect(t).toContain("+51 987 654 321");
    expect(c.html).toContain('href="tel:+51912345678"');
    // mañana: una línea (la de la 01:00 del jueves de Lima)
    expect(t).toMatch(/Mañana: 1 llamada/);
    expect(t).not.toMatch(/MOVIL BUS/);
    // botones por tipo
    expect(t).toMatch(/TRANSPORTES PRISMA SAC.*Sí, fui.*No fui.*Reprogramar/);
    expect(t).toMatch(/ZBUSS SAC.*Hecho.*No contestó \/ sin respuesta.*Mañana/);
    expect(t).toMatch(/CIVA SAC.*Hecha.*Mañana/);
    const links = tokensIn(c.html);
    expect(links.length).toBeGreaterThanOrEqual(13);
    for (const l of links) expect(l).toMatchObject({ ok: true, payload: { u: frank.id } });
    const visita = links.filter((l) => l.ok && l.payload.k === `na:${na.visitaP}`).map((l) => (l.ok ? l.payload.a : null));
    expect(visita).toEqual(["fui", "no_fui", "reprogramar"]);
    // vencen a las 72 h
    const first = links[0];
    expect(first.ok && first.payload.e * 1000).toBe(MANANA.getTime() + 72 * 3600_000);
    // Abrir mi Agenda; nada de costos; liviano y legible en el teléfono
    expect(c.html).toMatch(/<a [^>]*href="https:\/\/portal\.example\.pe\/portal\/agenda"[^>]*>Abrir mi Agenda<\/a>/);
    expect(c.html).not.toMatch(/S\/|US\$|costo|margen/i);
    expect(c.html).not.toMatch(/<img/);
    expect(c.html).toContain("max-width:600px");
    expect(c.html).toContain('name="viewport"');
    // texto plano equivalente
    expect(c.text).toContain("ATRASADAS");
    expect(c.text).toMatch(/ZBUSS SAC/);
    expect(c.text).toContain("Sí, fui: https://portal.example.pe/r/");
    expect(c.text).toContain("Abrir mi Agenda: https://portal.example.pe/portal/agenda");
    // push corto
    expect(c.push.title).toBe(c.subject);
    expect(c.push.body).toBe("Llamar a ZBUSS a las 10:00 (hora de Lima) · y 4 más");
    expect(c.push.body).not.toMatch(/atrasada/);
    expect(c.push.url).toBe("/portal/agenda");
    expect(c.taskKeys).toContain(`na:${na.llamarA}`);
    expect(c.taskKeys).not.toContain(`na:${na.llamarM}`);
  });

  it("una tarea sin hora no muestra hora; con nada pendiente ni atrasado no hay correo", async () => {
    const agenda = await loadAgenda(store, frank, { now: MANANA, sugerencias: false });
    const c = construirTuDia({ user: frank, agenda, now: MANANA, env: ENV, horas: 72 })!;
    expect(visible(c.html)).toMatch(/CIVA SAC Enviar cotización · sin hora/);
    const vacia = await loadAgenda(store, juan, { now: MANANA, sugerencias: false });
    expect(construirTuDia({ user: juan, agenda: vacia, now: MANANA, env: ENV, horas: 72 })).toBeNull();
  });

  it("solo atrasadas: el texto del teléfono dice la primera con desde cuándo (y su hora si la tenía), sin repetir el número", async () => {
    for (const id of [na.llamarZ, na.visitaP, na.cotizC, na.whatsN]) await store.updateNextAction(id, { estado: "cancelada" });
    const z = (await store.createNextAction({ companyId: ids.Z, userId: frank.id, tipo: "llamar", dueAt: lima("2026-12-15", "15:35"), conHora: true, nota: null, origen: "agenda", at: new Date("2026-12-10T15:00:00Z") })).action!.id;
    const agenda = await loadAgenda(store, frank, { now: MANANA, sugerencias: false });
    const c = construirTuDia({ user: frank, agenda, now: MANANA, env: ENV, horas: 72 })!;
    expect(c.push.title).toBe("Tu día: 2 atrasadas");
    expect(c.push.body).toMatch(/^Llamar a (ANCRO|ZBUSS) \(atrasada /);
    expect(c.push.body).toMatch(/ · y 1 más$/);
    expect(c.push.body).not.toMatch(/^2 atrasadas/);
    expect(z).toBeGreaterThan(0);
  });

  it("runTuDia: un correo por vendedor con algo; nada al que no tiene; una sola vez por día (idempotente)", async () => {
    const r = await runTuDia({ store, now: MANANA, dryRun: false, env: ENV, log: () => undefined });
    expect(mails.map((m) => m.to)).toEqual(["frank@ejemplo.pe"]);
    expect(mails[0].subject).toMatch(/^Tu día: /);
    expect(r.enviados).toBe(1);
    expect(r.resultados.find((x) => x.userId === juan.id)?.status).toBe("sin_nada");
    const [log] = await store.listReminderSends({ userId: frank.id });
    expect(log).toMatchObject({ tipo: "tu_dia", canal: "correo", dia: "2026-12-16", dedupeKey: `tu_dia:${frank.id}:2026-12-16:correo` });
    expect(log.taskKeys).toContain(`na:${na.visitaP}`);
    await runTuDia({ store, now: new Date(MANANA.getTime() + 30 * 60_000), dryRun: false, env: ENV, log: () => undefined });
    expect(mails).toHaveLength(1);
  });

  it("dryRun: dice qué mandaría sin enviar ni registrar", async () => {
    const r = await runTuDia({ store, now: MANANA, dryRun: true, env: ENV, log: () => undefined });
    expect(mails).toHaveLength(0);
    expect(await store.listReminderSends({})).toHaveLength(0);
    expect(r.resultados.find((x) => x.userId === frank.id)).toMatchObject({ status: "simulado", asunto: expect.stringMatching(/^Tu día/) });
  });

  it("preferencias: correo de la mañana apagado, domingo, interruptor general", async () => {
    await setPrefs(store, frank.id, { correoManana: false });
    await runTuDia({ store, now: MANANA, dryRun: false, env: ENV, log: () => undefined });
    expect(mails).toHaveLength(0);
    await setPrefs(store, frank.id, { correoManana: true });
    const dom = await runTuDia({ store, now: DOMINGO, dryRun: false, env: ENV, log: () => undefined });
    expect(mails).toHaveLength(0);
    expect(dom.resultados.find((x) => x.userId === frank.id)?.status).toBe("dia_sin_avisos");
    await setAvisosGenerales(store, { activo: false }, tony.id);
    expect(await runTuDia({ store, now: MANANA, dryRun: false, env: ENV, log: () => undefined })).toMatchObject({ apagado: true, enviados: 0 });
    expect(mails).toHaveLength(0);
  });

  it("con el teléfono activo va por push (versión corta), no por correo", async () => {
    const pushes: PushPayload[] = [];
    registerPushChannel({ available: () => true, send: async (_s, _u, p) => (pushes.push(p), { delivered: 1 }) });
    await store.upsertPushSubscription({ userId: frank.id, endpoint: "https://push.example/1", p256dh: "k", auth: "a" });
    await runTuDia({ store, now: MANANA, dryRun: false, env: ENV, log: () => undefined });
    expect(mails).toHaveLength(0);
    expect(pushes).toHaveLength(1);
    expect(pushes[0].title).toMatch(/^Tu día: /);
    expect(pushes[0].body.length).toBeLessThanOrEqual(160);
  });
});

describe("¿Cómo te fue hoy? (correo de cierre)", () => {
  it("pregunta solo por lo de hoy que quedó sin registrar (y cuya hora ya pasó), con botones", async () => {
    await store.updateNextAction(na.llamarZ, { estado: "hecha", resultado: "contesto", doneAt: lima("2026-12-16", "10:20"), doneBy: frank.id });
    const agenda = await loadAgenda(store, frank, { now: TARDE, sugerencias: false });
    const c = construirCierre({ user: frank, agenda, now: TARDE, env: ENV, horas: 72, cierreSiTodoHecho: false })!;
    expect(c.subject).toBe("¿Cómo te fue hoy? 2 sin registrar");
    const t = visible(c.html);
    expect(t).toContain("¿Fuiste a visitar a TRANSPORTES PRISMA?");
    expect(t).toContain("¿Enviaste la cotización a CIVA?");
    expect(t).not.toContain("ZBUSS"); // ya registrada
    expect(t).not.toContain("ANCRO"); // atrasada de otro día: no es "de hoy"
    expect(t).not.toContain("NOCHE TOURS"); // 22:00: todavía no es hora
    expect(t).toMatch(/TRANSPORTES PRISMA.*Sí, fui.*No fui.*Reprogramar/);
    expect(c.text).toContain("¿Fuiste a visitar a TRANSPORTES PRISMA?");
    expect(c.push.title).toBe("¿Cómo te fue hoy?");
    expect(c.push.body).toContain("¿Fuiste a visitar a TRANSPORTES PRISMA?");
  });

  it("preguntas directas por tipo", () => {
    const q = (tipo: string) => preguntaDe({ tipo, titulo: "Tarea", nota: "revisar contrato" } as never, "PRISMA");
    expect(q("visita")).toBe("¿Fuiste a visitar a PRISMA?");
    expect(q("llamar")).toBe("¿Llamaste a PRISMA?");
    expect(q("whatsapp")).toBe("¿Le escribiste por WhatsApp a PRISMA?");
    expect(q("correo")).toBe("¿Le enviaste el correo a PRISMA?");
    expect(q("cotizacion")).toBe("¿Enviaste la cotización a PRISMA?");
    expect(q("seguimiento_cotizacion")).toBe("¿Hiciste el seguimiento de la cotización a PRISMA?");
    expect(q("pedido")).toBe("¿Registraste el pedido de PRISMA?");
    expect(q("libre")).toBe("¿Hiciste «revisar contrato» (PRISMA)?");
  });

  it("si registró todo: no se envía; con cierreSiTodoHecho, una línea con lo hecho", async () => {
    for (const id of [na.llamarZ, na.visitaP, na.cotizC]) await store.updateNextAction(id, { estado: "hecha", doneAt: lima("2026-12-16", "16:00"), doneBy: frank.id });
    const agenda = await loadAgenda(store, frank, { now: TARDE, sugerencias: false });
    expect(construirCierre({ user: frank, agenda, now: TARDE, env: ENV, horas: 72, cierreSiTodoHecho: false })).toBeNull();
    const c = construirCierre({ user: frank, agenda, now: TARDE, env: ENV, horas: 72, cierreSiTodoHecho: true })!;
    expect(c.subject).toBe("Tu día: 3 registradas");
    expect(visible(c.html)).toContain("Hoy registraste 3: 1 llamada, 1 visita y 1 tarea.");
    // por runCierre, respetando la preferencia
    await runCierre({ store, now: TARDE, dryRun: false, env: ENV, log: () => undefined });
    expect(mails).toHaveLength(0);
    await setPrefs(store, frank.id, { cierreSiTodoHecho: true });
    await runCierre({ store, now: TARDE, dryRun: false, env: ENV, log: () => undefined });
    expect(mails.map((m) => m.subject)).toEqual(["Tu día: 3 registradas"]);
  });

  it("tope diario: con tope 1, después de Tu día el cierre no sale; apagado en preferencias tampoco", async () => {
    await setAvisosGenerales(store, { topeCorreosDia: 1 }, tony.id);
    await runTuDia({ store, now: MANANA, dryRun: false, env: ENV, log: () => undefined });
    const r = await runCierre({ store, now: TARDE, dryRun: false, env: ENV, log: () => undefined });
    expect(mails).toHaveLength(1);
    expect(r.resultados.find((x) => x.userId === frank.id)?.status).toBe("tope");
    await setAvisosGenerales(store, { topeCorreosDia: 2 }, tony.id);
    await setPrefs(store, frank.id, { correoCierre: false });
    await runCierre({ store, now: TARDE, dryRun: false, env: ENV, log: () => undefined });
    expect(mails).toHaveLength(1);
    await setPrefs(store, frank.id, { correoCierre: true });
    await runCierre({ store, now: TARDE, dryRun: false, env: ENV, log: () => undefined });
    expect(mails.map((m) => m.subject)).toEqual([expect.stringMatching(/^Tu día/), "¿Cómo te fue hoy? 3 sin registrar"]);
  });

  it("respetarHora (disparador cada 5 min): antes de horaCierre no envía; desde esa hora sí", async () => {
    await setAvisosGenerales(store, { horaCierre: "19:00" }, tony.id);
    const antes = await runCierre({ store, now: TARDE, dryRun: false, env: ENV, log: () => undefined, respetarHora: true });
    expect(antes).toMatchObject({ antesDeHora: true });
    expect(mails).toHaveLength(0);
    await runCierre({ store, now: new Date(TARDE.getTime() + 61 * 60_000), dryRun: false, env: ENV, log: () => undefined, respetarHora: true });
    expect(mails).toHaveLength(1);
    // las corridas siguientes de la noche no vuelven a armar la Agenda de quien ya recibió su cierre (cada 5 min hasta medianoche)
    const lecturas = { n: 0 };
    const orig = store.listNextActions.bind(store);
    // (los que no tenían nada a la hora del cierre sí se vuelven a mirar: pueden haber quedado tareas sin registrar)
    store.listNextActions = (async (...a: Parameters<typeof orig>) => {
      if (a[0]?.userId === frank.id) lecturas.n++;
      return orig(...a);
    }) as typeof store.listNextActions;
    const luego = await runCierre({ store, now: new Date(TARDE.getTime() + 66 * 60_000), dryRun: false, env: ENV, log: () => undefined, respetarHora: true });
    expect(lecturas.n).toBe(0);
    expect(luego.resultados.find((r) => r.userId === frank.id)?.status).toBe("ya_enviado");
    expect(mails).toHaveLength(1);
  });
});

describe("semanal (supervisor y administrador)", () => {
  async function semana() {
    // la semana pasada: una llamada hecha, una visita no realizada; una llamada atrasada 7 días
    await store.updateNextAction(na.llamarZ, { estado: "hecha", resultado: "contesto", doneAt: lima("2026-12-18", "11:00"), doneBy: frank.id });
    await store.updateNextAction(na.visitaP, { estado: "no_realizada", motivo: "cliente_cancelo", doneAt: lima("2026-12-17", "15:30"), doneBy: frank.id });
  }

  it("lunes: a supervisor y administrador, por vendedor, con las atrasadas de más de N días resaltadas y enlace al Tablero", async () => {
    await semana();
    const r = await runSemanal({ store, now: LUNES, dryRun: false, env: ENV, log: () => undefined });
    expect(mails.map((m) => m.to).sort()).toEqual(["juan@ejemplo.pe", "tony@ejemplo.pe"]);
    expect(r.enviados).toBe(2);
    const m = mails[0];
    expect(m.subject).toMatch(/^Semana del equipo: /);
    const t = visible(m.html);
    expect(t).toContain("Frank Rodríguez");
    expect(t).toMatch(/Hechas\s*1/);
    expect(t).toMatch(/Visitas no realizadas\s*1/);
    expect(t).toMatch(/Atrasadas\s*\d/);
    expect(t).toMatch(/Sin próximo paso\s*\d/);
    // ANCRO: atrasada desde el 14 (7 días > 5): resaltada
    expect(t).toMatch(/Más de 5 días de atraso.*ANCRO SRL.*7 días/);
    expect(m.html).toContain("https://portal.example.pe/portal/tablero");
    expect(m.text).toContain("ANCRO SRL");
    expect(m.html).not.toMatch(/S\/|US\$|costo|margen/i);
    // a los vendedores no
    expect(mails.map((x) => x.to)).not.toContain("frank@ejemplo.pe");
  });

  it("no sale otro día que no sea lunes, ni sin actividad", async () => {
    await semana();
    expect(await runSemanal({ store, now: MANANA, dryRun: false, env: ENV, log: () => undefined })).toMatchObject({ noEsLunes: true });
    expect(mails).toHaveLength(0);
    const vacio = JsonPortalStore.memory();
    await vacio.upsertUser({ nombre: "Juan", whatsapp: "51900000002", rol: "supervisor", email: "juan@ejemplo.pe" });
    await vacio.upsertUser({ nombre: "Frank", whatsapp: "51900000001", rol: "vendedor", email: "frank@ejemplo.pe" });
    expect(await runSemanal({ store: vacio, now: LUNES, dryRun: false, env: ENV, log: () => undefined })).toMatchObject({ sinActividad: true, enviados: 0 });
    expect(mails).toHaveLength(0);
  });

  it("apagado en los valores generales (semanal: false)", async () => {
    await semana();
    await setAvisosGenerales(store, { semanal: false }, tony.id);
    await runSemanal({ store, now: LUNES, dryRun: false, env: ENV, log: () => undefined });
    expect(mails).toHaveLength(0);
  });
});

describe("cron diario y de cierre", () => {
  it("Tu día va antes del resumen de WhatsApp (whatsappCorto lo necesita) y el semanal está en la lista", () => {
    const names = DAILY_JOBS.map((j) => j.name);
    expect(names.indexOf("tu_dia")).toBeGreaterThan(-1);
    expect(names.indexOf("tu_dia")).toBeLessThan(names.indexOf("resumen"));
    expect(names).toContain("semanal");
  });

  it("vercel.json: segunda tarea diaria a las 18:00 de Lima", async () => {
    const fs = await import("node:fs");
    const v = JSON.parse(fs.readFileSync("vercel.json", "utf8")) as { crons: { path: string; schedule: string }[] };
    expect(v.crons).toContainEqual({ path: "/api/cron/daily", schedule: "0 13 * * *" });
    expect(v.crons).toContainEqual({ path: "/api/cron/cierre", schedule: "0 23 * * *" });
  });

  describe("GET /api/cron/cierre", () => {
    const saved: Record<string, string | undefined> = {};
    beforeEach(() => {
      for (const k of ["CRON_SECRET", "PORTAL_BASE_URL", "PORTAL_SESSION_SECRET"]) saved[k] = process.env[k];
      Object.assign(process.env, ENV);
      __setPortalStoreForTests(store);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(TARDE);
    });
    afterEach(() => {
      vi.useRealTimers();
      __setPortalStoreForTests(null);
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
    const call = async (auth?: string, q = "") => {
      const { GET } = await import("../../../../app/api/cron/cierre/route");
      return GET(new Request(`http://localhost/api/cron/cierre${q}`, { headers: auth ? { authorization: auth } : {} }));
    };
    it("sin secreto 500, secreto malo 401; ?dry=1 dice qué mandaría; sin dry envía", async () => {
      delete process.env.CRON_SECRET;
      expect((await call("Bearer x")).status).toBe(500);
      process.env.CRON_SECRET = "s3cret";
      expect((await call("Bearer otro")).status).toBe(401);
      const dry = await call("Bearer s3cret", "?dry=1");
      expect(dry.status).toBe(200);
      const body = await dry.json();
      expect(body).toMatchObject({ ok: true, dryRun: true });
      expect(body.cierre.resultados.find((r: { userId: number }) => r.userId === frank.id)).toMatchObject({ status: "simulado" });
      expect(mails).toHaveLength(0);
      expect((await call("Bearer s3cret")).status).toBe(200);
      expect(mails.map((m) => m.to)).toEqual(["frank@ejemplo.pe"]);
    });
  });
});

describe("whatsappCorto: el resumen de WhatsApp se abrevia si ya le llegó Tu día por correo", () => {
  it("con la preferencia y el correo enviado hoy: una línea con el enlace; sin el correo, el resumen de siempre", async () => {
    const client = new FakeWhatsAppClient();
    await setPrefs(store, frank.id, { whatsappCorto: true });
    await runDailyDigest({ store, client, now: MANANA, env: ENV, businessDays: 3, holidays: [] });
    const largo = client.sent.find((m) => m.to === frank.whatsapp);
    expect(largo?.body).toContain("Buenos días, Frank");
    expect(largo?.body?.split("\n").length).toBeGreaterThan(2);

    const otro = new FakeWhatsAppClient();
    await runTuDia({ store, now: MANANA, dryRun: false, env: ENV, log: () => undefined });
    await runDailyDigest({ store, client: otro, now: MANANA, env: ENV, businessDays: 3, holidays: [], force: true });
    const corto = otro.sent.find((m) => m.to === frank.whatsapp)?.body ?? "";
    expect(corto.split("\n")).toHaveLength(1);
    expect(corto).toContain("https://portal.example.pe/portal/agenda");
    expect(corto).toContain("correo");
  });

  it("sin la preferencia, aunque haya recibido el correo, el resumen no cambia", async () => {
    await runTuDia({ store, now: MANANA, dryRun: false, env: ENV, log: () => undefined });
    const client = new FakeWhatsAppClient();
    await runDailyDigest({ store, client, now: MANANA, env: ENV, businessDays: 3, holidays: [] });
    expect(client.sent.find((m) => m.to === frank.whatsapp)?.body?.split("\n").length).toBeGreaterThan(2);
  });
});

describe("medición (Tablero)", () => {
  it("enviados, resueltos desde el correo y antes/después de activar (atrasadas y visitas sin registrar por semana)", () => {
    const now = new Date("2026-12-16T15:00:00Z");
    const d = (s: string) => new Date(`${s}T15:00:00Z`);
    const base = { companyId: 1, opportunityId: null, contactId: null, esPaso: true, conHora: false, nota: null, origen: "agenda", origenRef: null, appointmentId: null, resultado: null, motivo: null, intento: 1, doneBy: null, createdBy: null, createdAt: d("2026-10-01"), updatedAt: d("2026-10-01"), reemplazadaPor: null, userId: 1 } as const;
    const actions = [
      // antes de activar (semanas de noviembre): dos atrasadas (una hecha tarde, otra pendiente aún)
      { ...base, id: 1, tipo: "llamar" as const, dueAt: d("2026-11-10"), estado: "hecha" as const, doneAt: d("2026-11-12") },
      { ...base, id: 2, tipo: "llamar" as const, dueAt: d("2026-11-17"), estado: "pendiente" as const, doneAt: null },
      // después: una a tiempo
      { ...base, id: 3, tipo: "llamar" as const, dueAt: d("2026-12-09"), estado: "hecha" as const, doneAt: d("2026-12-09") },
    ];
    const sends = [
      { id: 1, userId: 1, tipo: "tu_dia", canal: "correo" as const, dedupeKey: "a", dia: "2026-12-01", taskKeys: ["na:3"], actionId: null, asunto: null, estado: "enviado" as const, providerId: null, programadoPara: null, error: null, createdAt: d("2026-12-01") },
      { id: 2, userId: 1, tipo: "cierre", canal: "correo" as const, dedupeKey: "b", dia: "2026-12-09", taskKeys: [], actionId: null, asunto: null, estado: "enviado" as const, providerId: null, programadoPara: null, error: null, createdAt: d("2026-12-09") },
      // invitación de calendario: va a la misma tabla pero no es un recordatorio (ni marca la activación)
      { id: 4, userId: 1, tipo: "calendario", canal: "correo" as const, dedupeKey: "cal", dia: "2026-11-20", taskKeys: [], actionId: null, asunto: null, estado: "enviado" as const, providerId: null, programadoPara: null, error: null, createdAt: d("2026-11-20") },
      { id: 3, userId: 1, tipo: "cierre", canal: "correo" as const, dedupeKey: "c", dia: "2026-12-10", taskKeys: [], actionId: null, asunto: null, estado: "error" as const, providerId: null, programadoPara: null, error: "x", createdAt: d("2026-12-10") },
    ];
    const uses = [
      { jti: "j", userId: 1, taskKey: "na:3", accion: "hecho", resultado: "Hecho", usedAt: d("2026-12-09") },
      // el siguiente paso ofrecido después de resolver no es otra tarea resuelta
      { jti: "j~s", userId: 1, taskKey: "na:3", accion: "siguiente", resultado: "Llamar en 7 días", usedAt: d("2026-12-09") },
    ];
    const m = medicionAvisos({ now, semanas: 8, sends, uses, actions: actions as never, appointments: [], activities: [] });
    expect(m.enviados).toBe(2);
    expect(m.porTipo).toEqual({ tu_dia: 1, cierre: 1 });
    expect(m.resueltosDesdeCorreo).toBe(1);
    expect(m.activadoDesde).toBe("2026-12-01");
    expect(m.antes.atrasadas).toBeGreaterThan(m.despues!.atrasadas);
    expect(m.tendencia.length).toBe(8);
    expect(m.tendencia.some((w) => w.activo)).toBe(true);
  });

  it("sin envíos: sin fecha de activación ni comparación", () => {
    const m = medicionAvisos({ now: new Date("2026-12-16T15:00:00Z"), semanas: 8, sends: [], uses: [], actions: [], appointments: [], activities: [] });
    expect(m).toMatchObject({ enviados: 0, resueltosDesdeCorreo: 0, activadoDesde: null, despues: null });
  });
});

describe("usuarios sin correo", () => {
  it("se listan los activos sin correo (solo les llega el resumen por WhatsApp)", async () => {
    const { usuariosSinCorreo } = await import(".");
    expect((await usuariosSinCorreo(store)).map((u) => u.nombre)).toEqual([sinCorreo.nombre]);
  });
});
