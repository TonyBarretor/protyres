/**
 * Corrida S, parte 2 — el enlace de un toque (/r/<token>) contra el store JSON en memoria: la página (route handler GET y
 * POST, con su HTML y cabeceras) y la lógica (avisos/resolver.ts). Válido, vencido, manipulado, tarea de otro usuario,
 * usuario inactivo, ya resuelta, doble toque, abrir sin confirmar no cambia nada, siguiente paso, y "No fui" y
 * "Reprogramar" desde el correo iguales que desde la Agenda (la server action de verdad). Solo se reemplazan la sesión
 * (para la Agenda), el store y revalidatePath.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import type { PortalStore, PortalUser } from "@/lib/portal/store/types";
import { scheduleNextAction } from "@/lib/portal/agenda/schedule";
import { completeNextAction } from "@/lib/portal/agenda/complete";
import { atLimaHour } from "@/lib/portal/agenda/fechas";
import { firmarEnlace, type AccionEnlace } from "@/lib/portal/avisos/enlaces";
import { abrirEnlace, confirmarEnlace } from "@/lib/portal/avisos/resolver";
import { addDays, limaDateKey } from "@/lib/portal/ui/time";
import { SESSION_COOKIE } from "@/lib/portal/auth/constants";

let store: JsonPortalStore = JsonPortalStore.memory();
let sessionUser: PortalUser;

vi.mock("@/lib/portal/store", async (orig) => ({ ...(await orig<object>()), getPortalStore: async () => store }));
vi.mock("@/lib/portal/auth/session", async (orig) => ({ ...(await orig<object>()), requireUser: async () => sessionUser }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const SECRET = "test-secret-0123456789abcdef";
const env = { PORTAL_SESSION_SECRET: SECRET, PORTAL_BASE_URL: "https://portal.example.pe" };
let savedSecret: string | undefined;
beforeAll(() => {
  savedSecret = process.env.PORTAL_SESSION_SECRET;
  process.env.PORTAL_SESSION_SECRET = SECRET;
});
afterAll(() => {
  if (savedSecret === undefined) delete process.env.PORTAL_SESSION_SECRET;
  else process.env.PORTAL_SESSION_SECRET = savedSecret;
});

const { GET, POST } = await import("./route");
const agenda = await import("@/app/portal/agenda/actions");
const { proxy } = await import("@/proxy");

const BASE = "https://portal.example.pe/r";
const hoy = () => limaDateKey(new Date());
const at = (h: string, day = hoy()) => atLimaHour(day, h)!;

interface Fx {
  frank: PortalUser;
  otro: PortalUser;
  inactivo: PortalUser;
  ids: Record<string, number>;
  llamar: number;
  whatsapp: number;
  visita: number;
  libre: number;
  otroLlamar: number;
  citaSinFila: number;
}

/** Mismo arreglo en cualquier store vacío (los ids salen iguales: sirve para comparar dos caminos). */
async function fixture(s: PortalStore): Promise<Fx> {
  const frank = await s.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
  const otro = await s.upsertUser({ nombre: "Otra Vendedora", whatsapp: "51900000002", rol: "vendedor" });
  const inactivo = await s.upsertUser({ nombre: "Ya No Está", whatsapp: "51900000003", rol: "vendedor", activo: false });
  const r = await s.upsertCompanies([
    { ruc: "20100000001", razonSocial: "TRANSPORTES PRISMA SAC" },
    { ruc: "20100000002", razonSocial: "ANCRO SRL" },
    { ruc: "20100000003", razonSocial: "CIVA SAC" },
    { ruc: "20100000004", razonSocial: "ZBUSS SAC" },
    { ruc: "20100000005", razonSocial: "MOVIL BUS SAC" },
  ]);
  const ids = r.ids;
  for (const ruc of ["20100000001", "20100000002", "20100000003", "20100000005"]) await s.setOwner(ids[ruc], frank.id);
  await s.setOwner(ids["20100000004"], otro.id);
  const u = (x: PortalUser) => ({ id: x.id, nombre: x.nombre, rol: x.rol });
  const yesterday = limaDateKey(addDays(new Date(), -1));
  const llamar = await scheduleNextAction(s, { companyId: ids["20100000001"], tipo: "llamar", user: u(frank), dueAt: at("09:00", yesterday), origen: "ficha" });
  const whatsapp = await scheduleNextAction(s, { companyId: ids["20100000002"], tipo: "whatsapp", user: u(frank), dueAt: at("11:30"), conHora: true, origen: "ficha" });
  const visita = await scheduleNextAction(s, { companyId: ids["20100000003"], tipo: "visita", user: u(frank), dueAt: at("10:00", yesterday), conHora: true, origen: "ficha" });
  const libre = await scheduleNextAction(s, { companyId: null, tipo: "libre", user: u(frank), dueAt: at("09:00"), nota: "Llevar muestras a Prisma", origen: "agenda" });
  const otroLlamar = await scheduleNextAction(s, { companyId: ids["20100000004"], tipo: "llamar", user: u(otro), dueAt: at("09:00"), origen: "ficha" });
  // cita de antes de la corrida M (sin fila): tarea derivada "cita:<id>"
  const cita = await s.addAppointment({ companyId: ids["20100000005"], opportunityId: null, userId: frank.id, startsAt: at("15:00", yesterday), lugar: "Base de Ate", conTecnico: false, notas: null, estado: "programada" });
  if (!llamar.ok || !whatsapp.ok || !visita.ok || !libre.ok || !otroLlamar.ok) throw new Error("fixture");
  return { frank, otro, inactivo, ids, llamar: llamar.action.id, whatsapp: whatsapp.action.id, visita: visita.action.id, libre: libre.action.id, otroLlamar: otroLlamar.action.id, citaSinFila: cita.id };
}

let fx: Fx;
beforeEach(async () => {
  store = JsonPortalStore.memory();
  fx = await fixture(store);
});

const tok = (u: PortalUser, k: string, a: AccionEnlace, horas = 72, j?: string) => firmarEnlace({ u: u.id, k, a, j, vence: new Date(Date.now() + horas * 3600_000) }, env);
const get = (token: string, headers: Record<string, string> = {}) => GET(new Request(`${BASE}/${token}`, { headers }), { params: Promise.resolve({ token }) });
const post = (token: string, fields: Record<string, string> = {}) =>
  POST(new Request(`${BASE}/${token}`, { method: "POST", body: new URLSearchParams(fields), headers: { "content-type": "application/x-www-form-urlencoded" } }), { params: Promise.resolve({ token }) });

/** Todo lo que el enlace podría tocar (para "no cambió nada"). */
async function estado(s: PortalStore) {
  return JSON.stringify({
    acciones: await s.listNextActions({}),
    citas: await s.listAppointments({}),
    actividades: await s.listActivities({}),
    usos: await s.listReminderLinkUses({}),
    opps: await s.listOpportunities({}),
  });
}

/** Store que anota cada método que no es de lectura. */
function writesOf(inner: PortalStore): { store: PortalStore; writes: string[] } {
  const writes: string[] = [];
  const s = new Proxy(inner, {
    get(t, p, r) {
      const v = Reflect.get(t, p, r);
      if (typeof v !== "function") return v;
      return (...args: unknown[]) => {
        const name = String(p);
        if (!/^(get|list|load|count|find|search|stageHistoryFor|flush)/.test(name)) writes.push(name);
        return (v as (...a: unknown[]) => unknown).apply(t, args);
      };
    },
  });
  return { store: s, writes };
}

describe("abrir el enlace (GET)", () => {
  it("válido: muestra empresa, tarea, lo que se registrará y UN botón; sin cookies, noindex, no-store, no-referrer", async () => {
    const res = await get(tok(fx.frank, `na:${fx.llamar}`, "hecho"));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("TRANSPORTES PRISMA SAC");
    expect(html).toContain("Se registrará: <b>Llamar: Contestó</b>");
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(html).not.toMatch(/costo|margen/i);
  });

  it("abrir (aunque sea muchas veces, como un escáner de correo) no cambia nada ni escribe en el store", async () => {
    const before = await estado(store);
    for (const a of ["hecho", "sin_respuesta", "manana"] as const) await get(tok(fx.frank, `na:${fx.llamar}`, a));
    for (const a of ["fui", "no_fui", "reprogramar"] as const) await get(tok(fx.frank, `na:${fx.visita}`, a));
    await get(tok(fx.frank, `cita:${fx.citaSinFila}`, "fui"));
    expect(await estado(store)).toBe(before);
    const { store: spy, writes } = writesOf(store);
    expect((await abrirEnlace(spy, tok(fx.frank, `cita:${fx.citaSinFila}`, "fui"), { env })).kind).toBe("confirmar");
    expect((await abrirEnlace(spy, tok(fx.frank, `na:${fx.visita}`, "no_fui"), { env })).kind).toBe("confirmar");
    expect(writes).toEqual([]);
  });

  it("vencido: 410 'Este enlace venció' con enlace a la Agenda; no muestra la tarea", async () => {
    const res = await get(firmarEnlace({ u: fx.frank.id, k: `na:${fx.llamar}`, a: "hecho", vence: new Date(Date.now() - 1000) }, env));
    expect(res.status).toBe(410);
    const html = await res.text();
    expect(html).toContain("Este enlace venció");
    expect(html).toContain('href="/portal/agenda"');
    expect(html).not.toContain("PRISMA");
  });

  it("manipulado (otra tarea en el payload con la firma vieja, o firma cambiada): 404 sin datos", async () => {
    const t = tok(fx.frank, `na:${fx.llamar}`, "hecho");
    const [, sig] = t.split(".");
    const forged = `${Buffer.from(JSON.stringify({ u: fx.frank.id, k: `na:${fx.whatsapp}`, a: "hecho", j: "x", e: 9999999999 })).toString("base64url")}.${sig}`;
    for (const bad of [forged, `${t.slice(0, -2)}AA`, firmarEnlace({ u: fx.frank.id, k: `na:${fx.llamar}`, a: "hecho", vence: new Date(Date.now() + 3600_000) }, { PORTAL_SESSION_SECRET: "otro-secreto-0123456789abcdef" })]) {
      const res = await get(bad);
      expect(res.status).toBe(404);
      const html = await res.text();
      expect(html).toContain("no es válido");
      expect(html).not.toMatch(/PRISMA|ANCRO/);
    }
  });

  it("tarea de otro usuario (o de una vendedora inactiva): no válido, sin datos; y POST no la toca", async () => {
    const before = await estado(store);
    for (const t of [tok(fx.frank, `na:${fx.otroLlamar}`, "hecho"), tok(fx.inactivo, `na:${fx.llamar}`, "hecho"), tok(fx.otro, `na:${fx.llamar}`, "hecho"), tok(fx.frank, "na:999999", "hecho")]) {
      const res = await get(t);
      expect(res.status).toBe(404);
      expect(await res.text()).not.toMatch(/ZBUSS|PRISMA/);
      expect((await post(t)).status).toBe(404);
    }
    expect(await estado(store)).toBe(before);
  });

  it("acción que no corresponde al tipo (Sí, fui en una llamada): no válido", async () => {
    expect((await get(tok(fx.frank, `na:${fx.llamar}`, "fui"))).status).toBe(404);
  });
});

describe("confirmar (POST)", () => {
  it("Hecho en una llamada: Contestó, canal correo, uso registrado y el siguiente paso de '¿Qué sigue?'", async () => {
    const t = tok(fx.frank, `na:${fx.llamar}`, "hecho");
    const res = await post(t);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Listo");
    expect(html).toContain("Llamar: Contestó");
    expect(html).toContain("¿Qué sigue?");
    expect(html).toContain("Llamar en 7 días");
    expect(res.headers.get("set-cookie")).toBeNull();
    const row = await store.getNextAction(fx.llamar);
    expect(row).toMatchObject({ estado: "hecha", resultado: "contesto", doneBy: fx.frank.id });
    const acts = await store.listActivities({ companyIds: [fx.ids["20100000001"]] });
    const act = acts.find((a) => (a.data as { nextActionId?: number }).nextActionId === fx.llamar)!;
    expect(act.canal).toBe("correo");
    expect(act.tipo).toBe("llamada");
    const uses = await store.listReminderLinkUses({ userId: fx.frank.id });
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatchObject({ taskKey: `na:${fx.llamar}`, accion: "hecho" });
  });

  it("doble toque: el segundo muestra lo registrado y no registra otra vez", async () => {
    const t = tok(fx.frank, `na:${fx.whatsapp}`, "hecho");
    await post(t);
    const before = await estado(store);
    const res = await post(t);
    const html = await res.text();
    expect(html).toContain("Ya lo registraste");
    expect(html).toContain("WhatsApp: Enviado");
    expect(await estado(store)).toBe(before);
    // y abrirlo otra vez también lo dice
    expect(await (await get(t)).text()).toContain("Ya lo registraste");
  });

  it("ya resuelta por otro lado (desde la Agenda): lo dice y no hace nada", async () => {
    await completeNextAction(store, { actionId: fx.llamar, user: fx.frank, resultado: "no_contesto", canal: "portal" });
    const t = tok(fx.frank, `na:${fx.llamar}`, "hecho");
    expect(await (await get(t)).text()).toContain("Esta tarea ya se resolvió");
    const before = await estado(store);
    const html = await (await post(t)).text();
    expect(html).toContain("Esta tarea ya se resolvió");
    expect(await estado(store)).toBe(before);
    expect(await store.listReminderLinkUses({})).toHaveLength(0);
  });

  it("No contestó: resultado sin respuesta del tipo y propone 'Volver a llamar mañana' (siguiente paso de un toque, una vez)", async () => {
    const res = await post(tok(fx.frank, `na:${fx.llamar}`, "sin_respuesta"));
    const html = await res.text();
    expect(html).toContain("Volver a llamar mañana");
    expect((await store.getNextAction(fx.llamar))?.resultado).toBe("no_contesto");
    const sig = /action="\/r\/([A-Za-z0-9_.-]+)"/.exec(html.slice(html.indexOf("Volver a llamar")  - 400))![1];
    // abrir el enlace del siguiente paso no agenda nada
    const before = await estado(store);
    expect(await (await get(sig)).text()).toContain("Siguiente paso");
    expect(await estado(store)).toBe(before);
    const done = await (await post(sig, { opcion: "paso" })).text();
    expect(done).toContain("Listo");
    const pend = await store.listNextActions({ companyId: fx.ids["20100000001"], estado: "pendiente" });
    expect(pend).toHaveLength(1);
    expect(pend[0]).toMatchObject({ tipo: "llamar", intento: 2 });
    expect(limaDateKey(pend[0].dueAt)).toBe(limaDateKey(addDays(new Date(), 1)));
    // segundo toque del siguiente paso: nada nuevo
    expect(await (await post(sig, { opcion: "paso" })).text()).toContain("Ya lo registraste");
    expect(await store.listNextActions({ companyId: fx.ids["20100000001"], estado: "pendiente" })).toHaveLength(1);
  });

  it("el enlace del siguiente paso no sirve para otra tarea ni otra opción inventada", async () => {
    const html = await (await post(tok(fx.frank, `na:${fx.llamar}`, "hecho"))).text();
    const sig = /action="\/r\/([A-Za-z0-9_.-]+)"/.exec(html)![1];
    expect(await (await post(sig, { opcion: "inventada" })).text()).toContain("Elige una opción");
    // sin interés sin motivo válido: no cierra nada
    expect(await (await post(sig, { opcion: "sin_interes", motivo: "x" })).text()).toContain("motivo");
    expect(await store.listNextActions({ companyId: fx.ids["20100000001"], estado: "pendiente" })).toHaveLength(0);
    // un "siguiente paso" firmado para una tarea pendiente (no registrada) no vale
    expect((await post(tok(fx.frank, `na:${fx.whatsapp}`, "hecho", 72, "abc~s"), { opcion: "paso" })).status).toBe(404);
  });

  it("Mañana: la misma tarea a mañana a la misma hora (con hora) y sin hora si no tenía", async () => {
    await post(tok(fx.frank, `na:${fx.whatsapp}`, "manana"));
    const w = (await store.getNextAction(fx.whatsapp))!;
    expect(w.estado).toBe("pendiente");
    expect(w.conHora).toBe(true);
    expect(w.dueAt.getTime()).toBe(at("11:30", limaDateKey(addDays(new Date(), 1))).getTime());
    await post(tok(fx.frank, `na:${fx.libre}`, "manana"));
    const l = (await store.getNextAction(fx.libre))!;
    expect(l.conHora).toBe(false);
    expect(limaDateKey(l.dueAt)).toBe(limaDateKey(addDays(new Date(), 1)));
  });

  it("tarea sin resultados (tarea libre): Hecho la cierra como 'hecha'", async () => {
    const html = await (await post(tok(fx.frank, `na:${fx.libre}`, "hecho"))).text();
    expect(html).toContain("Listo");
    expect(await store.getNextAction(fx.libre)).toMatchObject({ estado: "hecha", resultado: "hecha" });
  });

  it("tarea derivada (cita sin fila): Sí, fui crea la fila, la cierra 'realizada' y la cita queda realizada", async () => {
    const t = tok(fx.frank, `cita:${fx.citaSinFila}`, "fui");
    expect(await (await get(t)).text()).toContain("MOVIL BUS SAC");
    const html = await (await post(t)).text();
    expect(html).toContain("Visita: Realizada");
    expect((await store.getAppointment(fx.citaSinFila))?.estado).toBe("realizada");
    const [row] = await store.listNextActions({ appointmentIds: [fx.citaSinFila] });
    expect(row).toMatchObject({ estado: "hecha", resultado: "realizada" });
    // de nuevo: ya registrado (no crea otra fila)
    expect(await (await post(t)).text()).toContain("Ya lo registraste");
    expect(await store.listNextActions({ appointmentIds: [fx.citaSinFila] })).toHaveLength(1);
  });

  it("No fui sin motivo válido o con fecha pasada: lo pide de nuevo y no cambia nada", async () => {
    const t = tok(fx.frank, `na:${fx.visita}`, "no_fui");
    const before = await estado(store);
    expect(await (await post(t, { motivo: "inventado" })).text()).toContain("Elige qué pasó");
    expect(await (await post(t, { motivo: "no_llegue", cuando: "fecha", fecha: "2020-01-01" })).text()).toContain("Esa fecha ya pasó");
    expect(await estado(store)).toBe(before);
  });

  it("los usos de la página no dan sesión: con o sin cookie del portal la respuesta no fija cookies", async () => {
    const res = await get(tok(fx.frank, `na:${fx.llamar}`, "hecho"), { cookie: `${SESSION_COOKIE}=algo` });
    expect(res.headers.get("set-cookie")).toBeNull();
    const p = await proxy(new NextRequest(`${BASE}/${tok(fx.frank, `na:${fx.llamar}`, "hecho")}`, { headers: { cookie: `${SESSION_COOKIE}=algo`, "x-forwarded-for": "198.51.100.7" } }));
    expect(p.headers.get("set-cookie")).toBeNull();
    expect(p.headers.get("x-robots-tag")).toContain("noindex");
    expect(p.headers.get("referrer-policy")).toBe("no-referrer");
  });
});

/** Lo que deja "No fui" / "Reprogramar" (sin ids de actividad, horas de registro ni canal). */
async function huella(s: PortalStore, f: Fx) {
  const companyId = f.ids["20100000003"];
  const citas = (await s.listAppointments({})).filter((a) => a.companyId === companyId).map((a) => ({ id: a.id, estado: a.estado, startsAt: a.startsAt.toISOString(), lugar: a.lugar, opp: a.opportunityId }));
  const acciones = (await s.listNextActions({ companyId })).map((a) => ({ id: a.id, tipo: a.tipo, estado: a.estado, resultado: a.resultado, motivo: a.motivo, dueAt: a.dueAt.toISOString(), conHora: a.conHora, appointmentId: a.appointmentId, intento: a.intento, esPaso: a.esPaso }));
  const actividades = (await s.listActivities({ companyIds: [companyId] })).map((a) => ({ tipo: a.tipo, texto: a.texto, data: a.data }));
  const opps = (await s.listOpportunities({})).filter((o) => o.companyId === companyId).map((o) => ({ etapa: o.etapa, closed: !!o.closedAt }));
  return { citas, acciones, actividades, opps };
}

describe("No fui y Reprogramar desde el correo = desde la Agenda", () => {
  async function dosCaminos(porAgenda: (f: Fx) => Promise<unknown>, porCorreo: (f: Fx) => Promise<Response>) {
    store = JsonPortalStore.memory();
    const fa = await fixture(store);
    sessionUser = fa.frank;
    await porAgenda(fa);
    const agendaStore = store;
    store = JsonPortalStore.memory();
    const fc = await fixture(store);
    const res = await porCorreo(fc);
    expect(res.status).toBe(200);
    const a = await huella(agendaStore, fa);
    const c = await huella(store, fc);
    expect(c).toEqual(a);
    // la actividad de esa visita: misma, salvo el canal (el Tablero distingue lo resuelto desde el correo)
    const canal = async (s: PortalStore, f: Fx) => (await s.listActivities({ companyIds: [f.ids["20100000003"]] })).find((x) => (x.data as { nextActionId?: number }).nextActionId === f.visita)?.canal;
    expect(await canal(agendaStore, fa)).toBe("portal");
    expect(await canal(store, fc)).toBe("correo");
    return { a, html: await res.text() };
  }

  it("No fui con motivo y nueva fecha", async () => {
    const { a, html } = await dosCaminos(
      (f) => agenda.noFuiAction({ key: `na:${f.visita}`, motivo: "cliente_cancelo", nueva: { cuando: "manana", hora: "16:00" } }),
      (f) => post(tok(f.frank, `na:${f.visita}`, "no_fui"), { motivo: "cliente_cancelo", cuando: "manana", hora: "16:00" }),
    );
    expect(a.citas.map((c) => c.estado)).toEqual(["no_realizada", "programada"]);
    expect(html).toContain("Visita no realizada: El cliente canceló");
  });

  it("No fui sin nueva fecha", async () => {
    const { a } = await dosCaminos(
      (f) => agenda.noFuiAction({ key: `na:${f.visita}`, motivo: "no_llegue", nueva: null }),
      (f) => post(tok(f.frank, `na:${f.visita}`, "no_fui"), { motivo: "no_llegue", cuando: "no" }),
    );
    expect(a.citas.map((c) => c.estado)).toEqual(["no_realizada"]);
  });

  it("Reprogramar con fecha y hora", async () => {
    const day = limaDateKey(addDays(new Date(), 3));
    const { a, html } = await dosCaminos(
      (f) => agenda.reprogramarAction({ key: `na:${f.visita}`, cuando: "fecha", fecha: day, hora: "09:30" }),
      (f) => post(tok(f.frank, `na:${f.visita}`, "reprogramar"), { cuando: "fecha", fecha: day, hora: "09:30" }),
    );
    expect(a.citas.map((c) => c.estado)).toEqual(["reprogramada", "programada"]);
    expect(a.acciones.map((x) => x.estado)).toEqual(["reprogramada", "pendiente"]);
    expect(html).toContain("Visita reprogramada");
  });
});

describe("la lógica directa (resolver) con calendario simulado", () => {
  it("Reprogramar manda al calendario la cita vieja y la nueva (como la Agenda)", async () => {
    const changes: string[] = [];
    const calendar = () => async (c: { kind: string; anterior: { id: number }; nueva: { id: number } | null }) => (changes.push(`${c.kind}:${c.anterior.id}->${c.nueva?.id ?? "-"}`), ["📅 invitación actualizada"]);
    const v = await confirmarEnlace(store, tok(fx.frank, `na:${fx.visita}`, "reprogramar"), { cuando: "manana", hora: "10:00" }, { env, calendar: calendar as never });
    expect(v.kind).toBe("listo");
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatch(/^reprogramar:\d+->\d+$/);
    if (v.kind === "listo") expect(v.texto).toContain("invitación actualizada");
  });
});
