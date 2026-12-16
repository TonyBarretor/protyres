/**
 * Corrida S, parte 3 — calendario: el archivo iCalendar de la suscripción (contenido y validez), la dirección privada
 * (token, regenerar, cerrar portal), la ruta (404 sin detalle, caché, límite de intentos), el aislamiento entre usuarios
 * y las invitaciones por correo de llamadas y tareas con hora (crear, reprogramar, cancelar, sin duplicados, excluyentes
 * con la suscripción). Store JSON en memoria, reloj fijo y envío simulado (nunca sale un correo).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JsonPortalStore } from "../../store/json-portal-store";
import type { PortalStore, PortalUser } from "../../store/types";
import { parseIcsLines } from "../../bot/ics";
import { configureCalendarMailer, type CalendarInviteMail } from "../../calendar/mail";
import { atLimaHour } from "../../agenda/fechas";
import { scheduleFromText, scheduleNextAction } from "../../agenda/schedule";
import { completeNextAction } from "../../agenda/complete";
import { posponer, reprogramarVisita } from "../../agenda/reschedule";
import { revokeAccess, sha256 } from "../../auth/tokens";
import { loadPortalConfig } from "../../config";
import { routePortal } from "../../bot";
import { setPrefs } from "../prefs";
import { buildFeedIcs } from "./ics-feed";
import { feedIcsDe, handleCalendarFeed, VENTANA_ADELANTE_DIAS } from "./feed";
import { feedTokenDe, feedUrls, regenerarFeed } from "./token";
import { INVITE_CANCEL_TIPO, INVITE_TIPO, syncTaskInvites } from "./invitaciones";
import { citaUid } from "./eventos";

const SECRET = "test-secret-0123456789abcdef";
const env = { PORTAL_SESSION_SECRET: SECRET, PORTAL_BASE_URL: "https://portal.example.pe" };
// miércoles 16/12/2026, 10:00 de Lima
const NOW = new Date("2026-12-16T15:00:00Z");
const lima = (day: string, hm: string) => atLimaHour(day, hm)!;
const u = (x: PortalUser) => ({ id: x.id, nombre: x.nombre, rol: x.rol });

async function world() {
  const store = JsonPortalStore.memory();
  const frank = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor", email: "frank@example.pe" });
  const ana = await store.upsertUser({ nombre: "Ana Prueba", whatsapp: "51900000003", rol: "vendedor", email: "ana@example.pe" });
  const { ids } = await store.upsertCompanies([
    { ruc: "20100000001", razonSocial: "TRANSPORTES PRISMA SAC" },
    { ruc: "20100000002", razonSocial: "ZBUSS S.A.C." },
    { ruc: "20100000004", razonSocial: "CIVA SECRETA SAC" },
  ]);
  const P = ids["20100000001"];
  const Z = ids["20100000002"];
  const C = ids["20100000004"];
  await store.setOwner(P, frank.id);
  await store.setOwner(Z, frank.id);
  await store.setOwner(C, ana.id);
  await store.addContact({ companyId: Z, nombre: "Carlos Díaz", cargo: "Jefe de flota", telefono: "987654321", email: null, createdBy: frank.id });
  await store.addPlace({ companyId: Z, tipo: "base", nombre: "Base Lurín", direccion: "Av. Industrial 123", distrito: "Lurín", origen: "escrito", esCentro: true, createdBy: frank.id });
  return { store, frank, ana, P, Z, C };
}

type Line = { name: string; params: Record<string, string>; value: string };
function events(ics: string): Line[][] {
  const lines = parseIcsLines(ics);
  const out: Line[][] = [];
  let cur: Line[] | null = null;
  for (const l of lines) {
    if (l.name === "BEGIN" && l.value === "VEVENT") cur = [];
    else if (l.name === "END" && l.value === "VEVENT") {
      out.push(cur!);
      cur = null;
    } else if (cur) cur.push(l);
  }
  return out;
}
const prop = (ev: Line[], n: string) => ev.find((l) => l.name === n);
const bySummary = (ics: string, s: string) => events(ics).find((e) => prop(e, "SUMMARY")?.value === s);

/** Validez estructural (no hay un analizador de iCalendar en node_modules): CRLF, 75 octetos, BEGIN/END, obligatorios. */
function expectValidIcs(ics: string) {
  expect(ics.endsWith("\r\n")).toBe(true);
  expect(ics.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/); // ningún salto suelto
  for (const raw of ics.split("\r\n").slice(0, -1)) expect(Buffer.byteLength(raw, "utf8"), raw).toBeLessThanOrEqual(75);
  const lines = parseIcsLines(ics);
  expect(lines[0]).toMatchObject({ name: "BEGIN", value: "VCALENDAR" });
  expect(lines.at(-1)).toMatchObject({ name: "END", value: "VCALENDAR" });
  const stack: string[] = [];
  for (const l of lines) {
    expect(l.name).toMatch(/^[A-Z][A-Z0-9-]*$/);
    if (l.name === "BEGIN") stack.push(l.value);
    if (l.name === "END") expect(stack.pop()).toBe(l.value);
  }
  expect(stack).toEqual([]);
  for (const n of ["VERSION", "PRODID"]) expect(lines.filter((l) => l.name === n)).toHaveLength(1);
  const uids = new Set<string>();
  for (const ev of events(ics)) {
    for (const n of ["UID", "DTSTAMP", "DTSTART", "DTEND", "SUMMARY"]) expect(prop(ev, n), n).toBeTruthy();
    expect(uids.has(prop(ev, "UID")!.value)).toBe(false);
    uids.add(prop(ev, "UID")!.value);
    const start = prop(ev, "DTSTART")!;
    if (start.params.VALUE === "DATE") expect(start.value).toMatch(/^\d{8}$/);
    else {
      expect(start.params.TZID).toBe("America/Lima");
      expect(start.value).toMatch(/^\d{8}T\d{6}$/);
    }
  }
}

const req = (ip = "200.1.2.3") => new Request("https://portal.example.pe/api/calendario/x.ics", { headers: { "x-forwarded-for": ip } });

describe("archivo iCalendar (buildFeedIcs)", () => {
  it("CRLF, plegado a 75 octetos sin partir caracteres, escape de ; , \\ y saltos, zona de Lima y refresco", () => {
    const largo = "Ñandú ".repeat(30);
    const ics = buildFeedIcs({
      name: "Agenda 360 Tyres · José Ñique",
      stamp: NOW,
      events: [
        { uid: "na-1@portal.360tyres", start: lima("2026-12-17", "11:00"), durationMinutes: 15, summary: "Llamar · A; B, C\\D", description: `línea 1\nlínea 2\r\nEND:VEVENT ${largo}`, location: "Av. 1, Lurín", alarmMinutes: 10 },
        { uid: "agenda-x@portal.360tyres", start: lima("2026-12-18", "09:00"), durationMinutes: 15, allDay: true, summary: "Tarea", alarmMinutes: 10 },
      ],
    });
    expectValidIcs(ics);
    const lines = parseIcsLines(ics);
    expect(lines.find((l) => l.name === "X-WR-CALNAME")?.value).toBe("Agenda 360 Tyres · José Ñique");
    expect(ics).toContain("REFRESH-INTERVAL;VALUE=DURATION:PT1H\r\n");
    expect(ics).toContain("X-PUBLISHED-TTL:PT1H\r\n");
    expect(ics).toContain("METHOD:PUBLISH\r\n");
    expect(ics).toContain("BEGIN:VTIMEZONE\r\nTZID:America/Lima\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:-0500\r\nTZOFFSETTO:-0500\r\n");
    const [timed, allDay] = events(ics);
    // 11:00 de Lima = 16:00 UTC; con TZID el teléfono en otra zona la convierte bien
    expect(prop(timed, "DTSTART")).toMatchObject({ params: { TZID: "America/Lima" }, value: "20261217T110000" });
    expect(prop(timed, "DTEND")!.value).toBe("20261217T111500");
    expect(prop(timed, "SUMMARY")!.value).toBe("Llamar · A; B, C\\D");
    expect(ics).toContain("SUMMARY:Llamar · A\\; B\\, C\\\\D");
    expect(prop(timed, "DESCRIPTION")!.value.startsWith("línea 1\nlínea 2\nEND:VEVENT")).toBe(true);
    expect(parseIcsLines(ics).filter((l) => l.name === "END" && l.value === "VEVENT")).toHaveLength(2); // nada inyectado
    expect(ics).toContain("TRIGGER:-PT10M");
    expect(prop(allDay, "DTSTART")).toMatchObject({ params: { VALUE: "DATE" }, value: "20261218" });
    expect(prop(allDay, "DTEND")!.value).toBe("20261219");
    expect(prop(allDay, "TRANSP")!.value).toBe("TRANSPARENT");
    expect(ics.split("BEGIN:VEVENT")[2]).not.toContain("VALARM"); // día completo: sin aviso
    // fin de mes y de año en día completo
    const fin = buildFeedIcs({ name: "x", stamp: NOW, events: [{ uid: "u@x", start: lima("2026-12-31", "09:00"), durationMinutes: 15, allDay: true, summary: "x" }] });
    expect(prop(events(fin)[0], "DTEND")!.value).toBe("20270101");
  });
});

describe("contenido de la suscripción", () => {
  let w: Awaited<ReturnType<typeof world>>;
  let visitaId: number;
  let apptId: number;
  let llamadaId: number;
  beforeEach(async () => {
    w = await world();
    const v = await scheduleNextAction(w.store, { companyId: w.P, tipo: "visita", user: w.frank, dueAt: lima("2026-12-18", "10:00"), conHora: true, lugar: "Base de Ate", origen: "agenda", now: NOW });
    if (!v.ok) throw new Error(v.text);
    visitaId = v.action.id;
    apptId = v.appointment!.id;
    const l = await scheduleNextAction(w.store, { companyId: w.Z, tipo: "llamar", user: w.frank, dueAt: lima("2026-12-17", "11:00"), conHora: true, nota: "Confirmar medidas", origen: "agenda", now: NOW });
    if (!l.ok) throw new Error(l.text);
    llamadaId = l.action.id;
    await scheduleNextAction(w.store, { companyId: null, tipo: "libre", user: w.frank, dueAt: lima("2026-12-17", "09:00"), conHora: false, nota: "Preparar catálogo", origen: "agenda", now: NOW });
    await scheduleNextAction(w.store, { companyId: w.C, tipo: "visita", user: w.ana, dueAt: lima("2026-12-17", "15:00"), conHora: true, origen: "agenda", now: NOW });
  });

  it("por defecto (solo visitas): la visita, con el mismo UID que la invitación de la cita, lugar, aviso de 60 min y la ficha", async () => {
    const { ics, eventos } = await feedIcsDe(w.store, u(w.frank), { now: NOW, env });
    expectValidIcs(ics);
    expect(eventos).toBe(1);
    const ev = events(ics)[0];
    expect(prop(ev, "UID")!.value).toBe(citaUid(apptId, "20100000001"));
    expect(prop(ev, "SUMMARY")!.value).toBe("Visita · TRANSPORTES PRISMA");
    expect(prop(ev, "DTSTART")).toMatchObject({ params: { TZID: "America/Lima" }, value: "20261218T100000" });
    expect(prop(ev, "DTEND")!.value).toBe(loadPortalConfig().appointments.durationMinutes === 60 ? "20261218T110000" : prop(ev, "DTEND")!.value);
    expect(prop(ev, "LOCATION")!.value).toBe("Base de Ate");
    expect(prop(ev, "URL")!.value).toBe(`https://portal.example.pe/portal/empresas/${w.P}`);
    expect(prop(ev, "DESCRIPTION")!.value).toContain(`Ficha: https://portal.example.pe/portal/empresas/${w.P}`);
    expect(ics).toContain("TRIGGER:-PT60M");
    expect(parseIcsLines(ics).find((l) => l.name === "X-WR-CALNAME")!.value).toBe("Agenda 360 Tyres · Frank Prueba");
    expect(visitaId).toBeGreaterThan(0);
  });

  it("todo con hora: también la llamada (15 min, aviso de 10, centro de compra, persona y teléfono); sin hora solo con feedSinHora", async () => {
    await setPrefs(w.store, w.frank.id, { calendarioAlcance: "todo_con_hora" });
    let { ics } = await feedIcsDe(w.store, u(w.frank), { now: NOW, env });
    expectValidIcs(ics);
    expect(events(ics)).toHaveLength(2);
    const call = bySummary(ics, "Llamar · ZBUSS")!;
    expect(prop(call, "UID")!.value).toBe(`na-${llamadaId}@portal.360tyres`);
    expect(prop(call, "DTSTART")!.value).toBe("20261217T110000");
    expect(prop(call, "DTEND")!.value).toBe("20261217T111500");
    expect(prop(call, "LOCATION")!.value).toBe("Av. Industrial 123, Lurín");
    const desc = prop(call, "DESCRIPTION")!.value;
    expect(desc).toContain("Persona: Carlos Díaz, Jefe de flota");
    expect(desc).toContain("Teléfono: +51 987 654 321");
    expect(desc).toContain("Motivo: Confirmar medidas");
    expect(call.filter((l) => l.name === "TRIGGER").map((l) => l.value)).toEqual(["-PT10M"]);
    expect(bySummary(ics, "Preparar catálogo")).toBeUndefined();

    await setPrefs(w.store, w.frank.id, { feedSinHora: true });
    ({ ics } = await feedIcsDe(w.store, u(w.frank), { now: NOW, env }));
    expectValidIcs(ics);
    const libre = bySummary(ics, "Preparar catálogo")!;
    expect(prop(libre, "DTSTART")).toMatchObject({ params: { VALUE: "DATE" }, value: "20261217" });
    expect(libre.some((l) => l.name === "TRIGGER")).toBe(false);
  });

  it("reprogramar mueve el evento (mismo UID); completar o cancelar lo quita; reprogramar una visita cambia la cita", async () => {
    await setPrefs(w.store, w.frank.id, { calendarioAlcance: "todo_con_hora" });
    const uidCall = `na-${llamadaId}@portal.360tyres`;
    const r = await posponer(w.store, { actionId: llamadaId, user: w.frank, dueAt: lima("2026-12-21", "16:30"), conHora: true, now: NOW });
    expect(r.ok).toBe(true);
    let { ics } = await feedIcsDe(w.store, u(w.frank), { now: NOW, env });
    const moved = events(ics).filter((e) => prop(e, "UID")!.value === uidCall);
    expect(moved).toHaveLength(1);
    expect(prop(moved[0], "DTSTART")!.value).toBe("20261221T163000");

    const v = await reprogramarVisita(w.store, { actionId: visitaId, user: w.frank, dueAt: lima("2026-12-22", "09:00"), now: NOW });
    expect(v.ok).toBe(true);
    ({ ics } = await feedIcsDe(w.store, u(w.frank), { now: NOW, env }));
    const visitas = events(ics).filter((e) => prop(e, "SUMMARY")!.value.startsWith("Visita"));
    expect(visitas).toHaveLength(1);
    expect(prop(visitas[0], "UID")!.value).toBe(citaUid(v.ok ? v.appointment!.id : 0, "20100000001"));
    expect(prop(visitas[0], "DTSTART")!.value).toBe("20261222T090000");
    expect(ics).not.toContain(citaUid(apptId, "20100000001"));

    const done = await completeNextAction(w.store, { actionId: llamadaId, user: w.frank, resultado: "contesto", now: NOW });
    expect(done.ok).toBe(true);
    ({ ics } = await feedIcsDe(w.store, u(w.frank), { now: NOW, env }));
    expect(ics).not.toContain(uidCall);
    expectValidIcs(ics);

    // cancelada (la próxima acción escrita vacía en la ficha) también sale
    const otra = await scheduleNextAction(w.store, { companyId: w.Z, tipo: "whatsapp", user: w.frank, dueAt: lima("2026-12-23", "10:00"), conHora: true, origen: "agenda", now: NOW });
    expect(otra.ok && (await feedIcsDe(w.store, u(w.frank), { now: NOW, env })).ics.includes(`na-${otra.action.id}@`)).toBe(true);
    await scheduleFromText(w.store, { companyId: w.Z, user: w.frank, texto: null, dueAt: null, origen: "ficha", now: NOW });
    expect((await feedIcsDe(w.store, u(w.frank), { now: NOW, env })).ics).not.toContain(`na-${otra.ok ? otra.action.id : 0}@`);
  });

  it("ventana: 30 días atrás y 90 adelante", async () => {
    await setPrefs(w.store, w.frank.id, { calendarioAlcance: "todo_con_hora" });
    const lejos = await scheduleNextAction(w.store, { companyId: w.Z, tipo: "llamar", user: w.frank, dueAt: new Date(NOW.getTime() + (VENTANA_ADELANTE_DIAS + 2) * 86_400_000), conHora: true, origen: "agenda", now: NOW });
    expect(lejos.ok).toBe(true);
    let { ics } = await feedIcsDe(w.store, u(w.frank), { now: NOW, env });
    expect(ics).not.toContain(`na-${lejos.ok ? lejos.action.id : 0}@`);
    const atras = await scheduleNextAction(w.store, { companyId: w.Z, tipo: "llamar", user: w.frank, dueAt: lima("2026-11-10", "10:00"), conHora: true, origen: "agenda", now: NOW });
    ({ ics } = await feedIcsDe(w.store, u(w.frank), { now: NOW, env }));
    expect(ics).not.toContain(`na-${atras.ok ? atras.action.id : 0}@`);
    const reciente = await scheduleNextAction(w.store, { companyId: w.Z, tipo: "llamar", user: w.frank, dueAt: lima("2026-12-01", "10:00"), conHora: true, origen: "agenda", now: NOW });
    ({ ics } = await feedIcsDe(w.store, u(w.frank), { now: NOW, env }));
    expect(ics).toContain(`na-${reciente.ok ? reciente.action.id : 0}@`); // atrasada de hace 15 días: sigue
  });

  it("aislamiento y datos sensibles: solo la Agenda del dueño, sin costos, márgenes ni precios", async () => {
    await setPrefs(w.store, w.frank.id, { calendarioAlcance: "todo_con_hora", feedSinHora: true });
    const opp = await w.store.getOpenOpportunity(w.P);
    await w.store.updateOpportunity(opp!.id, { quoteNumber: "COT-0042" });
    const { ics } = await feedIcsDe(w.store, u(w.frank), { now: NOW, env });
    expect(ics).not.toContain("CIVA SECRETA");
    expect(ics).not.toContain("Ana Prueba");
    expect(ics).not.toMatch(/\bS\/ ?\d|US\$|USD|costo|margen|precio|monto/i);
    const anaIcs = (await feedIcsDe(w.store, u(w.ana), { now: NOW, env })).ics;
    expect(anaIcs).toContain("Visita · CIVA SECRETA");
    expect(anaIcs).not.toContain("PRISMA");
    expect(anaIcs).not.toContain("ZBUSS");
  });
});

describe("dirección privada y ruta /api/calendario/<token>", () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeEach(async () => {
    w = await world();
    await scheduleNextAction(w.store, { companyId: w.P, tipo: "visita", user: w.frank, dueAt: lima("2026-12-18", "10:00"), conHora: true, origen: "agenda", now: NOW });
  });
  const deps = (store: PortalStore, extra: Partial<Parameters<typeof handleCalendarFeed>[2]> = {}) => ({ store, now: NOW, env, ...extra });

  it("token: 43 caracteres base64url, solo su sha256 en la base; la página lo puede volver a mostrar; regenerar invalida el anterior", async () => {
    const t1 = await regenerarFeed(w.store, w.frank.id, { env, now: NOW });
    expect(t1).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = await w.store.getCalendarFeed(w.frank.id);
    expect(row!.tokenHash).toBe(sha256(t1));
    expect(JSON.stringify(row)).not.toContain(t1);
    expect(await feedTokenDe(w.store, w.frank.id, env)).toBe(t1);
    expect(await feedTokenDe(w.store, w.frank.id, { ...env, PORTAL_SESSION_SECRET: "otro-secreto-0123456789abcdef" })).toBeNull();

    const ok = await handleCalendarFeed(req(), `${t1}.ics`, deps(w.store));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(ok.headers.get("cache-control")).toBe("private, max-age=300");
    expect(ok.headers.get("x-robots-tag")).toContain("noindex");
    const body = await ok.text();
    expectValidIcs(body);
    expect(body).toContain("Visita · TRANSPORTES PRISMA");
    expect((await handleCalendarFeed(req(), t1, deps(w.store))).status).toBe(200); // sin ".ics" también

    const t2 = await regenerarFeed(w.store, w.frank.id, { env, now: NOW }); // mismo milisegundo: igual cambia
    expect(t2).not.toBe(t1);
    const viejo = await handleCalendarFeed(req(), `${t1}.ics`, deps(w.store));
    expect(viejo.status).toBe(404);
    expect(await viejo.text()).toBe("No encontrado");
    expect(viejo.headers.get("cache-control")).toBe("no-store");
    expect((await handleCalendarFeed(req(), `${t2}.ics`, deps(w.store))).status).toBe(200);

    const urls = feedUrls(t2, "Frank Prueba", env);
    expect(urls.https).toBe(`https://portal.example.pe/api/calendario/${t2}.ics`);
    expect(urls.webcal).toBe(`webcal://portal.example.pe/api/calendario/${t2}.ics`);
    expect(urls.google).toBe(`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(urls.webcal)}`);
    expect(urls.outlookPersonal).toContain("https://outlook.live.com/calendar/0/addfromweb?url=https%3A%2F%2Fportal.example.pe");
    expect(urls.outlookTrabajo).toContain("https://outlook.office.com/calendar/0/addfromweb?url=");
  });

  it("token desconocido, mal formado o de un usuario inactivo: 404 sin detalle", async () => {
    for (const t of ["A".repeat(43), "corto.ics", "../../etc/passwd", "%E0%A4%A", ""]) {
      const r = await handleCalendarFeed(req(), t, deps(w.store));
      expect(r.status, t).toBe(404);
      expect(await r.text()).toBe("No encontrado");
    }
    const t = await regenerarFeed(w.store, w.frank.id, { env, now: NOW });
    await w.store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor", activo: false });
    expect((await handleCalendarFeed(req(), t, deps(w.store))).status).toBe(404);
  });

  it("revokeAccess y el comando `cerrar portal` anulan la dirección", async () => {
    const t = await regenerarFeed(w.store, w.frank.id, { env, now: NOW });
    await revokeAccess(w.store, w.frank.id, { now: NOW });
    expect((await handleCalendarFeed(req(), t, deps(w.store))).status).toBe(404);

    const t2 = await regenerarFeed(w.store, w.ana.id, { env, now: NOW });
    const replies: string[] = [];
    expect(await routePortal({ from: "51900000003", text: "cerrar portal", reply: async (b) => void replies.push(b), store: w.store, env, now: NOW } as Parameters<typeof routePortal>[0])).toBe(true);
    expect(replies.at(-1)).toContain("anulé la dirección de tu calendario");
    expect(await w.store.getCalendarFeed(w.ana.id)).toBeNull();
    expect((await handleCalendarFeed(req(), t2, deps(w.store))).status).toBe(404);
  });

  it("límite de intentos (ámbito calendarFeed) por token y por IP: 429 con Retry-After", async () => {
    const t = await regenerarFeed(w.store, w.frank.id, { env, now: NOW });
    const base = loadPortalConfig().publicInputs;
    const config = { ...base, rateLimits: { ...base.rateLimits, calendarFeed: { windowMinutes: 60, perIp: 100, perToken: 3 } } };
    const d = deps(w.store, { rateLimit: { config, log: () => undefined } });
    for (let i = 0; i < 3; i++) expect((await handleCalendarFeed(req(`10.0.0.${i}`), t, d)).status).toBe(200);
    const blocked = await handleCalendarFeed(req("10.0.0.9"), t, d);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    // por IP: tokens inventados desde una misma IP también se frenan
    const porIp = { ...base, rateLimits: { ...base.rateLimits, calendarFeed: { windowMinutes: 60, perIp: 2, perToken: 50 } } };
    const d2 = deps(w.store, { rateLimit: { config: porIp, log: () => undefined } });
    expect((await handleCalendarFeed(req("9.9.9.9"), "B".repeat(43), d2)).status).toBe(404);
    expect((await handleCalendarFeed(req("9.9.9.9"), "C".repeat(43), d2)).status).toBe(404);
    expect((await handleCalendarFeed(req("9.9.9.9"), "D".repeat(43), d2)).status).toBe(429);
  });
});

describe("invitaciones por correo de llamadas y tareas con hora", () => {
  let w: Awaited<ReturnType<typeof world>>;
  let mails: CalendarInviteMail[];
  beforeEach(async () => {
    w = await world();
    mails = [];
    configureCalendarMailer(async (m) => {
      mails.push(m);
      return { sent: true, id: `sim-${mails.length}` };
    });
  });
  afterEach(() => configureCalendarMailer(null));

  const cal = (m: CalendarInviteMail) => {
    const lines = parseIcsLines(m.ics);
    const ev = events(m.ics)[0];
    return { method: lines.find((l) => l.name === "METHOD")!.value, uid: prop(ev, "UID")!.value, seq: prop(ev, "SEQUENCE")!.value, start: prop(ev, "DTSTART")!.value, trigger: prop(ev, "TRIGGER")?.value ?? null, attendees: ev.filter((l) => l.name === "ATTENDEE").map((l) => l.value) };
  };
  const llamar = (dueAt: Date) => scheduleNextAction(w.store, { companyId: w.Z, tipo: "llamar", user: w.frank, dueAt, conHora: true, origen: "agenda", now: NOW });

  it("por defecto (solo visitas): agendar una llamada con hora no manda nada", async () => {
    await llamar(lima("2026-12-17", "11:00"));
    expect(mails).toHaveLength(0);
  });

  it("todo con hora: crear, reprogramar (mismo UID, SEQUENCE mayor) y cancelar al completar; sin duplicados", async () => {
    await setPrefs(w.store, w.frank.id, { calendarioAlcance: "todo_con_hora" });
    const r = await llamar(lima("2026-12-17", "11:00"));
    if (!r.ok) throw new Error(r.text);
    const uid = `na-${r.action.id}@portal.360tyres`;
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toEqual(["frank@example.pe"]);
    expect(mails[0].method).toBe("REQUEST");
    expect(mails[0].subject).toContain("Llamar · ZBUSS");
    expect(cal(mails[0])).toMatchObject({ method: "REQUEST", uid, seq: "0", start: "20261217T110000", trigger: "-PT10M", attendees: ["mailto:frank@example.pe"] });

    // conciliar otra vez (u otra acción del mismo usuario) no repite la invitación
    await syncTaskInvites(w.store, w.frank.id, { now: NOW });
    await scheduleNextAction(w.store, { companyId: null, tipo: "libre", user: w.frank, dueAt: lima("2026-12-18", "09:00"), conHora: false, nota: "x", origen: "agenda", now: NOW });
    expect(mails).toHaveLength(1);

    await posponer(w.store, { actionId: r.action.id, user: w.frank, dueAt: lima("2026-12-18", "16:00"), conHora: true, now: NOW });
    expect(mails).toHaveLength(2);
    expect(mails[1].subject).toMatch(/^Reprogramada/);
    expect(cal(mails[1])).toMatchObject({ method: "REQUEST", uid, seq: "1", start: "20261218T160000" });

    const done = await completeNextAction(w.store, { actionId: r.action.id, user: w.frank, resultado: "contesto", now: NOW });
    expect(done.ok).toBe(true);
    expect(mails).toHaveLength(3);
    expect(mails[2].method).toBe("CANCEL");
    expect(cal(mails[2])).toMatchObject({ method: "CANCEL", uid, seq: "2" });
    await syncTaskInvites(w.store, w.frank.id, { now: NOW });
    expect(mails).toHaveLength(3);

    const sends = await w.store.listReminderSends({ userId: w.frank.id, tipos: [INVITE_TIPO, INVITE_CANCEL_TIPO] });
    expect(sends.map((s) => s.dedupeKey).sort()).toEqual([`cal:na:${r.action.id}:0`, `cal:na:${r.action.id}:1`, `cal:na:${r.action.id}:2`]);
    expect(sends.every((s) => s.estado === "enviado" && s.canal === "correo")).toBe(true);
  });

  it("reemplazar la llamada por otra (o cancelarla) manda la cancelación de la vieja; una con la hora pasada no se invita", async () => {
    await setPrefs(w.store, w.frank.id, { calendarioAlcance: "todo_con_hora" });
    const a = await llamar(lima("2026-12-17", "11:00"));
    const b = await scheduleNextAction(w.store, { companyId: w.Z, tipo: "whatsapp", user: w.frank, dueAt: lima("2026-12-17", "12:00"), conHora: true, origen: "agenda", now: NOW });
    if (!a.ok || !b.ok) throw new Error("agendar");
    expect(mails.map((m) => [m.method, cal(m).uid])).toEqual([
      ["REQUEST", `na-${a.action.id}@portal.360tyres`],
      ["REQUEST", `na-${b.action.id}@portal.360tyres`],
      ["CANCEL", `na-${a.action.id}@portal.360tyres`],
    ]);
    await scheduleFromText(w.store, { companyId: w.Z, user: w.frank, texto: null, dueAt: null, origen: "ficha", now: NOW });
    expect(mails.at(-1)!.method).toBe("CANCEL");
    expect(cal(mails.at(-1)!).uid).toBe(`na-${b.action.id}@portal.360tyres`);
    const n = mails.length;
    await llamar(lima("2026-12-16", "08:00")); // ya pasó (son las 10:00)
    expect(mails).toHaveLength(n);
  });

  it("excluyente con la suscripción: al pasar a «suscripcion» se cancelan las que tenía y no salen nuevas; «no» tampoco", async () => {
    await setPrefs(w.store, w.frank.id, { calendarioAlcance: "todo_con_hora" });
    const a = await llamar(lima("2026-12-17", "11:00"));
    expect(mails).toHaveLength(1);
    await setPrefs(w.store, w.frank.id, { calendario: "suscripcion" });
    await syncTaskInvites(w.store, w.frank.id, { now: NOW });
    expect(mails).toHaveLength(2);
    expect(mails[1].method).toBe("CANCEL");
    expect(cal(mails[1]).uid).toBe(`na-${a.ok ? a.action.id : 0}@portal.360tyres`);
    await scheduleNextAction(w.store, { companyId: w.P, tipo: "llamar", user: w.frank, dueAt: lima("2026-12-17", "15:00"), conHora: true, origen: "agenda", now: NOW });
    expect(mails).toHaveLength(2);
    // y la suscripción sí la trae, con el mismo UID que habría tenido la invitación
    const { ics } = await feedIcsDe(w.store, u(w.frank), { now: NOW, env });
    expect(events(ics).map((e) => prop(e, "SUMMARY")!.value)).toContain("Llamar · TRANSPORTES PRISMA");

    await setPrefs(w.store, w.frank.id, { calendario: "no" });
    await scheduleNextAction(w.store, { companyId: w.Z, tipo: "llamar", user: w.frank, dueAt: lima("2026-12-19", "15:00"), conHora: true, origen: "agenda", now: NOW });
    expect(mails).toHaveLength(2);
  });

  it("una visita no pasa por aquí (su invitación es la de la cita) y sin correo del usuario no se envía nada", async () => {
    await setPrefs(w.store, w.frank.id, { calendarioAlcance: "todo_con_hora" });
    await scheduleNextAction(w.store, { companyId: w.P, tipo: "visita", user: w.frank, dueAt: lima("2026-12-18", "10:00"), conHora: true, origen: "agenda", now: NOW });
    expect(mails).toHaveLength(0);
    await w.store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor", email: null });
    await llamar(lima("2026-12-17", "11:00"));
    expect(mails).toHaveLength(0);
  });
});
