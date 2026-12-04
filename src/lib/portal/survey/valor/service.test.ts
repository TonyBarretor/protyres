/**
 * Corrida N — recorrido de la encuesta de valor por el servicio (store JSON en memoria): enlace personal y general,
 * retomar con la misma cookie, dos personas de la misma empresa, marcas de prueba (sesión y parámetro), el general no
 * revela si la empresa existe, token inválido o revocado.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../../auth/tokens";
import { JsonPortalStore } from "../../store";
import type { ValueSurveyResponse } from "../../store/types";
import { newSurveyToken } from "../tokens";
import { loadValorConfig } from "./config";
import { PASO_CIERRE } from "./questions";
import {
  findRespondent,
  isLinkPreviewAgent,
  matchCompanyText,
  openValueLink,
  respondentCookie,
  respondentHashOf,
  saveValueStep,
  startValueResponse,
  valorStepUrl,
  valueSurveyView,
  type StepDir,
  type ValorLinkRef,
} from "./service";
import { ensureValueLink, renewValueLink } from "./tokens";

const ENV = { PORTAL_SESSION_SECRET: "secreto-de-prueba-0123456789", PORTAL_BASE_URL: "https://portal.ejemplo.pe" };
const cfg = loadValorConfig({ force: true });
const T0 = new Date("2026-12-04T15:00:00Z");
const CHROME = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

let store: JsonPortalStore;
let alfa: number;
let token: string;
let ref: ValorLinkRef;

beforeEach(async () => {
  store = JsonPortalStore.memory();
  const { ids } = await store.upsertCompanies([
    { ruc: "20999999901", razonSocial: "TRANSPORTES ALFA S.A.C." },
    { ruc: "20999999902", razonSocial: "LOGÍSTICA BETA E.I.R.L." },
    { ruc: "20999999903", razonSocial: "GAMMA SAC" },
    { ruc: "20999999904", razonSocial: "GAMMA S.A." },
  ]);
  alfa = ids["20999999901"]!;
  for (const id of Object.values(ids)) await store.updateCompany(id, { esCliente: true });
  token = (await ensureValueLink(store, alfa, { env: ENV, now: T0 })).token;
  ref = { kind: "empresa", token };
});

function form(entries: [string, string][]): FormData {
  const f = new FormData();
  for (const [k, v] of entries) f.append(k, v);
  return f;
}

/** Respuestas de cada paso de un recorrido completo. */
const STEPS: Record<number, [string, string][]> = {
  1: [["cargo", "flota"]],
  2: [["mas", "precio"], ["mas", "stock"], ["mas", "asesoria"]],
  3: [["menos", "marca"], ["menos", "documentos"]],
  4: [["nota_precio", "4"], ["nota_stock", "5"], ["nota_asesoria", "3"]],
  5: [["primeraVez", "stock"]],
  6: [["competidores", "Llantera del Norte, Michelin y Goodyear"], ["comp_precio", "peor"], ["comp_entrega", "mejor"], ["comp_asesoria", "igual"]],
  7: [["participacion", "mas_mitad"]],
  8: [["masCompra", "credito"], ["masCompra", "otro"], ["masCompraOtro", "Visitas en Arequipa"]],
  9: [["nps", "9"], ["npsPorque", "Siempre tienen stock"]],
  10: [["extranaria", "La rapidez para conseguir medidas"]],
  11: [["mide", "km"], ["inspeccion", "si"], ["inspeccionNombre", "Ana Pérez"], ["inspeccionCelular", "987 654 321"], ["inspeccionHorario", "Mañanas"]],
};

async function step(r: ValorLinkRef, cookie: string, n: number, dir: StepDir = "siguiente", entries = STEPS[n]!) {
  return saveValueStep(store, { ref: r, cookieValue: cookie, step: n, dir, form: form(entries), now: T0, cfg });
}

async function answerAll(r: ValorLinkRef, cookie: string): Promise<ValueSurveyResponse> {
  let last: ValueSurveyResponse | null = null;
  for (let n = 1; n <= PASO_CIERRE; n++) {
    const s = await step(r, cookie, n);
    expect(s.ok, `paso ${n}: ${JSON.stringify(s)}`).toBe(true);
    if (s.ok) {
      expect(s.next).toBe(n === PASO_CIERRE ? "fin" : n + 1);
      last = s.response;
    }
  }
  return last!;
}

describe("enlace personal: recorrido completo", () => {
  it("abre (cuenta una apertura), empieza, guarda cada paso y queda completa con todas las respuestas", async () => {
    const v0 = await valueSurveyView(store, { ref, userAgent: CHROME, now: T0, cfg });
    expect(v0).toMatchObject({ status: "inicio", razonSocial: "TRANSPORTES ALFA S.A.C.", prueba: null });
    expect((await store.getActiveValueLink(alfa))!.openCount).toBe(1);

    const st = await startValueResponse(store, { ref, now: T0, cfg });
    expect(st.ok).toBe(true);
    if (!st.ok) return;
    expect(st.response).toMatchObject({ origen: "empresa", companyId: alfa, esPrueba: false, estado: "parcial", paso: 0, empresaTexto: null });
    expect([...st.response.answers.orden!].sort()).toEqual(cfg.atributos.map((a) => a.id).sort());
    expect(st.response.respondentHash).toBe(respondentHashOf(st.cookieValue));

    const done = await answerAll(ref, st.cookieValue);
    expect(done.estado).toBe("completa");
    expect(done.completedAt).toEqual(T0);
    expect(done.answers).toMatchObject({
      cargo: "flota",
      mas: ["precio", "stock", "asesoria"],
      menos: ["marca", "documentos"],
      notas: { precio: 4, stock: 5, asesoria: 3 },
      primeraVez: "stock",
      comparacion: { precio: "peor", entrega: "mejor", asesoria: "igual" },
      participacion: "mas_mitad",
      masCompra: ["credito", "otro"],
      masCompraOtro: "Visitas en Arequipa",
      nps: 9,
      inspeccion: "si",
      inspeccionCelular: "987654321",
    });
    const v = await valueSurveyView(store, { ref, cookieValue: st.cookieValue, requestedStep: 5, now: T0, cfg });
    expect(v.status).toBe("fin");
    // ya completa: otro envío no la cambia
    const again = await step(ref, st.cookieValue, 9, "siguiente", [["nps", "0"]]);
    expect(again.ok && again.response.answers.nps).toBe(9);
    expect(await store.listValueResponses({ companyId: alfa })).toHaveLength(1);
  });

  it("solo con la 2 y la 9 (saltando el resto) también queda completa", async () => {
    const st = await startValueResponse(store, { ref, now: T0, cfg });
    if (!st.ok) throw new Error("no empezó");
    for (let n = 1; n <= PASO_CIERRE; n++) {
      const s = n === 2 || n === 9 ? await step(ref, st.cookieValue, n) : await step(ref, st.cookieValue, n, n === PASO_CIERRE ? "siguiente" : "saltar", []);
      expect(s.ok, `paso ${n}`).toBe(true);
    }
    const r = await store.getValueResponseByRespondent(respondentHashOf(st.cookieValue));
    expect(r!.estado).toBe("completa");
    expect(Object.keys(r!.answers).sort()).toEqual(["mas", "nps", "npsPorque", "orden"]);
  });

  it("la 2 y la 9 no se pueden saltar; enviar el cierre sin la 9 vuelve a la 9", async () => {
    const st = await startValueResponse(store, { ref, now: T0, cfg });
    if (!st.ok) throw new Error("no empezó");
    await step(ref, st.cookieValue, 1);
    const sk = await step(ref, st.cookieValue, 2, "saltar", []);
    expect(sk).toMatchObject({ ok: false, reason: "datos", step: 2, errors: ["mas_cantidad"] });
    await step(ref, st.cookieValue, 2);
    for (let n = 3; n <= 8; n++) await step(ref, st.cookieValue, n, "saltar", []);
    // a mano, sin pasar por la 9: la URL no deja adelantarse
    const jump = await step(ref, st.cookieValue, 11);
    expect(jump).toMatchObject({ ok: true, next: 9 });
    const nine = await step(ref, st.cookieValue, 9, "saltar", []);
    expect(nine).toMatchObject({ ok: false, step: 9, errors: ["nps"] });
  });

  it("Atrás guarda lo válido de la pantalla y vuelve uno; con errores vuelve sin guardar", async () => {
    const st = await startValueResponse(store, { ref, now: T0, cfg });
    if (!st.ok) throw new Error("no empezó");
    await step(ref, st.cookieValue, 1);
    await step(ref, st.cookieValue, 2);
    const back = await step(ref, st.cookieValue, 3, "atras", [["menos", "marca"]]);
    expect(back).toMatchObject({ ok: true, next: 2 });
    expect(back.ok && back.response.answers.menos).toEqual(["marca"]);
    const bad = await step(ref, st.cookieValue, 3, "atras", [["menos", "precio"]]);
    expect(bad.ok && bad.response.answers.menos).toEqual(["marca"]);
  });

  it("token con otra forma, inexistente o revocado: inválido (y no se puede guardar ni empezar)", async () => {
    expect((await openValueLink(store, "corto")).status).toBe("invalido");
    expect((await openValueLink(store, newSurveyToken().token)).status).toBe("invalido");
    const st = await startValueResponse(store, { ref, now: T0, cfg });
    if (!st.ok) throw new Error("no empezó");
    await renewValueLink(store, alfa, { env: ENV, now: T0 });
    expect((await openValueLink(store, token)).status).toBe("invalido");
    expect(await valueSurveyView(store, { ref, cookieValue: st.cookieValue, now: T0, cfg })).toEqual({ status: "invalido" });
    expect(await startValueResponse(store, { ref, now: T0, cfg })).toEqual({ ok: false, reason: "invalido" });
    expect(await step(ref, st.cookieValue, 1)).toEqual({ ok: false, reason: "invalido" });
  });
});

describe("retomar y dos personas", () => {
  it("retomar a medias con la misma cookie: la primera pregunta sin responder, sin crear otra fila", async () => {
    const st = await startValueResponse(store, { ref, now: T0, cfg });
    if (!st.ok) throw new Error("no empezó");
    for (let n = 1; n <= 4; n++) await step(ref, st.cookieValue, n);
    const v = await valueSurveyView(store, { ref, cookieValue: st.cookieValue, userAgent: CHROME, now: T0, cfg });
    expect(v).toMatchObject({ status: "paso", step: 5 });
    // "Empezar" otra vez con la misma cookie (doble clic, historial): la misma respuesta
    const again = await startValueResponse(store, { ref, cookieValue: st.cookieValue, now: T0, cfg });
    expect(again.ok && again.response.id).toBe(st.response.id);
    expect(again.ok && again.created).toBe(false);
    expect(await store.listValueResponses({ incluirPruebas: true })).toHaveLength(1);
    // y una cookie de otro enlace (o inventada) no sirve aquí
    expect(await findRespondent(store, { kind: "general" }, null, st.cookieValue)).toBeNull();
    expect(await findRespondent(store, ref, (await store.getActiveValueLink(alfa))!, "x".repeat(43))).toBeNull();
  });

  it("dos personas de la misma empresa: dos filas con su cargo; 'nueva' desde el mismo teléfono también", async () => {
    const a = await startValueResponse(store, { ref, now: T0, cfg });
    const b = await startValueResponse(store, { ref, now: T0, cfg });
    if (!a.ok || !b.ok) throw new Error("no empezó");
    expect(a.cookieValue).not.toBe(b.cookieValue);
    await step(ref, a.cookieValue, 1, "siguiente", [["cargo", "dueno"]]);
    await step(ref, b.cookieValue, 1, "siguiente", [["cargo", "compras"]]);
    await answerAll(ref, a.cookieValue);
    const c = await startValueResponse(store, { ref, cookieValue: a.cookieValue, nueva: true, now: T0, cfg });
    if (!c.ok) throw new Error("no empezó");
    expect(c.created).toBe(true);
    expect(c.response.id).not.toBe(a.response.id);
    const rows = await store.listValueResponses({ companyId: alfa });
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.answers.cargo ?? null).sort()).toEqual(["compras", "flota", null]);
  });
});

describe("respuestas de prueba", () => {
  it("con sesión válida del portal: esPrueba 'sesion', no cuenta como apertura y no sale en resultados", async () => {
    const user = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
    const ses = await createSession(store, user.id, { now: T0 });
    const v = await valueSurveyView(store, { ref, sessionCookie: ses.cookieValue, userAgent: CHROME, now: T0, cfg });
    expect(v).toMatchObject({ status: "inicio", prueba: "sesion" });
    expect((await store.getActiveValueLink(alfa))!.openCount).toBe(0);
    const st = await startValueResponse(store, { ref, sessionCookie: ses.cookieValue, now: T0, cfg });
    expect(st.ok && st.response).toMatchObject({ esPrueba: true, pruebaMotivo: "sesion" });
    if (st.ok) await answerAll(ref, st.cookieValue);
    expect(await store.listValueResponses()).toHaveLength(0);
    expect(await store.listValueResponses({ incluirPruebas: true })).toHaveLength(1);
    // retomar su respuesta de prueba tampoco cuenta como apertura
    if (st.ok) await valueSurveyView(store, { ref, cookieValue: st.cookieValue, userAgent: CHROME, now: T0, cfg });
    expect((await store.getActiveValueLink(alfa))!.openCount).toBe(0);
  });

  it("cookie de sesión que no es de una sesión vigente: no es prueba (no basta con que exista)", async () => {
    const st = await startValueResponse(store, { ref, sessionCookie: "cookie-inventada-o-vencida", now: T0, cfg });
    expect(st.ok && st.response.esPrueba).toBe(false);
    const user = await store.upsertUser({ nombre: "Ex", whatsapp: "51900000009", rol: "vendedor" });
    const ses = await createSession(store, user.id, { now: T0, ttlMs: 1000 });
    const later = new Date(T0.getTime() + 60_000);
    const st2 = await startValueResponse(store, { ref, sessionCookie: ses.cookieValue, now: later, cfg });
    expect(st2.ok && st2.response.esPrueba).toBe(false);
  });

  it("con ?prueba=1: esPrueba 'parametro', no cuenta como apertura", async () => {
    await valueSurveyView(store, { ref, pruebaParam: true, userAgent: CHROME, now: T0, cfg });
    expect((await store.getActiveValueLink(alfa))!.openCount).toBe(0);
    const st = await startValueResponse(store, { ref, pruebaParam: true, now: T0, cfg });
    expect(st.ok && st.response).toMatchObject({ esPrueba: true, pruebaMotivo: "parametro" });
    expect(await store.listValueResponses()).toHaveLength(0);
  });

  it("aperturas: un lector de enlaces (vista previa de WhatsApp) o una pantalla interna (?p=) no cuentan", async () => {
    await valueSurveyView(store, { ref, userAgent: "WhatsApp/2.23.20.0 A", now: T0, cfg });
    await valueSurveyView(store, { ref, userAgent: "facebookexternalhit/1.1", now: T0, cfg });
    await valueSurveyView(store, { ref, userAgent: CHROME, requestedStep: 3, now: T0, cfg });
    expect((await store.getActiveValueLink(alfa))!.openCount).toBe(0);
    await valueSurveyView(store, { ref, userAgent: CHROME, now: T0, cfg });
    expect((await store.getActiveValueLink(alfa))!).toMatchObject({ openCount: 1, firstOpenedAt: T0 });
    expect(isLinkPreviewAgent(CHROME)).toBe(false);
    expect(isLinkPreviewAgent("")).toBe(true);
  });
});

describe("enlace general", () => {
  const general: ValorLinkRef = { kind: "general" };

  it("paso 0 obligatorio; RUC exacto o razón social: guarda companyId; siempre empresaTexto", async () => {
    expect(await startValueResponse(store, { ref: general, form: form([["empresa", " "]]), now: T0, cfg })).toEqual({ ok: false, reason: "datos", errors: ["empresa"] });
    const byRuc = await startValueResponse(store, { ref: general, form: form([["empresa", "20999999901"]]), now: T0, cfg });
    expect(byRuc.ok && byRuc.response).toMatchObject({ origen: "general", companyId: alfa, empresaTexto: "20999999901", linkId: null });
    const byName = await startValueResponse(store, { ref: general, form: form([["empresa", "Transportes Alfa"]]), now: T0, cfg });
    expect(byName.ok && byName.response.companyId).toBe(alfa);
    const beta = await startValueResponse(store, { ref: general, form: form([["empresa", "logistica beta eirl"]]), now: T0, cfg });
    expect(beta.ok && beta.response.companyId).not.toBeNull();
  });

  it("sin coincidencia (o con dos): se guarda igual, sin empresa, para enlazarla a mano", async () => {
    const none = await startValueResponse(store, { ref: general, form: form([["empresa", "Empresa Que No Existe"]]), now: T0, cfg });
    expect(none.ok && none.response).toMatchObject({ companyId: null, empresaTexto: "Empresa Que No Existe" });
    const two = await startValueResponse(store, { ref: general, form: form([["empresa", "Gamma"]]), now: T0, cfg });
    expect(two.ok && two.response.companyId).toBeNull();
    const ruc = await startValueResponse(store, { ref: general, form: form([["empresa", "20111111111"]]), now: T0, cfg });
    expect(ruc.ok && ruc.response.companyId).toBeNull();
    expect(await store.listValueResponses({ sinEmpresa: true })).toHaveLength(3);
  });

  it("no revela si la empresa existe: la pantalla siguiente es idéntica con y sin coincidencia", async () => {
    const found = await startValueResponse(store, { ref: general, form: form([["empresa", "20999999901"]]), now: T0, cfg, rnd: () => 0 });
    const missing = await startValueResponse(store, { ref: general, form: form([["empresa", "20111111111"]]), now: T0, cfg, rnd: () => 0 });
    if (!found.ok || !missing.ok) throw new Error("no empezó");
    const vf = await valueSurveyView(store, { ref: general, cookieValue: found.cookieValue, now: T0, cfg });
    const vm = await valueSurveyView(store, { ref: general, cookieValue: missing.cookieValue, now: T0, cfg });
    const shown = (v: typeof vf) => (v.status === "paso" ? { status: v.status, step: v.step, razonSocial: v.razonSocial, prueba: v.prueba } : v);
    expect(shown(vf)).toEqual(shown(vm));
    expect(vf.status === "paso" && vf.razonSocial).toBeNull();
  });

  it("recorrido completo con el general y retomar", async () => {
    const st = await startValueResponse(store, { ref: general, form: form([["empresa", "Transportes Alfa SAC"]]), now: T0, cfg });
    if (!st.ok) throw new Error("no empezó");
    for (let n = 1; n <= 6; n++) await step(general, st.cookieValue, n);
    expect(await valueSurveyView(store, { ref: general, cookieValue: st.cookieValue, now: T0, cfg })).toMatchObject({ status: "paso", step: 7 });
    for (let n = 7; n <= PASO_CIERRE; n++) await step(general, st.cookieValue, n);
    const r = await store.getValueResponseByRespondent(respondentHashOf(st.cookieValue));
    expect(r).toMatchObject({ estado: "completa", origen: "general", companyId: alfa });
    // la cookie del general no sirve en el personal
    expect((await step(ref, st.cookieValue, 1)).ok).toBe(false);
  });
});

describe("cookie y URLs", () => {
  it("cookie del respondiente: httpOnly, lax, path del enlace, Secure solo en producción", () => {
    const c = respondentCookie("v", ref, { NODE_ENV: "development" });
    expect(c.options).toMatchObject({ httpOnly: true, sameSite: "lax", secure: false, path: `/encuesta/v/${token}` });
    expect(respondentCookie("v", { kind: "general" }, { NODE_ENV: "production" }).options).toMatchObject({ secure: true, path: "/encuesta/valor" });
  });
  it("valorStepUrl", () => {
    expect(valorStepUrl(ref, { p: 3, error: ["menos_max"], prueba: true })).toBe(`/encuesta/v/${token}?p=3&error=menos_max&prueba=1`);
    expect(valorStepUrl({ kind: "general" })).toBe("/encuesta/valor");
  });
  it("matchCompanyText: RUC con espacios o puntos", async () => {
    expect(await matchCompanyText(store, "20 999.999-901")).toBe(alfa);
  });
});
