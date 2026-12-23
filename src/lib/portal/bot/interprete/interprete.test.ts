/**
 * Corrida T (parte C, 2c) — intérprete con modelo como último recurso: lecturas directo diciendo qué entendió; lo que
 * escribe pide *Sí* / *No* (y el *No* no toca nada); agendar no pregunta dos veces; la respuesta al paso en curso; la
 * aclaración (≤ 3 opciones) y la duda entre empresas; lo que no valida se descarta (empresa que no existe, número que el
 * vendedor no dijo, comando fuera del catálogo o del rol); sin modelo, con tiempo límite vencido o con el tope del día,
 * sugerencias por parecido; el contexto del modelo (catálogo del rol, empresas del vendedor, resumen inyectado, sin
 * costos); lo enseñado se aplica sin modelo; lo que estaba en curso pasa a pausa. Nunca el modelo real: cliente falso.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OFF_TOPIC_REPLY } from "../../../guard/off-topic";
import { runWithUsage, type UsageSink } from "../../../guard/usage";
import { __setAnthropicForTests } from "../../../llm/client";
import type { ReplyButton } from "../../../whatsapp/interactive";
import { SettingsSchema } from "../../../settings";
import { JsonStore } from "../../../store/json-store";
import { FakeWhatsAppClient } from "../../../whatsapp/client";
import { BotHandler } from "../../../whatsapp/handler";
import { parseWebhook } from "../../../whatsapp/webhook";
import { JsonPortalStore } from "../../store";
import type { PortalUser } from "../../store/types";
import "../commands";
import { configureReportBot } from "../report";
import { getPendingHandler, getPausable, registerPausable, registerPendingHandler, type PortalContext } from "../registry";
import { getPending, pausedOf, setPending, type PendingStep } from "../state";
import { __setInterpreteConfigForTests } from "./config";
import { INTERPRETE_CONFIRMAR, INTERPRETE_ELEGIR, interpretarNoEntendido, setResumenTresCapas, sugerenciasPara, type InterpreteInfo } from "./index";

const FRANK = "51900000001";
const OTRO = "51900000003";
const ZETA = "20999300055";
const AJENA = "20999300066";
const NOW = new Date("2026-12-22T15:00:00Z"); // 10:00 en Lima

let portal: JsonPortalStore;
let frank: PortalUser;
let ids: Record<string, number>;
let requests: Anthropic.MessageCreateParamsNonStreaming[];
let outputs: unknown[];
let sent: { body: string; buttons?: ReplyButton[] }[];
const saved: Record<string, string | undefined> = {};

function fakeModel(delayMs = 0): void {
  __setAnthropicForTests({
    messages: {
      create: async (p: Anthropic.MessageCreateParamsNonStreaming) => {
        requests.push(p);
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        const input = outputs.shift() ?? { tipo: "no_se" };
        return { content: [{ type: "tool_use", id: "t1", name: "interpretar_mensaje", input }], usage: { input_tokens: 1500, output_tokens: 60 } };
      },
    },
  } as unknown as Anthropic);
}

function ctxFor(text: string, user: PortalUser = frank, type: "text" | "audio" = "text"): PortalContext {
  return {
    store: portal,
    user,
    from: user.whatsapp ?? FRANK,
    msg: { id: `wamid.i${Math.random()}`, from: user.whatsapp ?? FRANK, timestamp: "1", type, text, forwarded: false },
    reply: async (body) => {
      sent.push({ body });
    },
    replyButtons: async (body, buttons) => {
      sent.push({ body, buttons });
    },
    replyList: async (body, _l, rows) => {
      sent.push({ body, buttons: rows.map((r) => ({ id: r.id, title: r.title })) });
    },
    sendDocument: async () => {
      sent.push({ body: "[documento]" });
    },
    sendTextTo: async () => undefined,
    requote: async () => undefined,
    env: process.env,
    now: NOW,
    log: () => undefined,
  };
}

const info = (extra: Partial<InterpreteInfo> = {}): InterpreteInfo => ({ pendiente: null, ultimaEmpresa: null, intento: 1, ...extra });
const say = (text: string, i: InterpreteInfo = info(), user?: PortalUser) => interpretarNoEntendido(ctxFor(text, user), text, i);
const lastRow = async () => (await portal.listNoEntendidos({ limit: 1 }))[0];
const answer = async (text: string) => {
  const step = await getPending(portal, FRANK, NOW);
  if (!step) throw new Error("no hay paso pendiente");
  return getPendingHandler(step.kind)!(ctxFor(text), step, text);
};

beforeEach(async () => {
  for (const k of ["LLM_DISABLED", "ANTHROPIC_API_KEY", "PORTAL_SESSION_SECRET", "PORTAL_BASE_URL"]) saved[k] = process.env[k];
  delete process.env.LLM_DISABLED;
  process.env.ANTHROPIC_API_KEY = "sk-test-falsa";
  process.env.PORTAL_SESSION_SECRET = "test-secret-0123456789abcdef";
  process.env.PORTAL_BASE_URL = "https://portal.example.pe";
  requests = [];
  outputs = [];
  sent = [];
  fakeModel();
  __setInterpreteConfigForTests({ tiempoLimiteMs: 3000 });
  configureReportBot({ llm: null });
  portal = JsonPortalStore.memory();
  frank = await portal.upsertUser({ nombre: "Frank Rodríguez", whatsapp: FRANK, rol: "vendedor" });
  const otro = await portal.upsertUser({ nombre: "Otro Vendedor", whatsapp: OTRO, rol: "vendedor" });
  const r = await portal.upsertCompanies([
    { ruc: ZETA, razonSocial: "TRANSPORTES ZETA BUS S.A.C.", sector: "pasajeros", departamento: "LIMA", unidades: 40, llantasPiso: 240 },
    { ruc: AJENA, razonSocial: "CARGAS AJENAS PRUEBA S.A.C.", sector: "carga", departamento: "LIMA", unidades: 20, llantasPiso: 200 },
    { ruc: "20999300077", razonSocial: "LIBRE SIN DUENO S.A.C.", sector: "carga", departamento: "LIMA", unidades: 10, llantasPiso: 60 },
  ]);
  ids = r.ids;
  await portal.setOwner(ids[ZETA], frank.id);
  await portal.setOwner(ids[AJENA], otro.id);
});

afterEach(() => {
  __setAnthropicForTests(undefined);
  __setInterpreteConfigForTests(null);
  setResumenTresCapas(null);
  configureReportBot(null);
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("lecturas: directo, diciendo qué entendió en el mismo mensaje", () => {
  it("«qué onda con los de zeta bus» -> la ficha, con «Entendí» delante; queda registrado", async () => {
    outputs.push({ tipo: "comando", comando: { nombre: "empresa", empresa: "zeta bus" } });
    expect(await say("qué onda con los de zeta bus")).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatch(/^🤖 Entendí: ver la ficha de \*TRANSPORTES ZETA BUS\*\.\n\n/);
    expect(sent[0].body).toContain("TRANSPORTES ZETA BUS");
    expect(await lastRow()).toMatchObject({ texto: "qué onda con los de zeta bus", resolucion: "comando", comando: `empresa ${ZETA}`, confirmado: null, paso: null, voz: false });
  });

  it("«su dirección» usa la última empresa mencionada", async () => {
    outputs.push({ tipo: "comando", comando: { nombre: "direccion", empresa: "su" } });
    expect(await say("y su direccion cual era", info({ ultimaEmpresa: { id: ids[ZETA], razonSocial: "TRANSPORTES ZETA BUS S.A.C." } }))).toBe(true);
    expect(sent[0].body).toContain("🤖 Entendí: la dirección de *TRANSPORTES ZETA BUS*.");
  });
});

describe("lo que escribe: ¿Quieres decir…? Sí / No", () => {
  it("asignarme: pregunta antes; *Sí* asigna y queda confirmado", async () => {
    outputs.push({ tipo: "comando", comando: { nombre: "asignarme", empresa: "libre sin dueno" } });
    expect(await say("me quedo con libre sin dueno")).toBe(true);
    expect(sent.at(-1)).toEqual({ body: "🤖 ¿Quieres decir: asignarte *LIBRE SIN DUENO*?", buttons: [{ id: "sí", title: "Sí" }, { id: "no", title: "No" }] });
    expect((await getPending(portal, FRANK, NOW))?.kind).toBe(INTERPRETE_CONFIRMAR);
    expect((await portal.getCompanyByRuc("20999300077"))?.ownerUserId).toBeNull();
    expect(await answer("sí")).toBe(true);
    expect((await portal.getCompanyByRuc("20999300077"))?.ownerUserId).toBe(frank.id);
    expect(await lastRow()).toMatchObject({ resolucion: "comando", confirmado: true });
    expect(await getPending(portal, FRANK, NOW)).toBeNull();
  });

  it("*No* no toca nada y lo deja registrado como rechazado", async () => {
    outputs.push({ tipo: "comando", comando: { nombre: "asignarme", empresa: "libre sin dueno" } });
    await say("me quedo con libre sin dueno");
    expect(await answer("no")).toBe(true);
    expect(sent.at(-1)?.body).toContain("Listo, no hice nada.");
    expect((await portal.getCompanyByRuc("20999300077"))?.ownerUserId).toBeNull();
    expect(await lastRow()).toMatchObject({ confirmado: false });
  });

  it("agendar confirma solo (Sí, agendar / Cambiar fecha / No): no se pregunta dos veces", async () => {
    outputs.push({ tipo: "comando", comando: { nombre: "agendar", empresa: "zeta bus", fecha: "mañana a las 10", canal: "llamar" } });
    expect(await say("agéndame una llamadita con zeta bus mañana a las 10")).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatch(/^🤖 Entendí: agendar una llamada a \*TRANSPORTES ZETA BUS\* mañana a las 10\./);
    expect(sent[0].buttons?.map((b) => b.title)).toEqual(["Sí, agendar", "Cambiar fecha", "No"]);
    expect((await getPending(portal, FRANK, NOW))?.kind).toBe("agendar_confirmar");
  });

  it("el paso de confirmar es pausable y se retoma con la misma pregunta", async () => {
    outputs.push({ tipo: "comando", comando: { nombre: "asignarme", empresa: "libre sin dueno" } });
    await say("me quedo con libre sin dueno");
    const step = (await getPending(portal, FRANK, NOW))!;
    const pz = getPausable(INTERPRETE_CONFIRMAR)!;
    expect(await pz.describe({ store: portal, from: FRANK, now: NOW, log: () => undefined }, step)).toMatchObject({ label: "confirmar: asignarte LIBRE SIN DUENO", missing: "falta tu sí o no" });
    sent = [];
    await pz.resume(ctxFor(""), step, "▶️ Retomo.");
    expect(sent[0].body).toBe("▶️ Retomo.\n\n🤖 ¿Quieres decir: asignarte *LIBRE SIN DUENO*?");
  });
});

describe("respuesta al paso en curso", () => {
  registerPendingHandler("prueba_fecha", async (ctx, _step, text) => {
    if (text !== "el viernes") return false;
    await ctx.reply("Anotado para el viernes.");
    return true;
  });

  it("la respuesta normalizada va al manejador del paso, con «Entendí» delante", async () => {
    const step: PendingStep = { kind: "prueba_fecha", createdAt: NOW.toISOString() };
    outputs.push({ tipo: "respuesta", respuesta: "el viernes" });
    expect(await say("ponle pal viernes mejor", info({ pendiente: step }))).toBe(true);
    expect(sent).toEqual([{ body: "🤖 Entendí: tu respuesta «el viernes».\n\nAnotado para el viernes." }]);
    expect(await lastRow()).toMatchObject({ resolucion: "respuesta", paso: "prueba_fecha", comando: "el viernes" });
  });

  it("si el paso no la acepta, false (el bot dice su «no entendí»)", async () => {
    const step: PendingStep = { kind: "prueba_fecha", createdAt: NOW.toISOString() };
    outputs.push({ tipo: "respuesta", respuesta: "el lunes" });
    expect(await say("mejor el lunes", info({ pendiente: step }))).toBe(false);
    expect(sent).toEqual([]);
    expect(await lastRow()).toMatchObject({ resolucion: "nada", paso: "prueba_fecha" });
  });
});

describe("aclaración", () => {
  it("dos opciones válidas: numeradas con botones; elegir una la hace (sin otro Sí)", async () => {
    outputs.push({ tipo: "aclaracion", opciones: [{ nombre: "estado", empresa: "zeta bus" }, { nombre: "sondeo", empresa: "zeta bus" }, { nombre: "datos" }] });
    expect(await say("cómo vamos con zeta bus")).toBe(true);
    expect(sent[0].body).toContain("*1.* el estado de *TRANSPORTES ZETA BUS*");
    expect(sent[0].body).toContain("*2.* el sondeo de *TRANSPORTES ZETA BUS*");
    expect(sent[0].body).not.toContain("datos");
    expect(sent[0].buttons?.map((b) => b.id)).toEqual(["1", "2"]);
    expect((await getPending(portal, FRANK, NOW))?.kind).toBe(INTERPRETE_ELEGIR);
    sent = [];
    expect(await answer("2")).toBe(true);
    expect(sent[0].body).toMatch(/^🤖 Entendí: el sondeo de \*TRANSPORTES ZETA BUS\*\./);
    expect(await lastRow()).toMatchObject({ resolucion: "aclaracion", confirmado: true });
  });

  it("una sola opción válida (el modelo dudaba): también una lectura pregunta Sí / No", async () => {
    outputs.push({ tipo: "aclaracion", opciones: [{ nombre: "estado", empresa: "zeta bus" }, { nombre: "asignarme", empresa: "no existe sac" }] });
    expect(await say("y lo de zeta bus")).toBe(true);
    expect(sent).toEqual([{ body: "🤖 ¿Quieres decir: el estado de *TRANSPORTES ZETA BUS*?", buttons: [{ id: "sí", title: "Sí" }, { id: "no", title: "No" }] }]);
    sent = [];
    expect(await answer("sí")).toBe(true);
    expect(sent[0].body).toContain("TRANSPORTES ZETA BUS");
    expect(await lastRow()).toMatchObject({ resolucion: "aclaracion", confirmado: true });
  });

  it("dos empresas parecidas: pregunta con botones entre ellas", async () => {
    await portal.upsertCompanies([{ ruc: "20999300088", razonSocial: "ZETA BUS EXPRESS S.A.C.", sector: "pasajeros", departamento: "LIMA", unidades: 5, llantasPiso: 30 }]);
    outputs.push({ tipo: "comando", comando: { nombre: "estado", empresa: "zeta bus" } });
    expect(await say("en qué va lo de zeta bus")).toBe(true);
    expect(sent[0].body).toContain("No estoy seguro");
    expect(sent[0].buttons).toHaveLength(2);
    expect(sent[0].buttons!.map((b) => b.title).join(" ")).toMatch(/ZETA BUS EXPRESS/);
  });
});

describe("lo que no valida se descarta", () => {
  it("empresa que no existe -> sugerencias por parecido, nunca el comando", async () => {
    outputs.push({ tipo: "comando", comando: { nombre: "empresa", empresa: "inventada sac" } });
    expect(await say("qué sabes de inventada")).toBe(true);
    expect(sent[0].body).toContain("No te entendí");
    expect(sent[0].buttons?.length).toBeGreaterThan(0);
    expect(await lastRow()).toMatchObject({ resolucion: "sugerencias" });
    expect((await lastRow()).motivo).toContain("empresa no encontrada");
  });

  it("número que el vendedor no dijo (OC inventada) -> descartado", async () => {
    outputs.push({ tipo: "comando", comando: { nombre: "oc", empresa: "zeta bus", texto: "4500999" } });
    await say("zeta bus ya mandó su orden");
    expect((await getPending(portal, FRANK, NOW))?.kind).not.toBe(INTERPRETE_CONFIRMAR);
    expect((await lastRow()).motivo).toContain("números que no dijo");
  });

  it("comando que el rol no puede usar (datos para un vendedor) -> descartado", async () => {
    outputs.push({ tipo: "comando", comando: { nombre: "datos" } });
    await say("de cuándo es el stock");
    expect(sent.every((s) => !s.body.includes("Entendí"))).toBe(true);
    expect((await lastRow()).motivo).toContain("comando");
  });

  it("fecha pasada -> descartado", async () => {
    outputs.push({ tipo: "comando", comando: { nombre: "agendar", empresa: "zeta bus", fecha: "ayer", canal: "llamar" } });
    await say("llamadita a zeta bus ayer");
    expect((await getPending(portal, FRANK, NOW))?.kind).not.toBe("agendar_confirmar");
  });

  it("fuera de tema (del modelo): la línea fija", async () => {
    outputs.push({ tipo: "fuera_de_tema" });
    expect(await say("quién ganó el partido")).toBe(true);
    expect(sent).toEqual([{ body: OFF_TOPIC_REPLY }]);
    expect(await lastRow()).toMatchObject({ resolucion: "fuera_de_tema" });
  });
});

describe("sin modelo: sugerencias por parecido", () => {
  it("LLM_DISABLED=1: los comandos más parecidos con botones, sin llamar al modelo", async () => {
    process.env.LLM_DISABLED = "1";
    expect(await say("qué tengo atrasado pues")).toBe(true);
    expect(requests).toHaveLength(0);
    expect(sent[0].buttons?.map((b) => b.id)).toContain("pendientes");
    expect(sent[0].buttons!.length).toBeLessThanOrEqual(3);
    expect(await lastRow()).toMatchObject({ resolucion: "sugerencias", motivo: "sin_modelo" });
  });

  it("con la empresa nombrada, la sugerencia la lleva (id = el comando)", async () => {
    process.env.LLM_DISABLED = "1";
    await say("donde queda transportes zeta bus");
    expect(sent[0].buttons?.map((b) => b.id)).toContain(`direccion ${ZETA}`);
  });

  it("con un paso en curso, false (el bot repite su pregunta); sugerenciasPara sirve para sumarlas", async () => {
    process.env.LLM_DISABLED = "1";
    const step: PendingStep = { kind: "prueba_fecha", createdAt: NOW.toISOString() };
    expect(await say("qué tengo atrasado", info({ pendiente: step }))).toBe(false);
    expect(sent).toEqual([]);
    expect((await sugerenciasPara(ctxFor("x"), "qué tengo atrasado", info())).map((b) => b.id)).toContain("pendientes");
  });

  it("tiempo límite vencido: sugerencias", async () => {
    __setInterpreteConfigForTests({ tiempoLimiteMs: 500 });
    fakeModel(1500);
    outputs.push({ tipo: "comando", comando: { nombre: "pendientes" } });
    const t0 = Date.now();
    expect(await say("qué tengo atrasado pues")).toBe(true);
    expect(Date.now() - t0).toBeLessThan(1400);
    expect(sent[0].body).toContain("No te entendí");
    expect(await lastRow()).toMatchObject({ resolucion: "sugerencias", motivo: "tiempo" });
  });

  it("tope diario del intérprete alcanzado: no llama al modelo", async () => {
    __setInterpreteConfigForTests({ topeDiario: { porUsuario: 2, global: 100 } });
    const sink: UsageSink = {
      recordUsage: async () => undefined,
      usageSummary: async () => [{ phone: FRANK, purpose: "interprete", llmCalls: 2, inputTokens: 3000, outputTokens: 100, audioCalls: 0, audioSeconds: 0, costUsd: 0.004 }],
      markProcessed: async () => true,
    };
    const ok = await runWithUsage({ phone: FRANK, sink, notices: new Set(), now: () => NOW }, () => say("qué tengo atrasado pues"));
    expect(ok).toBe(true);
    expect(requests).toHaveLength(0);
    expect((await lastRow()).motivo).toMatch(/^tope/);
  });
});

describe("contexto del modelo", () => {
  it("catálogo del rol, empresas del vendedor (no de otros), paso en curso, resumen inyectado; sin costos ni márgenes", async () => {
    setResumenTresCapas(async () => "Agenda: llamar a TRANSPORTES ZETA BUS hoy 15:00 (vencida)");
    const step: PendingStep = { kind: "prueba_fecha", createdAt: NOW.toISOString() };
    outputs.push({ tipo: "no_se" });
    await say("bla bla", info({ pendiente: step, ultimaEmpresa: { id: ids[ZETA], razonSocial: "TRANSPORTES ZETA BUS S.A.C." } }));
    const req = requests[0];
    const sys = String(req.system);
    const content = (req.messages[0].content as { type: string; text: string }[])[0].text;
    expect(req.tool_choice).toEqual({ type: "tool", name: "interpretar_mensaje" });
    expect(sys).toContain("- empresa:");
    expect(sys).toContain("- agendar:");
    expect(sys).not.toContain("- datos:");
    expect(sys).not.toContain("- aprende:");
    expect(content).toContain("Empresas asignadas al vendedor: TRANSPORTES ZETA BUS");
    expect(content).not.toContain("CARGAS AJENAS");
    expect(content).toContain("Paso en curso: prueba_fecha");
    expect(content).toContain("Última empresa mencionada: TRANSPORTES ZETA BUS S.A.C.");
    expect(content).toContain("llamar a TRANSPORTES ZETA BUS hoy 15:00");
    expect(content).toContain("<mensaje>\nbla bla\n</mensaje>");
    expect(`${sys}\n${content}`).not.toMatch(/costo|margen|precio de compra/i);
    const schema = (req.tools![0] as Anthropic.Tool).input_schema as { properties: { tipo: { enum: string[] }; comando: { properties: { nombre: { enum: string[] } } } } };
    expect(schema.properties.tipo.enum).toEqual(["comando", "respuesta", "aclaracion", "fuera_de_tema", "no_se"]);
    expect(schema.properties.comando.properties.nombre.enum).not.toContain("datos");
  });

  it("el supervisor sí tiene `datos` en su catálogo", async () => {
    const juan = await portal.upsertUser({ nombre: "Juan Supervisor", whatsapp: "51900000009", rol: "supervisor" });
    await say("algo raro", info(), juan);
    expect(String(requests[0].system)).toContain("- datos:");
  });
});

describe("lo enseñado y la pausa", () => {
  it("con el vocabulario aprendido es un comando: sin modelo", async () => {
    await portal.addVocabulary({ term: "qué hay pa hoy", meaning: "agenda" });
    expect(await say("¿Qué hay pa hoy?")).toBe(true);
    expect(requests).toHaveLength(0);
    expect(sent[0].body).toMatch(/^🤖 Entendí: \*agenda\*\./);
    expect(await lastRow()).toMatchObject({ resolucion: "aprendido", comando: "agenda" });
  });

  it("un comando con un paso pausable en curso: el paso pasa a pausa y se recuerda", async () => {
    registerPendingHandler("prueba_pausable", async () => false);
    registerPausable("prueba_pausable", {
      describe: async () => ({ companyId: ids[ZETA], label: "pedido de ZETA BUS", missing: "falta la fecha" }),
      resume: async (ctx) => ctx.reply("¿Para cuándo?"),
    });
    await setPending(portal, FRANK, { kind: "prueba_pausable" }, NOW);
    const step = (await getPending(portal, FRANK, NOW))!;
    outputs.push({ tipo: "comando", comando: { nombre: "pendientes" } });
    expect(await say("qué se me pasó", info({ pendiente: step }))).toBe(true);
    expect(sent[0].body).toMatch(/^🤖 Entendí: lo que tienes atrasado\./);
    expect(sent.at(-1)?.body).toContain("⏸ Dejaste pendiente: pedido de ZETA BUS (falta la fecha).");
    expect(pausedOf(await portal.getPortalConversation(FRANK)).map((p) => p.step.kind)).toEqual(["prueba_pausable"]);
  });

  it("nota de voz con un nombre que suena a una empresa del vendedor: posible error de transcripción", async () => {
    process.env.LLM_DISABLED = "1";
    const t = "estado de seta bus";
    await interpretarNoEntendido(ctxFor(t, frank, "audio"), t, info());
    expect(await lastRow()).toMatchObject({ voz: true, transcripcion: true });
  });
});

describe("con el router de verdad (BotHandler)", () => {
  const settings = SettingsSchema.parse({
    company: { name: "Professional Tyres", tradeName: "360° Tyres", signatureName: "360 by Professional Tyres", taxId: "RUC: 20565716396" },
    pricing: { currency: "USD", taxPct: 18, own: { pricesIncludeTax: true, maxDiscountPct: 20, defaultDiscountPct: 0 }, provider: { marginPct: 15, pricesIncludeTax: false }, exchangeRates: { PEN: 3.75 }, stalePriceDays: 30 },
    quote: { numberFormat: "COT-{NNNN}", counterStart: 1, validityDays: 7 },
    salespeople: { [FRANK]: { name: "Frank Rodríguez" } },
  });
  let seq = 0;
  const press = (client: FakeWhatsAppClient, title: string) => {
    const last = client.interactives().at(-1);
    if (!last || last.type !== "button") throw new Error("no hubo botones");
    const hit = last.buttons.find((b) => b.title === title)!;
    const payload = { object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { messages: [{ id: `wamid.r${++seq}`, from: FRANK, timestamp: "1", type: "interactive", interactive: { type: "button_reply", button_reply: { id: hit.id, title: hit.title } } }] } }] }] };
    return parseWebhook(payload).messages[0];
  };

  it("el botón *Sí* llega al paso interprete_confirmar y asigna; *No* escrito no toca nada", async () => {
    process.env.LLM_DISABLED = "1";
    const client = new FakeWhatsAppClient();
    const bot = new BotHandler({ client, store: JsonStore.memory(), settings, portalStore: portal });
    const realCtx = (text: string): PortalContext => ({
      ...ctxFor(text),
      now: new Date(),
      replyButtons: async (body, buttons) => {
        await client.sendInteractive(FRANK, { type: "button", body, buttons: buttons.map((b) => ({ id: `pt:${b.id}`, title: b.title })) });
      },
    });
    delete process.env.LLM_DISABLED;
    outputs.push({ tipo: "comando", comando: { nombre: "asignarme", empresa: "libre sin dueno" } });
    await interpretarNoEntendido(realCtx("me quedo con libre sin dueno"), "me quedo con libre sin dueno", info());
    process.env.LLM_DISABLED = "1";
    await bot.handle(press(client, "Sí"));
    expect((await portal.getCompanyByRuc("20999300077"))?.ownerUserId).toBe(frank.id);
    expect(client.sent.map((m) => m.body ?? "").join("\n")).toContain("LIBRE SIN DUENO");

    delete process.env.LLM_DISABLED;
    outputs.push({ tipo: "comando", comando: { nombre: "tipo_cliente", empresa: "zeta bus", tipo_cliente: "revendedor" } });
    await interpretarNoEntendido(realCtx("zeta bus revende llantas"), "zeta bus revende llantas", info());
    process.env.LLM_DISABLED = "1";
    expect(client.interactives().at(-1)).toMatchObject({ body: "🤖 ¿Quieres decir: marcar a *TRANSPORTES ZETA BUS* como *revendedor*?" });
    await bot.handle({ id: `wamid.r${++seq}`, from: FRANK, timestamp: "1", type: "text", text: "no", forwarded: false });
    expect((await portal.getCompany(ids[ZETA]))?.tipoCliente ?? null).toBeNull();
    expect(client.sent.at(-1)?.body).toContain("Listo, no hice nada.");
  });
});
