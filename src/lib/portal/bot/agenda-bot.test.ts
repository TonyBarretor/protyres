/**
 * Corrida M (bot) — la Agenda por WhatsApp, por texto y por voz (transcripciones inyectadas, varias notas seguidas):
 * programar cada tipo con confirmación y "Reemplaza", registrar el resultado dentro del reporte (cierra el paso, cuenta
 * los intentos, propone el siguiente), sin interés con motivo, `agenda`/`pendientes`/`sin paso`, y la visita que no se
 * hizo o se reprograma por el comando `cita`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { InboundMessage } from "../../whatsapp/webhook";
import { scheduleNextAction } from "../agenda/schedule";
import { JsonPortalStore } from "../store";
import type { Company, NextAction } from "../store/types";
import { routePortal } from ".";
import { configureReportBot } from "./report";
import { getPending } from "./state";

// miércoles 11/11/2026 09:00 en Lima
const NOW = new Date("2026-11-11T14:00:00Z");
const FRANK = "51900000001";
const OTRO = "51900000003";
const ENV = { PORTAL_BASE_URL: "https://portal.example.pe", PORTAL_SESSION_SECRET: "test-secret-0123456789abcdef", DEEPGRAM_API_KEY: "dg-test", LLM_DISABLED: "1" };

let store: JsonPortalStore;
let out: string[];
let frankId: number;
let otroId: number;
let ids: Record<string, number>;
let queue: string[];
let seq = 0;
const saved: Record<string, string | undefined> = {};

const RUC = { ancro: "20999100001", movil: "20999100002", prisma: "20999100003", civa: "20999100004", ajena: "20999100005" };

beforeEach(async () => {
  for (const k of ["LLM_DISABLED", "VOICE_DISABLED"]) saved[k] = process.env[k];
  process.env.LLM_DISABLED = "1";
  delete process.env.VOICE_DISABLED;
  store = JsonPortalStore.memory();
  out = [];
  queue = [];
  frankId = (await store.upsertUser({ nombre: "Frank Rodríguez", whatsapp: FRANK, rol: "vendedor" })).id;
  otroId = (await store.upsertUser({ nombre: "Otro Vendedor", whatsapp: OTRO, rol: "vendedor" })).id;
  const r = await store.upsertCompanies([
    { ruc: RUC.ancro, razonSocial: "ANCRO S.R.L.", unidades: 40 },
    { ruc: RUC.movil, razonSocial: "MOVIL BUS S.A.C", unidades: 60 },
    { ruc: RUC.prisma, razonSocial: "PRISMA CONTRATISTAS GENERALES S.A.C.", unidades: 25 },
    { ruc: RUC.civa, razonSocial: "TURISMO CIVA S.A.C.", unidades: 300 },
    { ruc: RUC.ajena, razonSocial: "EXPRESO AJENO S.A.", unidades: 10 },
  ]);
  ids = r.ids;
  for (const k of ["ancro", "movil", "prisma"] as const) await store.setOwner(ids[RUC[k]], frankId);
  await store.setOwner(ids[RUC.ajena], otroId);
  await store.addContact({ companyId: ids[RUC.ancro], nombre: "Carlos Quispe", cargo: "jefe de flota", telefono: "987654321", email: null, createdBy: frankId });
  const deepgramFetch = (async () => {
    const transcript = queue.shift();
    if (transcript === undefined) throw new Error("cola de transcripciones vacía");
    return new Response(JSON.stringify({ metadata: { duration: 2 }, results: { channels: [{ alternatives: [{ transcript, confidence: 0.9 }] }] } }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  configureReportBot({ llm: null, deepgramFetch, downloadMedia: async () => ({ data: Buffer.from("OggS-fake"), mimeType: "audio/ogg" }), logMessage: async () => undefined });
});

afterEach(() => {
  configureReportBot(null);
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

async function send(text: string, opts: { now?: Date; from?: string } = {}): Promise<string> {
  const before = out.length;
  await routePortal({ from: opts.from ?? FRANK, text, store, now: opts.now ?? NOW, env: ENV, reply: async (b) => void out.push(b), sendDocument: async () => undefined });
  return out.slice(before).join("\n");
}

/** Nota de voz con su transcripción inyectada (como la devolvería Deepgram). */
async function voz(transcript: string, opts: { now?: Date } = {}): Promise<string> {
  queue.push(transcript);
  const id = `aud-${++seq}`;
  const msg: InboundMessage = { id: `wamid.v${seq}`, from: FRANK, timestamp: "1", type: "audio", forwarded: false, media: { id, mimeType: "audio/ogg" } };
  const before = out.length;
  await routePortal({ from: FRANK, text: "", msg, store, now: opts.now ?? NOW, env: ENV, reply: async (b) => void out.push(b), sendDocument: async () => undefined });
  return out.slice(before).join("\n");
}

const rows = async (key: keyof typeof RUC): Promise<NextAction[]> => (await store.listNextActions({ companyId: ids[RUC[key]] })).sort((a, b) => a.id - b.id);
const pendiente = async (key: keyof typeof RUC) => (await rows(key)).filter((r) => r.estado === "pendiente");
const iso = (d: Date | null | undefined) => d?.toISOString();
const company = async (key: keyof typeof RUC): Promise<Company> => (await store.getCompany(ids[RUC[key]]))!;

describe("programar por texto", () => {
  it("llamar con día y hora: confirma con botones y guarda el paso (origen bot)", async () => {
    const c = await send("llamar a Ancro mañana a las 10");
    expect(c).toContain("*Llamar* a *ANCRO*");
    expect(c).toContain("¿Lo agendo?");
    expect(await pendiente("ancro")).toHaveLength(0); // aún no
    const r = await send("sí");
    expect(r).toContain("🗓️ Llamar a *ANCRO S.R.L.*");
    expect(r).toContain("Lo verás en tu *agenda* y en el resumen de la mañana");
    const [a] = await pendiente("ancro");
    expect(a).toMatchObject({ tipo: "llamar", conHora: true, origen: "bot", userId: frankId, esPaso: true });
    expect(iso(a.dueAt)).toBe("2026-11-12T15:00:00.000Z");
    expect(await getPending(store, FRANK, NOW)).toBeNull();
  });

  it("WhatsApp, correo y otra acción a la misma empresa: dice qué reemplaza y la anterior queda reemplazada", async () => {
    await send("llamar a Ancro mañana a las 10");
    await send("sí");
    const c = await send("escribirle por WhatsApp a Ancro el viernes");
    expect(c).toContain("*WhatsApp* a *ANCRO*");
    expect(c).toMatch(/Reemplaza: Llamar · jue/);
    await send("sí");
    const all = await rows("ancro");
    expect(all.map((r) => [r.tipo, r.estado])).toEqual([
      ["llamar", "reemplazada"],
      ["whatsapp", "pendiente"],
    ]);
    expect(all[1].conHora).toBe(false);

    await send("correo a Prisma en 3 días");
    await send("sí");
    const [p] = await pendiente("prisma");
    expect(p).toMatchObject({ tipo: "correo", conHora: false });
    expect(iso(p.dueAt)).toBe("2026-11-14T14:00:00.000Z"); // sábado 09:00 de Lima (sin hora)
  });

  it("recuérdame … a una empresa sin dueño: avisa que se asigna, dice cómo llega el recordatorio y la asigna", async () => {
    const c = await send("recuérdame llamar a Civa el lunes");
    expect(c).toContain("La empresa no tiene dueño: quedará asignada a ti.");
    const r = await send("sí");
    expect(r).toContain("La empresa quedó asignada a ti.");
    expect(r).toContain("WhatsApp solo me deja escribirte si me escribiste en las últimas 24 h");
    expect((await company("civa")).ownerUserId).toBe(frankId);
    const [a] = await pendiente("civa");
    expect(iso(a.dueAt)).toBe("2026-11-16T14:00:00.000Z");
  });

  it("tarea libre: con la empresa nombrada, no reemplaza el paso pendiente", async () => {
    await send("correo a Prisma en 3 días");
    await send("sí");
    const c = await send("recuérdame llevar muestras a Prisma el lunes");
    expect(c).toContain("*Tarea*: llevar muestras a Prisma (*PRISMA CONTRATISTAS GENERALES*)");
    expect(c).not.toContain("Reemplaza");
    const r = await send("sí");
    expect(r).toContain("✅ Tarea");
    const pend = await pendiente("prisma");
    expect(pend.map((x) => [x.tipo, x.esPaso])).toEqual([
      ["correo", true],
      ["libre", false],
    ]);
    expect(pend[1].nota).toBe("llevar muestras a Prisma");
  });

  it("cambiar la fecha antes de guardar, *no* no guarda nada, y la empresa de otro vendedor no se agenda", async () => {
    await send("llamar a Ancro mañana a las 10");
    const c = await send("cambiar fecha");
    expect(c).toContain("¿Para cuándo llamar a *ANCRO*?");
    const c2 = await send("el viernes a las 4pm");
    expect(c2).toMatch(/\*Llamar\* a \*ANCRO\* — \*vie/);
    await send("no");
    expect(await rows("ancro")).toHaveLength(0);
    expect(await send("llamar a Expreso Ajeno mañana")).toContain("es de Otro Vendedor: no puedo agendártela");
    expect(await send("llamar a Ancro el 1/1/2020")).toContain("ya pasó");
  });

  it("visitar a … sigue por `cita` (cita, invitación y paso visita)", async () => {
    const r = await send("visitar a Ancro el viernes 10am");
    expect(r).toContain("📅 Cita con *ANCRO S.R.L.*");
    const [appt] = await store.listAppointments({ companyId: ids[RUC.ancro] });
    expect(iso(appt.startsAt)).toBe("2026-11-13T15:00:00.000Z");
    const [a] = await pendiente("ancro");
    expect(a).toMatchObject({ tipo: "visita", appointmentId: appt.id });
  });
});

describe("programar por voz (una nota o varias seguidas)", () => {
  it("todo en una nota", async () => {
    const c = await voz("Escribirle por WhatsApp a Movil Bus el viernes.");
    expect(c).toContain("🎙️ Entendí");
    expect(c).toContain("*WhatsApp* a *MOVIL BUS*");
    await voz("Sí.");
    const [a] = await pendiente("movil");
    expect(a).toMatchObject({ tipo: "whatsapp" });
  });

  it("falta la fecha: la pregunta y la respuesta va por voz; la confirmación también", async () => {
    expect(await voz("Llamar a Ancro.")).toContain("¿Para cuándo llamar a *ANCRO*?");
    expect(await voz("El viernes a las diez.")).toContain("*Llamar* a *ANCRO* — *vie");
    await voz("Sí, agéndalo.");
    const [a] = await pendiente("ancro");
    expect(iso(a.dueAt)).toBe("2026-11-13T15:00:00.000Z");
  });

  it("falta la empresa: la pregunta y la respuesta va por voz", async () => {
    expect(await voz("Recuérdame llamar mañana a las once.")).toContain("¿A qué empresa?");
    expect(await voz("A Movil Bus.")).toContain("*Llamar* a *MOVIL BUS*");
    await send("sí");
    const [a] = await pendiente("movil");
    expect(iso(a.dueAt)).toBe("2026-11-12T16:00:00.000Z");
  });

  it("correo en tres días, dictado", async () => {
    await voz("Correo a Prisma en tres días.");
    await voz("Sí.");
    expect((await pendiente("prisma"))[0]).toMatchObject({ tipo: "correo" });
  });
});

async function pasoLlamar(key: keyof typeof RUC, dueAt = new Date("2026-11-11T05:00:00Z")): Promise<NextAction> {
  const r = await scheduleNextAction(store, { companyId: ids[RUC[key]], tipo: "llamar", user: { id: frankId, nombre: "Frank Rodríguez", rol: "vendedor" }, dueAt, conHora: false, origen: "ficha", now: NOW });
  if (!r.ok) throw new Error(r.text);
  return r.action;
}

describe("registrar el resultado dentro del reporte", () => {
  it("llamé a Ancro, no contestó: cierra el paso (una sola actividad), cuenta el intento y propone volver a llamar", async () => {
    const paso = await pasoLlamar("ancro");
    expect(await send("llamé a Ancro, no contestó")).toContain("Reporte de llamada");
    const g = await send("sí");
    expect(g).toContain("✔ Guardado: llamada — *ANCRO*");
    expect(g).toContain("• Llamar: *No contestó* — 1.er intento de llamada sin respuesta");
    expect(g).toContain("Propongo: *Volver a llamar mañana*");
    const closed = (await store.getNextAction(paso.id))!;
    expect(closed).toMatchObject({ estado: "hecha", resultado: "no_contesto", intento: 1 });
    const acts = (await store.listActivities({ companyId: ids[RUC.ancro] })).filter((a) => a.data && "nextActionId" in a.data);
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({ tipo: "llamada" });
    expect(acts[0].data).toMatchObject({ nextActionId: paso.id, tipoAccion: "llamar", resultado: "no_contesto", intento: 1 });

    expect(await send("sí")).toContain("🗓️ Llamar a *ANCRO S.R.L.*");
    const [next] = await pendiente("ancro");
    expect(next).toMatchObject({ tipo: "llamar", intento: 2 });
    expect(iso(next.dueAt)).toBe("2026-11-12T14:00:00.000Z");
  });

  it("4 intentos sin respuesta: sugiere otro canal o soltar; *Soltar empresa* la deja sin dueño", async () => {
    await pasoLlamar("ancro");
    for (let i = 1; i <= 3; i++) {
      await send("llamé a Ancro, no contestó");
      await send("sí");
      await send("sí");
    }
    await send("llamé a Ancro, no contestó");
    const g = await send("sí");
    expect(g).toContain("4.to intento de llamada sin respuesta");
    expect(g).toContain("Van 4 intentos sin respuesta");
    expect(g).toContain("*soltar*");
    expect(await send("soltar")).toContain("Solté *ANCRO S.R.L.*");
    expect((await company("ancro")).ownerUserId).toBeNull();
  });

  it("le escribí a Civa y respondió…: sin paso agendado igual registra el WhatsApp (tarea creada y cerrada)", async () => {
    await store.setOwner(ids[RUC.civa], frankId);
    const d = await send("le escribí a Civa y respondió que lo vea con el gerente");
    expect(d).not.toContain("¿Fue una *visita*");
    const g = await send("sí");
    expect(g).toContain("✔ Guardado: WhatsApp — *TURISMO CIVA*");
    expect(g).toContain("• WhatsApp: *Respondió*");
    const [done] = await rows("civa");
    expect(done).toMatchObject({ tipo: "whatsapp", estado: "hecha", resultado: "respondio" });
    const [act] = (await store.listActivities({ companyId: ids[RUC.civa] })).filter((a) => a.data && "nextActionId" in a.data);
    expect(act.tipo).toBe("whatsapp");
    expect(g).toContain("¿Qué sigue con *TURISMO CIVA*?");
  });

  it("contestó -> elegir: *Sin interés* pide el motivo con un toque y cierra la oportunidad como perdida", async () => {
    await pasoLlamar("ancro");
    await store.createOpportunity({ companyId: ids[RUC.ancro], ownerUserId: frankId });
    await send("llamé a Ancro, hablé con el jefe de flota");
    const g = await send("sí");
    expect(g).toContain("• Llamar: *Contestó*");
    expect(g).toContain("*4.* Sin interés");
    expect(await send("4")).toContain("¿Por qué no le interesa a *ANCRO*?");
    // (escrito, "precio" solo es un comando del cotizador: el botón manda el número; "por el precio" también vale)
    expect(await send("por el precio")).toContain("Oportunidad perdida (motivo: Precio)");
    const opp = (await store.listOpportunities({ companyId: ids[RUC.ancro] }))[0];
    expect(opp).toMatchObject({ etapa: "cerrado_perdido", motivoPerdida: "precio" });
  });

  it("contestó -> elegir: otra fecha y tipo dichos (\"WhatsApp el viernes\")", async () => {
    await pasoLlamar("ancro");
    await send("llamé a Ancro, contestó");
    expect(await send("sí")).toContain("¿Qué sigue con *ANCRO*?");
    expect(await send("WhatsApp el viernes")).toContain("🗓️ WhatsApp a *ANCRO S.R.L.*");
    expect((await pendiente("ancro"))[0]).toMatchObject({ tipo: "whatsapp" });
  });

  it("sin interés dicho con su motivo en el mismo reporte", async () => {
    await pasoLlamar("ancro");
    await store.createOpportunity({ companyId: ids[RUC.ancro], ownerUserId: frankId });
    await send("llamé a Ancro, no le interesa, ya tiene proveedor");
    const g = await send("sí");
    expect(g).toContain("Oportunidad perdida (motivo: Ya tiene proveedor)");
    expect(g).not.toContain("¿Qué sigue");
  });

  it("por voz: el reporte, el sí y el siguiente paso (tres notas seguidas)", async () => {
    const paso = await pasoLlamar("ancro");
    expect(await voz("Llamé a Ancro, no contestó.")).toContain("Reporte de llamada");
    expect(await voz("Sí.")).toContain("Propongo: *Volver a llamar mañana*");
    expect((await store.getNextAction(paso.id))!.resultado).toBe("no_contesto");
    expect(await voz("Mejor el viernes.")).toContain("🗓️ Llamar a *ANCRO S.R.L.*");
    const [next] = await pendiente("ancro");
    expect(iso(next.dueAt)).toBe("2026-11-13T14:00:00.000Z");
    expect(next.intento).toBe(2);
  });
});

describe("agenda, pendientes y sin paso", () => {
  it("agenda (= hoy): los contactos de hoy por tipo con su avance; enlace a /portal/agenda", async () => {
    await pasoLlamar("ancro", new Date("2026-11-11T20:00:00Z"));
    await scheduleNextAction(store, { companyId: ids[RUC.movil], tipo: "whatsapp", user: { id: frankId, nombre: "Frank", rol: "vendedor" }, dueAt: new Date("2026-11-11T14:00:00Z"), conHora: false, origen: "ficha", now: NOW });
    const r = await send("agenda");
    expect(r).toContain("📅 *Agenda*");
    expect(r).toContain("*Tus contactos de hoy*");
    expect(r).toContain("📞 Llamadas: 0 de 1");
    expect(r).toContain("💬 WhatsApp: 0 de 1");
    expect(r).toContain("• MOVIL BUS");
    expect(r).toContain("https://portal.example.pe/portal/agenda");
    expect(await send("hoy")).toContain("*Tus contactos de hoy*");
  });

  it("pendientes: lo atrasado con sus días; sin paso: las empresas sin próxima acción", async () => {
    await pasoLlamar("ancro", new Date("2026-11-09T14:00:00Z"));
    const p = await send("pendientes");
    expect(p).toContain("⚠️ *Atrasadas* (1)");
    expect(p).toMatch(/Llamar \*ANCRO\*.*hace 2 días/);
    const s = await send("sin paso");
    expect(s).toContain("🧭 *Sin próximo paso*");
    expect(s).toContain("• MOVIL BUS");
    expect(s).not.toContain("• ANCRO");
    expect(await send("pendientes", { from: OTRO })).toContain("No tienes nada atrasado");
  });
});

// Corrida U (agendar): los cuatro canales se agendan a pocos minutos (dentro de la ventana del aviso previo), se
// reprograman y se cierran igual que antes (el formulario del portal cambió; el bot no).
describe("los cuatro canales: agendar a pocos minutos, reprogramar y cerrar", () => {
  const min = (n: number) => new Date(NOW.getTime() + n * 60_000).toISOString();

  it("llamada: en 10 minutos → reprogramada a mañana 10:00 → cerrada con el reporte", async () => {
    expect(await send("llamar a Ancro en 10 minutos")).toContain("¿Lo agendo?");
    expect(await send("sí")).toContain("🗓️ Llamar a *ANCRO S.R.L.*");
    const [a] = await pendiente("ancro");
    expect(a).toMatchObject({ tipo: "llamar", conHora: true });
    expect(iso(a.dueAt)).toBe(min(10));
    expect(await send("llamar a Ancro mañana a las 10")).toMatch(/Reemplaza: Llamar · /);
    await send("sí");
    const [b] = await pendiente("ancro");
    expect(iso(b.dueAt)).toBe("2026-11-12T15:00:00.000Z");
    expect((await store.getNextAction(a.id))!.estado).toBe("reemplazada");
    await send("llamé a Ancro, no contestó");
    expect(await send("sí")).toContain("• Llamar: *No contestó*");
    expect((await store.getNextAction(b.id))!.estado).toBe("hecha");
  });

  it("WhatsApp: en 5 minutos → el viernes → cerrado", async () => {
    await send("whatsapp a Movil Bus dentro de 5 minutos");
    await send("sí");
    const [a] = await pendiente("movil");
    expect(a).toMatchObject({ tipo: "whatsapp", conHora: true });
    expect(iso(a.dueAt)).toBe(min(5));
    expect(await send("escribirle por WhatsApp a Movil Bus el viernes")).toMatch(/Reemplaza: WhatsApp · /);
    await send("sí");
    const [b] = await pendiente("movil");
    expect(b.conHora).toBe(false);
    await send("le escribí a Movil Bus por whatsapp, no responde");
    expect(await send("sí")).toContain("• WhatsApp: *Sin respuesta*");
    expect((await store.getNextAction(b.id))!.estado).toBe("hecha");
  });

  it("correo: en media hora → en 3 días → cerrado", async () => {
    await send("correo a Prisma en media hora");
    await send("sí");
    const [a] = await pendiente("prisma");
    expect(a).toMatchObject({ tipo: "correo", conHora: true });
    expect(iso(a.dueAt)).toBe(min(30));
    expect(await send("correo a Prisma en 3 días")).toMatch(/Reemplaza: Correo · /);
    await send("sí");
    const [b] = await pendiente("prisma");
    await send("le escribí un correo a Prisma, no responde");
    expect(await send("sí")).toContain("• Correo: *Sin respuesta*");
    expect((await store.getNextAction(b.id))!.estado).toBe("hecha");
  });

  it("visita: hoy en unos minutos (cita) → reprogramada al lunes → realizada con el reporte", async () => {
    await store.setOwner(ids[RUC.civa], frankId);
    expect(await send("cita Civa hoy a las 9:15")).toContain("📅 Cita con *TURISMO CIVA");
    const [a] = await pendiente("civa");
    expect(a).toMatchObject({ tipo: "visita", conHora: true });
    expect(iso(a.dueAt)).toBe(min(15));
    expect(await send("reprogramar visita de Civa al lunes")).toContain("¿A qué hora");
    expect(await send("10am")).toContain("🔁 Reprogramé la visita a *TURISMO CIVA");
    const [b] = await pendiente("civa");
    expect(iso(b.dueAt)).toBe("2026-11-16T15:00:00.000Z");
    // el reporte de la visita la cierra aunque llegue antes de la hora reprogramada (como en el guion, con el reloj real)
    await send("Visité Civa, hablé con el jefe de flota, quieren cotización");
    await send("sí");
    expect((await store.getNextAction(b.id))!.estado).toBe("hecha");
  });
});

describe("visita que no se hizo y reprogramar (comando `cita`)", () => {
  async function visitaPasada(key: keyof typeof RUC, startsAt = new Date("2026-11-10T15:00:00Z")) {
    const appt = await store.addAppointment({ companyId: ids[RUC[key]], userId: frankId, startsAt, lugar: "su base de Ate", conTecnico: false, estado: "programada" });
    await store.createNextAction({ companyId: ids[RUC[key]], userId: frankId, tipo: "visita", dueAt: startsAt, conHora: true, origen: "bot", appointmentId: appt.id, createdBy: frankId, at: NOW }, { replacePending: true });
    return appt;
  }

  it("no fui a Prisma, reprográmala para el viernes a las 10: pide el motivo y crea la nueva (la vieja queda en el historial)", async () => {
    const old = await visitaPasada("prisma");
    expect(await send("no fui a Prisma, reprográmala para el viernes a las 10")).toContain("¿Qué pasó con la visita a *PRISMA");
    const r = await send("no me recibieron");
    expect(r).toContain("*no realizada* (No me recibieron)");
    expect(r).toContain("📅 Nueva visita: *");
    const appts = (await store.listAppointments({ companyId: ids[RUC.prisma] })).sort((a, b) => a.id - b.id);
    expect(appts.map((a) => [a.id === old.id, a.estado])).toEqual([
      [true, "no_realizada"],
      [false, "programada"],
    ]);
    expect(iso(appts[1].startsAt)).toBe("2026-11-13T15:00:00.000Z");
    const all = await rows("prisma");
    expect(all.map((x) => [x.tipo, x.estado])).toEqual([
      ["visita", "no_realizada"],
      ["visita", "pendiente"],
    ]);
    expect(all[0].motivo).toBe("no_me_recibieron");
  });

  it("reprogramar visita de Prisma al lunes: pide la hora; la vieja queda reprogramada y se crea otra", async () => {
    const old = await visitaPasada("prisma", new Date("2026-11-12T15:00:00Z"));
    expect(await send("reprogramar visita de Prisma al lunes")).toContain("¿A qué hora");
    const r = await send("10am");
    expect(r).toContain("🔁 Reprogramé la visita a *PRISMA");
    expect(r).toContain("queda en el historial como reprogramada");
    expect((await store.getAppointment(old.id))!.estado).toBe("reprogramada");
    const nueva = (await store.listAppointments({ companyId: ids[RUC.prisma], estado: "programada" }))[0];
    expect(iso(nueva.startsAt)).toBe("2026-11-16T15:00:00.000Z");
  });

  it("la visita de Prisma no se hizo, el cliente canceló: queda registrada y ofrece reprogramar; la nueva fecha crea la cita", async () => {
    const old = await visitaPasada("prisma");
    const r = await send("la visita de Prisma no se hizo, el cliente canceló");
    expect(r).toContain("*no realizada* (El cliente canceló)");
    expect(r).toContain("¿La reprogramo?");
    expect((await store.getAppointment(old.id))!.estado).toBe("no_realizada");
    const c = await send("jueves 4pm");
    expect(c).toContain("📅 Cita con *PRISMA CONTRATISTAS GENERALES S.A.C.*");
    const nueva = (await store.listAppointments({ companyId: ids[RUC.prisma], estado: "programada" }))[0];
    expect(iso(nueva.startsAt)).toBe("2026-11-12T21:00:00.000Z");
    expect((await pendiente("prisma"))[0]).toMatchObject({ tipo: "visita", appointmentId: nueva.id });
  });

  it("varias visitas abiertas: pregunta cuál", async () => {
    await visitaPasada("prisma", new Date("2026-11-09T15:00:00Z"));
    const second = await store.addAppointment({ companyId: ids[RUC.prisma], userId: frankId, startsAt: new Date("2026-11-10T20:00:00Z"), estado: "programada" });
    expect(await send("no fui a Prisma, el cliente canceló")).toContain("tiene 2 visitas abiertas. ¿Cuál?");
    expect(await send("2")).toContain("*no realizada*");
    expect((await store.getAppointment(second.id))!.estado).toBe("no_realizada");
  });

  it("por voz, en dos notas: no fui con el motivo, y la nueva fecha dictada", async () => {
    const old = await visitaPasada("prisma");
    expect(await voz("No fui a Prisma, el cliente canceló.")).toContain("¿La reprogramo?");
    expect(await voz("El viernes a las diez.")).toContain("📅 Cita con *PRISMA");
    expect((await store.getAppointment(old.id))!.estado).toBe("no_realizada");
    expect((await store.listAppointments({ companyId: ids[RUC.prisma], estado: "programada" }))).toHaveLength(1);
  });

  it("`cita no fui …` y `cita reprogramar …` van al mismo camino", async () => {
    await visitaPasada("prisma", new Date("2026-11-12T15:00:00Z"));
    expect(await send("cita reprogramar prisma lunes 10am")).toContain("🔁 Reprogramé la visita");
  });
});

describe("resumen de la mañana (notify/daily.ts)", () => {
  it("trae los contactos del día por tipo y no repite la oportunidad que es su espejo", async () => {
    const { buildDailyDigest } = await import("../notify/daily");
    await store.createOpportunity({ companyId: ids[RUC.ancro], ownerUserId: frankId });
    await pasoLlamar("ancro", new Date("2026-11-11T20:00:00Z")); // hoy (espejo en la oportunidad)
    const frank = (await store.getUser(frankId))!;
    const d = await buildDailyDigest(store, frank, NOW, { businessDays: 3, holidays: [], env: { PORTAL_BASE_URL: "https://portal.example.pe" } });
    expect(d!.text).toContain("*Tus contactos de hoy*\n📞 Llamadas: 0 de 1\n• ANCRO");
    expect(d!.text).not.toContain("*Acciones de hoy*");
    expect(d!.text).toContain("https://portal.example.pe/portal/agenda");
  });
});
