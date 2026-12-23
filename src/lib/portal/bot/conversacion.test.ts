/**
 * Corrida T (parte B) — conversación que no se pierde: el "no entendí" con salida (2b), todo paso pausable, el regreso
 * tras una interrupción, "¿en qué estábamos?" con las tres capas, el contexto corto (2d) y las referencias a la Agenda
 * (2d-bis). Reloj inyectado (routePortal `now`), store en memoria.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { InteractiveMessage } from "../../whatsapp/interactive";
import type { InboundMessage } from "../../whatsapp/webhook";
import { completeNextAction } from "../agenda/complete";
import { scheduleNextAction } from "../agenda/schedule";
import { JsonPortalStore } from "../store";
import type { PortalUser } from "../store/types";
import { routePortal } from ".";
import { parseAgendaRef } from "./agenda-ref-text";
import { parseReferencia } from "./contexto";
import { setConversacionConfig } from "./conversacion-config";
import { resumenTresCapas } from "./donde";
import { esNoRespuesta, pareceNombre } from "./no-entendi";
import { getPausable, registeredPendingKinds, type PortalContext } from "./registry";
import { configureReportBot } from "./report";
import { parsePortalCommand } from "./router";
import { getPending, pausedOf, type PortalConvState } from "./state";

// miércoles 11/11/2026 09:00 en Lima
const NOW = new Date("2026-11-11T14:00:00Z");
const min = (n: number) => new Date(NOW.getTime() + n * 60_000);
const FRANK = "51900000001";
const OTRO = "51900000003";
const ENV = { PORTAL_BASE_URL: "https://portal.example.pe", PORTAL_SESSION_SECRET: "test-secret-0123456789abcdef", LLM_DISABLED: "1" };
const RUC = { zeta: "20999000055", roca: "20999000044", ajena: "20999000033" };

let store: JsonPortalStore;
let out: string[];
let inter: InteractiveMessage[];
let frank: PortalUser;
let otro: PortalUser;
let ids: Record<string, number>;
let seq = 0;
const saved: Record<string, string | undefined> = {};

beforeEach(async () => {
  saved.LLM_DISABLED = process.env.LLM_DISABLED;
  process.env.LLM_DISABLED = "1";
  setConversacionConfig(null);
  store = JsonPortalStore.memory();
  out = [];
  inter = [];
  frank = await store.upsertUser({ nombre: "Frank Rodríguez", whatsapp: FRANK, rol: "vendedor" });
  otro = await store.upsertUser({ nombre: "Otro Vendedor", whatsapp: OTRO, rol: "vendedor" });
  const r = await store.upsertCompanies([
    { ruc: RUC.zeta, razonSocial: "TRANSPORTES ZETA BUS S.A.C.", sector: "pasajeros", departamento: "LIMA", unidades: 40, llantasPiso: 240 },
    { ruc: RUC.roca, razonSocial: "E.T. LA ROCA S.R.L.", sector: "carga", departamento: "LIMA", unidades: 15, llantasPiso: 150 },
    { ruc: RUC.ajena, razonSocial: "EXPRESO AJENO S.A.", sector: "carga", departamento: "LIMA", unidades: 10, llantasPiso: 80 },
  ]);
  ids = r.ids;
  await store.setOwner(ids[RUC.zeta], frank.id);
  await store.setOwner(ids[RUC.roca], frank.id);
  await store.setOwner(ids[RUC.ajena], otro.id);
  configureReportBot({ llm: null, logMessage: async () => undefined });
});

afterEach(() => {
  configureReportBot(null);
  setConversacionConfig(null);
  if (saved.LLM_DISABLED === undefined) delete process.env.LLM_DISABLED;
  else process.env.LLM_DISABLED = saved.LLM_DISABLED;
});

/** Manda un texto (o el id de un botón: `boton`) y devuelve lo que respondió el bot, en un solo texto. */
async function send(text: string, opts: { now?: Date; from?: string; boton?: boolean } = {}): Promise<string> {
  const before = out.length;
  const from = opts.from ?? FRANK;
  const msg: InboundMessage | undefined = opts.boton ? { id: `wamid.b${++seq}`, from, timestamp: "1", type: "interactive", text, interactiveId: `pt:${text}`, forwarded: false } : undefined;
  await routePortal({
    from,
    text,
    msg,
    store,
    now: opts.now ?? NOW,
    env: ENV,
    reply: async (b) => void out.push(b),
    replyInteractive: async (m) => {
      inter.push(m);
      out.push(m.body);
    },
    sendDocument: async () => undefined,
  });
  return out.slice(before).join("\n---\n");
}
const lastButtons = () => {
  const m = inter.at(-1);
  if (!m) return [];
  return m.type === "button" ? m.buttons.map((b) => b.title) : m.sections.flatMap((s) => s.rows.map((r) => r.title));
};
const conv = async (phone = FRANK) => ((await store.getPortalConversation(phone))?.state ?? {}) as PortalConvState;
/** Simula que el último mensaje del vendedor fue hace `minutos` (respecto de `at`). */
async function lastSeen(minutos: number, at = NOW, phone = FRANK): Promise<void> {
  await store.setPortalConversation(phone, { ...(await conv(phone)), lastSeenAt: new Date(at.getTime() - minutos * 60_000).toISOString() });
}
const manana10 = () => new Date("2026-11-12T15:00:00Z"); // jueves 12/11 10:00 de Lima

describe("2b — no entendí con salida", () => {
  it("primer intento: qué esperaba, un ejemplo y *Repetir la pregunta* / *Dejar en pausa* / *Cancelar*; al segundo, las opciones", async () => {
    await send("llamar a zeta bus");
    expect((await getPending(store, FRANK, NOW))?.kind).toBe("agendar_fecha");
    const a = await send("cuando tenga un huequito libre");
    expect(a).toBe("No entendí «cuando tenga un huequito libre». Esperaba para cuándo. Por ejemplo: _mañana a las 10_.");
    expect(lastButtons()).toEqual(["Repetir la pregunta", "Dejar en pausa", "Cancelar"]);
    // el paso sigue pendiente, con lo ya respondido (la empresa)
    const step = await getPending(store, FRANK, NOW);
    expect(step).toMatchObject({ kind: "agendar_fecha", fallos: 1, draft: { companyId: ids[RUC.zeta] } });
    // segundo intento fallido seguido: ya no repite el texto, ofrece las opciones válidas (lista)
    const b = await send("cuando tenga un huequito libre");
    expect(b).toBe("Sigo sin entender «cuando tenga un huequito libre». Esperaba para cuándo: elige una opción.");
    expect(lastButtons()).toEqual(["Hoy", "Mañana", "En 3 días", "Dejar en pausa", "Cancelar"]);
    // una opción de la lista es la respuesta
    const c = await send("mañana", { boton: true });
    expect(c).toContain("*Llamar* a *TRANSPORTES ZETA BUS*");
    expect((await getPending(store, FRANK, NOW))?.kind).toBe("agendar_confirmar");
  });

  it("*Dejar en pausa* lo guarda con lo ya respondido y *Continuar* lo retoma donde quedó", async () => {
    await send("llamar a zeta bus");
    await send("cuando tenga un huequito");
    const p = await send("dejar en pausa", { boton: true });
    expect(p).toBe("⏸ Lo dejé en pausa: agendar llamar a TRANSPORTES ZETA BUS (falta la fecha). Cuando quieras, *continuar*.");
    expect(await getPending(store, FRANK, NOW)).toBeNull();
    const [paused] = pausedOf(await store.getPortalConversation(FRANK));
    expect(paused.step).toMatchObject({ kind: "agendar_fecha", draft: { companyId: ids[RUC.zeta] } });
    expect(paused.step.fallos).toBeUndefined();
    const r = await send(`continuar ${paused.ref}`, { boton: true });
    expect(r).toContain("▶️ Retomo: agendar llamar a TRANSPORTES ZETA BUS.");
    expect(r).toContain("¿Para cuándo?");
    expect((await getPending(store, FRANK, NOW))?.kind).toBe("agendar_fecha");
  });

  it("*Repetir la pregunta* vuelve a preguntar (sin perder lo respondido)", async () => {
    await send(`cita ${RUC.zeta} el viernes`);
    expect((await getPending(store, FRANK, NOW))?.kind).toBe("cita_hora");
    await send("temprano nomás");
    const r = await send("repetir la pregunta", { boton: true });
    expect(r).toContain("¿A qué hora es la cita con *TRANSPORTES ZETA BUS S.A.C.*");
    expect(await getPending(store, FRANK, NOW)).toMatchObject({ kind: "cita_hora" });
    expect((await getPending(store, FRANK, NOW))!.fallos).toBeUndefined();
  });

  it("«no sé», «luego te digo» no se buscan como empresa ni se guardan como dato", async () => {
    await send("llamar mañana a las 10");
    expect((await getPending(store, FRANK, NOW))?.kind).toBe("agendar_empresa");
    const a = await send("la verdad no sé");
    expect(a).toBe("No entendí «la verdad no sé». Esperaba el nombre o el RUC de la empresa. Por ejemplo: _ZBUSS_.");
    expect(a).not.toContain("Encontré");
    expect((await getPending(store, FRANK, NOW))?.kind).toBe("agendar_empresa");
    expect(esNoRespuesta("eh luego te digo")).toBe(true);
    expect(esNoRespuesta("ni idea")).toBe(true);
    expect(esNoRespuesta("ZBUSS")).toBe(false);
    expect(esNoRespuesta("Carlos Quispe")).toBe(false);
  });

  it("decisor: «el que manda» no se guarda como persona", async () => {
    await send(`decisor ${RUC.zeta}`);
    expect((await getPending(store, FRANK, NOW))?.kind).toBe("decisor_nuevo");
    const a = await send("el que manda");
    expect(a).toContain("No entendí «el que manda». Esperaba el nombre del decisor");
    expect(await store.listContacts(ids[RUC.zeta])).toHaveLength(0);
    expect(pareceNombre("Juan Pérez, gerente general, 987654321")).toBe(true);
    expect(pareceNombre("el que manda")).toBe(false);
  });

  it("sin paso: un texto sin nada de pedido recibe el no entendí del portal (no «No encontré ninguna medida»); la cortesía, una línea", async () => {
    const a = await send("qué puedes hacer por mí");
    // integración 2b + 2c: sin modelo (pruebas) el intérprete ofrece los comandos más parecidos con botones
    expect(a).toBe("No entendí «qué puedes hacer por mí». ¿Es alguna de estas? Si no, escribe *ayuda portal* o *en qué estábamos*.");
    expect(lastButtons()).toEqual(["Comandos", "Agenda de hoy", "Pendientes"]);
    expect(a).not.toMatch(/No encontré ninguna medida/);
    expect(await send("gracias")).toBe("👍 Con gusto. Si necesitas algo: *agenda*, *en qué estábamos* o *ayuda portal*.");
  });

  // guion-conversacion (corrida T): "hmm déjame ver un ratito" recibía sugerencias de comandos (Ver ficha, Dirección…)
  it("sin paso: «hmm déjame ver un ratito» es una espera, no un comando: una línea, sin sugerencias ni modelo", async () => {
    const a = await send("hmm déjame ver un ratito");
    expect(a).toBe("👍 Aquí estoy. Cuando quieras: *agenda*, *en qué estábamos* o *ayuda portal*.");
    expect(esNoRespuesta("mmm espera un momento")).toBe(true);
    expect(esNoRespuesta("déjame revisar un toque")).toBe(true);
  });

  it("todo paso con preguntas pendientes es pausable (salvo los menús y la oferta de reprogramar, documentados)", async () => {
    const menus = new Set(["route_choice", "cita_reprogramar", "match", "mejores", "sondeo_menu"]);
    const sinPausa = registeredPendingKinds().filter((k) => !menus.has(k) && !getPausable(k));
    expect(sinPausa).toEqual([]);
    for (const k of ["company_not_found", "company_search", "persona_duda", "lugar_nuevo", "lugar_centro", "decisor_elegir", "decisor_nuevo", "ubicacion_empresa", "modelo_falta_modelo", "modelo_falta_empresa", "sondeo_falta", "sondeo_confirm", "agenda_ref"]) {
      expect(getPausable(k), k).toBeDefined();
    }
  });
});

describe("regreso tras una interrupción", () => {
  it("con un paso a medias: primero «Estábamos en: …» y luego atiende el mensaje", async () => {
    await send("llamar a zeta bus");
    await lastSeen(15);
    const r = await send("mañana a las 10");
    expect(out.at(-2)).toBe("📍 Estábamos en: agendar llamar a TRANSPORTES ZETA BUS, falta la fecha.");
    expect(r).toContain("*Llamar* a *TRANSPORTES ZETA BUS*");
    expect((await getPending(store, FRANK, NOW))?.kind).toBe("agendar_confirmar");
  });

  it("con un proceso en pausa (sin paso en curso): lo ubica con *continuar N*", async () => {
    await send("llamar a zeta bus");
    await send("dejar en pausa");
    await lastSeen(30);
    await send("agenda");
    expect(out.find((o) => o.startsWith("📍 Estábamos en:"))).toBe("📍 Estábamos en: agendar llamar a TRANSPORTES ZETA BUS, falta la fecha (en pausa: *continuar 1*).");
  });

  it("menos de 10 minutos (configurable) no es una interrupción", async () => {
    await send("llamar a zeta bus");
    await lastSeen(5);
    await send("mañana a las 10");
    expect(out.some((o) => o.startsWith("📍"))).toBe(false);
    setConversacionConfig({ interrupcionMinutos: 3 });
    await send("cambiar fecha");
    await lastSeen(5);
    await send("mañana a las 11");
    expect(out.some((o) => o.startsWith("📍 Estábamos en"))).toBe(true);
  });

  it("sin nada a medias: una línea de la Agenda (vencidas o la próxima hora), como mucho una vez cada 3 horas", async () => {
    const r = await scheduleNextAction(store, { companyId: ids[RUC.zeta], tipo: "llamar", user: frank, dueAt: min(-24 * 60), conHora: true, origen: "bot", now: min(-25 * 60) });
    expect(r.ok).toBe(true);
    await scheduleNextAction(store, { companyId: ids[RUC.roca], tipo: "whatsapp", user: frank, dueAt: min(40), conHora: true, origen: "bot", now: min(-60) });
    await lastSeen(60);
    await send("gracias");
    expect(out[0]).toBe("🗓️ En tu Agenda: 1 tarea vencida · WhatsApp E.T. LA ROCA a las 09:40. Escribe *en qué estábamos* para verlas.");
    // otra interrupción una hora después: no se repite (avisoAgendaHoras = 3)
    out = [];
    await lastSeen(30, min(60));
    await send("gracias", { now: min(60) });
    expect(out.some((o) => o.startsWith("🗓️"))).toBe(false);
    // pasadas las 3 horas, sí
    out = [];
    await lastSeen(30, min(200));
    await send("gracias", { now: min(200) });
    expect(out.some((o) => o.startsWith("🗓️ En tu Agenda"))).toBe(true);
  });

  it("la primera vez que escribe (sin hora anterior) no hay aviso; queda anotada la hora", async () => {
    await send("gracias");
    expect(out).toEqual(["👍 Con gusto. Si necesitas algo: *agenda*, *en qué estábamos* o *ayuda portal*."]);
    expect((await conv()).lastSeenAt).toBe(NOW.toISOString());
  });
});

describe("¿en qué estábamos? (tres capas)", () => {
  it("lo a medias en el chat, la empresa reciente, la Agenda de hoy y lo vencido, con botones; no deja el paso atrás", async () => {
    await scheduleNextAction(store, { companyId: ids[RUC.roca], tipo: "llamar", user: frank, dueAt: min(-2 * 24 * 60), conHora: true, origen: "bot", now: min(-3 * 24 * 60) });
    await send(`contacto ${RUC.zeta} jefe de flota 987654321`);
    expect((await getPending(store, FRANK, NOW))?.kind).toBe("contacto_nombre");
    for (const t of ["¿en qué estábamos?", "dónde me quedé", "en qué quedamos", "qué tengo a medias"]) expect(parsePortalCommand(t)?.name, t).toBe("donde");
    const r = await send("¿En qué estábamos?");
    expect(r).toContain("📍 *En qué estábamos*");
    expect(r).toContain("• En curso: contacto de TRANSPORTES ZETA BUS — falta el nombre");
    expect(r).toContain("*Hablábamos de:* TRANSPORTES ZETA BUS");
    expect(r).toContain("*Agenda (vencido y hoy):*");
    expect(r).toMatch(/Llamar \*E\.T\. LA ROCA\* _\(vencida hace 2 días\)_/);
    expect(lastButtons()).toEqual(["Seguir lo en curso", "Llamar E.T. LA ROCA"]);
    // el paso sigue en curso (no pasó a pausa)
    expect((await getPending(store, FRANK, NOW))?.kind).toBe("contacto_nombre");
    expect(pausedOf(await store.getPortalConversation(FRANK))).toHaveLength(0);
  });

  it("un vendedor no ve tareas de otro (ni en «en qué estábamos» ni en el resumen para el intérprete)", async () => {
    await scheduleNextAction(store, { companyId: ids[RUC.ajena], tipo: "llamar", user: otro, dueAt: min(-60), conHora: true, origen: "bot", now: min(-120) });
    await scheduleNextAction(store, { companyId: ids[RUC.zeta], tipo: "llamar", user: frank, dueAt: min(-60), conHora: true, origen: "bot", now: min(-120) });
    const r = await send("en qué estábamos");
    expect(r).toContain("ZETA BUS");
    expect(r).not.toContain("AJENO");
    const ctx = { store, user: frank, from: FRANK, now: NOW, log: () => undefined } as unknown as PortalContext;
    const resumen = await resumenTresCapas(ctx);
    expect(resumen).toContain("TRANSPORTES ZETA BUS");
    expect(resumen).not.toContain("AJENO");
    const r2 = await send("en qué estábamos", { from: OTRO });
    expect(r2).toContain("AJENO");
    expect(r2).not.toContain("ZETA");
  });

  it("sin nada: lo dice y ofrece la agenda", async () => {
    const r = await send("dónde me quedé");
    expect(r).toContain("*En el chat:* nada a medias.");
    expect(r).toContain("*Agenda:* nada vencido ni para hoy.");
  });
});

describe("2d — contexto corto (última empresa, 30 min)", () => {
  it("agéndale una llamada mañana / ¿cuál es su dirección? / su última venta con la empresa de la que veníamos hablando", async () => {
    await send(`empresa ${RUC.zeta}`);
    const a = await send("agéndale una llamada mañana a las 10", { now: min(5) });
    expect(a).toContain("*Llamar* a *TRANSPORTES ZETA BUS*");
    await send("no", { now: min(6) });
    const d = await send("¿cuál es su dirección?", { now: min(7) });
    expect(d).toContain("TRANSPORTES ZETA BUS");
    expect(parseReferencia("su última venta")!.comando("20602221505")).toBe("ultima venta 20602221505");
    expect(parseReferencia("llámale el viernes")!.comando("20602221505")).toBe("llamar a 20602221505 el viernes");
    expect(parseReferencia("visité ZBUSS")).toBeNull();
  });

  it("«ese que te dije» respondiendo «¿a qué empresa?» es la del contexto (no se busca en el padrón)", async () => {
    await send(`empresa ${RUC.roca}`);
    await send("llamar mañana a las 10", { now: min(1) });
    expect((await getPending(store, FRANK, min(1)))?.kind).toBe("agendar_empresa");
    const r = await send("a ese que te dije", { now: min(2) });
    expect(r).toContain("*Llamar* a *E.T. LA ROCA*");
  });

  it("una referencia con un paso en curso: el paso pasa a pausa y se atiende con la empresa del contexto", async () => {
    await send(`empresa ${RUC.zeta}`);
    await send(`contacto ${RUC.roca} jefe de flota 987654321`, { now: min(1) });
    expect((await getPending(store, FRANK, min(1)))?.kind).toBe("contacto_nombre");
    const r = await send("¿cuál es su dirección?", { now: min(2) });
    expect(r).toContain("E.T. LA ROCA");
    expect(r).toContain("⏸ Dejaste pendiente: contacto de E.T. LA ROCA (falta el nombre).");
  });

  it("pasados los 30 minutos ya no hay empresa: la pide", async () => {
    await send(`empresa ${RUC.zeta}`);
    const r = await send("¿cuál es su dirección?", { now: min(31) });
    expect(r).toBe("¿De qué empresa? No hablamos de ninguna en los últimos 30 min. Dímelo con el nombre: _direccion ZBUSS_.");
  });

  it("duda entre dos empresas nombradas seguidas: pregunta con un botón por empresa", async () => {
    await send(`empresa ${RUC.zeta}`);
    await send(`empresa ${RUC.roca}`, { now: min(2) });
    const r = await send("agéndale una llamada mañana", { now: min(3) });
    expect(r).toBe("¿De cuál empresa? (para agendar la llamada)");
    expect(lastButtons()).toEqual(["E.T. LA ROCA", "TRANSPORTES ZETA BUS"]);
    const b = await send(`llamar a ${RUC.roca} mañana`, { now: min(4), boton: true });
    expect(b).toContain("*Llamar* a *E.T. LA ROCA*");
  });
});

describe("2d-bis — referencias a la Agenda", () => {
  beforeEach(async () => {
    await scheduleNextAction(store, { companyId: ids[RUC.zeta], tipo: "llamar", user: frank, dueAt: manana10(), conHora: true, origen: "bot", now: NOW });
    await scheduleNextAction(store, { companyId: ids[RUC.roca], tipo: "whatsapp", user: frank, dueAt: new Date("2026-11-12T20:00:00Z"), conHora: true, origen: "bot", now: NOW });
    // la del otro vendedor, a la misma hora: Frank nunca la ve
    await scheduleNextAction(store, { companyId: ids[RUC.ajena], tipo: "llamar", user: otro, dueAt: manana10(), conHora: true, origen: "bot", now: NOW });
  });

  it("la llamada de mañana -> esa tarea con *Contestó* / *No contestó* / *Reprogramar*; *No contestó* la registra", async () => {
    expect(parsePortalCommand("la llamada de mañana")?.name).toBe("agenda_ref");
    const r = await send("la llamada de mañana");
    expect(r).toContain("🗓️ Llamar TRANSPORTES ZETA BUS — ");
    expect(r).not.toContain("AJENO");
    expect(lastButtons()).toEqual(["Contestó", "No contestó", "Reprogramar"]);
    const n = await send("no contesto", { boton: true });
    expect(n).toContain("ZETA BUS");
    expect((await getPending(store, FRANK, NOW))?.kind).toBe("report_draft");
  });

  it("lo de ZETA BUS -> sus tareas; reprograma la de las 10 para el viernes -> confirma y dice qué reemplaza", async () => {
    const l = await send("lo de zeta bus");
    expect(l).toContain("Llamar TRANSPORTES ZETA BUS");
    await send("cancelar");
    const r = await send("reprograma la de las 10 para el viernes");
    expect(r).toContain("*Llamar* a *TRANSPORTES ZETA BUS* — *vie, 13 nov.");
    expect(r).toContain("Reemplaza: Llamar");
  });

  it("varias candidatas: pregunta cuál con una lista; la respuesta es el número", async () => {
    const r = await send("la de mañana");
    expect(r).toContain("Encontré 2 en tu Agenda. ¿Cuál?");
    expect(r).not.toContain("AJENO");
    const e = await send("2");
    expect(e).toContain("WhatsApp E.T. LA ROCA");
    expect(lastButtons()).toEqual(["Respondió", "Sin respuesta", "Reprogramar"]);
  });

  it("la llamada que no contestó -> el contacto sin respuesta ya registrado", async () => {
    const [a] = await store.listNextActions({ companyId: ids[RUC.zeta], estado: "pendiente" });
    const done = await completeNextAction(store, { actionId: a.id, user: frank, resultado: "no_contesto", now: NOW });
    expect(done.ok).toBe(true);
    const r = await send("la llamada que no contestó");
    expect(r).toContain("Llamar TRANSPORTES ZETA BUS — no contestó");
  });

  it("la forma (puro): no se roba un reporte ni un comando de la visita", () => {
    expect(parseAgendaRef("la visita de mañana")).toMatchObject({ tipo: "visita", cuando: "manana" });
    expect(parseAgendaRef("reprograma la de las 10 para el viernes")).toMatchObject({ reprogramar: true, cuando: "las 10", nuevaFecha: "el viernes" });
    expect(parseAgendaRef("la llamada que no contestó")).toMatchObject({ tipo: "llamar", sinRespuesta: true });
    expect(parseAgendaRef("lo de ZBUSS")).toMatchObject({ empresa: "zbuss" });
    expect(parseAgendaRef("la visita de hoy fue buena, hablé con Carlos")).toBeNull();
    expect(parsePortalCommand("la visita de Prisma no se hizo, el cliente canceló")?.name).toBe("cita_cambio");
  });
});

describe("2d-bis — después de registrar un resultado, el siguiente paso con lo que ya se sabe", () => {
  it("la propuesta trae la etapa y lo que falta del sondeo de esa empresa", async () => {
    await scheduleNextAction(store, { companyId: ids[RUC.zeta], tipo: "llamar", user: frank, dueAt: min(-60), conHora: true, origen: "bot", now: min(-120) });
    await send("Llamé a Zeta Bus, no contestó");
    const r = await send("sí");
    expect(r).toMatch(/📌 TRANSPORTES ZETA BUS: etapa \*[^*]+\*/);
    expect(r).toContain("¿Qué sigue con *TRANSPORTES ZETA BUS*?");
  });
});
