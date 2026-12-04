/**
 * Corrida N — encuesta de valor contra Postgres real: todo ValueSurveyRepo con las mismas operaciones en el store JSON (en
 * memoria) y en PgPortalStore, y lo observable tiene que ser igual. También el recorrido del servicio (enlace personal y
 * general, retomar, dos personas, prueba) y dos pasos guardados a la vez en la misma respuesta (se combinan, no se pisan).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JsonPortalStore } from "../lib/portal/store/json-portal-store";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { PortalStore, ValueSurveyResponse } from "../lib/portal/store/types";
import { createSession } from "../lib/portal/auth/tokens";
import { loadValorConfig } from "../lib/portal/survey/valor/config";
import { saveValueStep, startValueResponse, type StepDir, type ValorLinkRef } from "../lib/portal/survey/valor/service";
import { ensureValueLink, renewValueLink } from "../lib/portal/survey/valor/tokens";
import { testDbUrl, truncateAll } from "./harness";
import { bothTraces, diffTraces } from "./parity";

const ENV = { PORTAL_SESSION_SECRET: "secreto-de-prueba-0123456789", PORTAL_BASE_URL: "https://portal.ejemplo.pe" };
const T0 = new Date("2026-11-20T15:00:00Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const cfg = loadValorConfig({ force: true });

let pg: PgPortalStore;
let pg2: PgPortalStore;

beforeAll(async () => {
  await truncateAll(testDbUrl());
  pg = PgPortalStore.connect(testDbUrl());
  pg2 = PgPortalStore.connect(testDbUrl());
});
afterAll(async () => {
  await pg?.close();
  await pg2?.close();
});

/** La respuesta sin su respondentHash (sale de una cookie aleatoria en el servicio). */
const shown = (r: ValueSurveyResponse | null) => (r ? { ...r, respondentHash: "<hash>" } : r);
/** Resultado de saveValueStep comparable (la respuesta trae el hash aleatorio). */
const saved = (x: Awaited<ReturnType<typeof saveValueStep>>) => (x.ok ? { ok: true, next: x.next, response: shown(x.response) } : x.reason === "datos" ? { ...x, response: shown(x.response) } : x);

/** Todo ValueSurveyRepo, en orden fijo (las escrituras que fallan van al final: en Postgres gastan un número de secuencia). */
async function repoScenario(s: PortalStore, trace: (label: string, v: unknown) => void): Promise<void> {
  const up = await s.upsertCompanies([
    { ruc: "20300000001", razonSocial: "TRANSPORTES VALOR UNO S.A.C." },
    { ruc: "20300000002", razonSocial: "LOGÍSTICA VALOR DOS E.I.R.L." },
  ]);
  const A = up.ids["20300000001"]!;
  const B = up.ids["20300000002"]!;
  const frank = await s.upsertUser({ nombre: "Frank Valor", whatsapp: "51900000101", rol: "vendedor" });
  await s.setOwner(A, frank.id);

  // ── enlaces ──
  const l1 = await s.createValueLink({ companyId: A, tokenHash: "a".repeat(64), version: 1, createdBy: frank.id, at: at(0) });
  trace("link.create", l1);
  trace("link.createB", await s.createValueLink({ companyId: B, tokenHash: "b".repeat(64), version: 1, at: at(1) }));
  trace("link.byHash", await s.getValueLinkByTokenHash("a".repeat(64)));
  trace("link.byHashMissing", await s.getValueLinkByTokenHash("z".repeat(64)));
  trace("link.active", await s.getActiveValueLink(A));
  await s.markValueLinkOpened(l1.id, at(2));
  await s.markValueLinkOpened(l1.id, at(5));
  await s.markValueLinkOpened(999_999, at(5));
  trace("link.opened", await s.getValueLinkByTokenHash("a".repeat(64)));
  trace("link.revoke", await s.revokeValueLink(l1.id, at(6)));
  trace("link.revokeAgain", await s.revokeValueLink(l1.id, at(7)));
  trace("link.revokeMissing", await s.revokeValueLink(999_999, at(7)));
  trace("link.activeAfterRevoke", await s.getActiveValueLink(A));
  const l2 = await s.createValueLink({ companyId: A, tokenHash: "c".repeat(64), version: 2, at: at(8) });
  trace("link.active2", await s.getActiveValueLink(A));
  trace("link.listAll", await s.listValueLinks());
  trace("link.listA", await s.listValueLinks({ companyIds: [A] }));
  trace("link.listNone", await s.listValueLinks({ companyIds: [] }));

  // ── respuestas ──
  const r1 = await s.createValueResponse({ origen: "empresa", linkId: l2.id, companyId: A, respondentHash: "h1", answers: { orden: ["precio", "stock", "cpk"] }, at: at(10) });
  trace("resp.create", r1);
  const r2 = await s.createValueResponse({ origen: "general", empresaTexto: "Empresa Desconocida", respondentHash: "h2", at: at(11) });
  trace("resp.createGeneral", r2);
  const r3 = await s.createValueResponse({ origen: "empresa", linkId: l2.id, companyId: A, respondentHash: "h3", esPrueba: true, pruebaMotivo: "sesion", at: at(12) });
  trace("resp.createPrueba", r3);
  const r4 = await s.createValueResponse({ origen: "empresa", companyId: B, respondentHash: "h4", at: at(13) });
  trace("resp.get", await s.getValueResponse(r1.id));
  trace("resp.getMissing", await s.getValueResponse(999_999));
  trace("resp.byRespondent", await s.getValueResponseByRespondent("h2"));
  trace("resp.byRespondentMissing", await s.getValueResponseByRespondent("nadie"));

  trace("resp.save1", await s.saveValueResponse(r1.id, { answers: { cargo: "otro", cargoOtro: "Jefe de almacén" }, paso: 1 }, at(14)));
  trace("resp.save2", await s.saveValueResponse(r1.id, { answers: { cargoOtro: null, mas: ["precio", "stock", "cpk"], notas: { precio: 4, stock: 5 } }, paso: 2 }, at(15)));
  trace("resp.saveBack", await s.saveValueResponse(r1.id, { answers: { comparacion: { precio: "mejor" } }, paso: 1 }, at(16)));
  trace("resp.saveEmpty", await s.saveValueResponse(r1.id, {}, at(17)));
  trace("resp.complete", await s.saveValueResponse(r1.id, { answers: { nps: 0, npsPorque: "Precio alto" }, paso: 11, completar: true }, at(18)));
  trace("resp.completeAgain", await s.saveValueResponse(r1.id, { completar: true }, at(19)));
  trace("resp.saveMissing", await s.saveValueResponse(999_999, { paso: 3 }, at(19)));
  trace("resp.saveR4", await s.saveValueResponse(r4.id, { answers: { masCompra: ["precio", "otro"], masCompraOtro: "Más visitas" }, paso: 8 }, at(20)));

  trace("resp.link", await s.linkValueResponse(r2.id, B, frank.id, at(21)));
  trace("resp.listAfterLink", (await s.listValueResponses({ sinEmpresa: true })).map((r) => r.id));
  trace("resp.unlink", await s.linkValueResponse(r2.id, null, frank.id, at(22)));
  trace("resp.linkMissing", await s.linkValueResponse(999_999, A, null, at(22)));

  trace("resp.list", await s.listValueResponses());
  trace("resp.listPruebas", (await s.listValueResponses({ incluirPruebas: true })).map((r) => r.id));
  trace("resp.listCompany", (await s.listValueResponses({ companyId: A, incluirPruebas: true })).map((r) => r.id));
  trace("resp.listCompanyIds", (await s.listValueResponses({ companyIds: [B] })).map((r) => r.id));
  trace("resp.listCompanyIdsEmpty", await s.listValueResponses({ companyIds: [] }));
  trace("resp.listOwner", (await s.listValueResponses({ ownerUserId: frank.id })).map((r) => r.id));
  trace("resp.listCompleta", (await s.listValueResponses({ estado: "completa" })).map((r) => r.id));
  trace("resp.listParcial", (await s.listValueResponses({ estado: "parcial", incluirPruebas: true })).map((r) => r.id));
  trace("resp.listGeneral", (await s.listValueResponses({ origen: "general" })).map((r) => r.id));
  trace("resp.listSinEmpresa", (await s.listValueResponses({ sinEmpresa: true })).map((r) => r.id));

  // ── invitaciones ──
  trace("inv.empty", await s.recordValueInvites([]));
  trace("inv.record", await s.recordValueInvites([
    { companyId: A, canal: "correo_cco", tipo: "invitacion", userId: frank.id, at: at(30) },
    { companyId: B, canal: "whatsapp", tipo: "invitacion", at: at(31) },
    { companyId: A, canal: "correo_personal", tipo: "recordatorio", userId: frank.id, at: at(40) },
  ]));
  trace("inv.list", await s.listValueInvites());
  trace("inv.listA", await s.listValueInvites({ companyIds: [A] }));
  trace("inv.listNone", await s.listValueInvites({ companyIds: [] }));

  // ── agrupado por temas (resultados) ──
  trace("themes.none", await s.getValueThemes("k1"));
  trace("themes.save", await s.saveValueThemes({ key: "k1", data: { temas: [{ tema: "Stock", ids: [1, 2] }] }, createdBy: frank.id, at: at(50) }));
  trace("themes.replace", await s.saveValueThemes({ key: "k1", data: { temas: [] }, at: at(51) }));
  trace("themes.get", await s.getValueThemes("k1"));

  // ── lo que falla, al final ──
  trace("link.dupFails", await s.createValueLink({ companyId: B, tokenHash: "b".repeat(64), version: 9 }).then(() => "creó", () => "lanzó"));
  trace("resp.dupFails", await s.createValueResponse({ origen: "general", respondentHash: "h1" }).then(() => "creó", () => "lanzó"));
}

/** El recorrido del servicio: enlaces con token, empezar, pasos, retomar, dos personas, prueba con sesión y general. */
async function serviceScenario(s: PortalStore, trace: (label: string, v: unknown) => void): Promise<void> {
  const up = await s.upsertCompanies([{ ruc: "20300000011", razonSocial: "TRANSPORTES SERVICIO S.A.C." }, { ruc: "20300000012", razonSocial: "OTRA EMPRESA SAC" }]);
  const A = up.ids["20300000011"]!;
  await s.updateCompany(A, { esCliente: true });
  const link = await ensureValueLink(s, A, { env: ENV, now: at(0) });
  trace("svc.link", { ...link.link, token: link.token });
  const ref: ValorLinkRef = { kind: "empresa", token: link.token };
  const rnd = () => 0;
  const form = (entries: [string, string][]) => {
    const f = new FormData();
    for (const [k, v] of entries) f.append(k, v);
    return f;
  };
  const step = (r: ValorLinkRef, cookie: string, n: number, entries: [string, string][], dir: StepDir = "siguiente", min = n) =>
    saveValueStep(s, { ref: r, cookieValue: cookie, step: n, dir, form: form(entries), now: at(100 + min), cfg });

  const a = await startValueResponse(s, { ref, now: at(1), cfg, rnd });
  const b = await startValueResponse(s, { ref, now: at(2), cfg, rnd });
  if (!a.ok || !b.ok) throw new Error("no empezó");
  trace("svc.startA", shown(a.response));
  await step(ref, a.cookieValue, 1, [["cargo", "dueno"]]);
  await step(ref, b.cookieValue, 1, [["cargo", "flota"]]);
  trace("svc.step2", saved(await step(ref, a.cookieValue, 2, [["mas", "precio"], ["mas", "stock"], ["mas", "credito"]])));
  trace("svc.step3bad", saved(await step(ref, a.cookieValue, 3, [["menos", "precio"]])));
  await step(ref, a.cookieValue, 3, [["menos", "marca"]]);
  await step(ref, a.cookieValue, 4, [["nota_precio", "5"]]);
  for (let n = 5; n <= 8; n++) await step(ref, a.cookieValue, n, [], "saltar");
  trace("svc.retomar", (await s.getValueResponseByRespondent(a.response.respondentHash))?.paso);
  await step(ref, a.cookieValue, 9, [["nps", "8"]]);
  await step(ref, a.cookieValue, 10, [["extranaria", "La atención"]]);
  trace("svc.complete", shown((await step(ref, a.cookieValue, 11, [["inspeccion", "si"], ["inspeccionCelular", "987654321"]])).ok ? await s.getValueResponseByRespondent(a.response.respondentHash) : null));

  const user = await s.upsertUser({ nombre: "Usuario Portal", whatsapp: "51900000102", rol: "vendedor" });
  const ses = await createSession(s, user.id, { now: at(3) });
  const p = await startValueResponse(s, { ref, sessionCookie: ses.cookieValue, now: at(3), cfg, rnd });
  trace("svc.prueba", p.ok && { esPrueba: p.response.esPrueba, motivo: p.response.pruebaMotivo });

  const general: ValorLinkRef = { kind: "general" };
  const g1 = await startValueResponse(s, { ref: general, form: form([["empresa", "Transportes Servicio"]]), now: at(4), cfg, rnd });
  const g2 = await startValueResponse(s, { ref: general, form: form([["empresa", "20399999999"]]), now: at(5), cfg, rnd });
  trace("svc.general", [g1, g2].map((g) => (g.ok ? { companyId: g.response.companyId === A ? "A" : g.response.companyId, texto: g.response.empresaTexto } : g)));

  const renewed = await renewValueLink(s, A, { env: ENV, now: at(6) });
  trace("svc.revoked", saved(await step(ref, b.cookieValue, 2, [["mas", "precio"], ["mas", "stock"], ["mas", "credito"]])));
  trace("svc.renewed", renewed.link.version);
  trace("svc.list", (await s.listValueResponses({ companyId: A })).map(shown));
}

describe("encuesta de valor: store JSON = Postgres", () => {
  it("todo ValueSurveyRepo: mismas salidas", async () => {
    const { json, pg: p } = await bothTraces<PortalStore>(JsonPortalStore.memory(), pg, repoScenario);
    expect(diffTraces(json, p)).toEqual([]);
    expect(json["link.dupFails"]).toBe("lanzó");
    expect(json["resp.dupFails"]).toBe("lanzó");
  });

  it("recorrido del servicio: mismas salidas", async () => {
    await truncateAll(testDbUrl());
    const { json, pg: p } = await bothTraces<PortalStore>(JsonPortalStore.memory(), pg, serviceScenario);
    expect(diffTraces(json, p)).toEqual([]);
    expect(json["svc.revoked"]).toEqual({ ok: false, reason: "invalido" });
  });
});

describe("encuesta de valor: concurrencia en Postgres", () => {
  it("dos pasos guardados a la vez en la misma respuesta (dos instancias): se combinan, ninguno pisa al otro", async () => {
    await truncateAll(testDbUrl());
    const { ids } = await pg.upsertCompanies([{ ruc: "20300000021", razonSocial: "CONCURRENTE SAC" }]);
    const A = ids["20300000021"]!;
    const r = await pg.createValueResponse({ origen: "empresa", companyId: A, respondentHash: "conc", answers: { orden: ["precio"] }, at: T0 });
    for (let round = 0; round < 5; round++) {
      await Promise.all([
        pg.saveValueResponse(r.id, { answers: { cargo: `c${round}`, mas: ["precio", "stock", "cpk"] }, paso: 2 }, at(round)),
        pg2.saveValueResponse(r.id, { answers: { nps: round, npsPorque: `p${round}` }, paso: 9 }, at(round)),
        pg.saveValueResponse(r.id, { answers: { extranaria: `e${round}` }, paso: 10 }, at(round)),
      ]);
      const back = (await pg.getValueResponse(r.id))!;
      expect(back.answers).toEqual({ orden: ["precio"], cargo: `c${round}`, mas: ["precio", "stock", "cpk"], nps: round, npsPorque: `p${round}`, extranaria: `e${round}` });
      expect(back.paso).toBe(10);
    }
    // y lo mismo en el store JSON (una sola instancia)
    const js = JsonPortalStore.memory();
    const { ids: jids } = await js.upsertCompanies([{ ruc: "20300000021", razonSocial: "CONCURRENTE SAC" }]);
    const jr = await js.createValueResponse({ origen: "empresa", companyId: jids["20300000021"]!, respondentHash: "conc", answers: { orden: ["precio"] }, at: T0 });
    await Promise.all([
      js.saveValueResponse(jr.id, { answers: { cargo: "c0" }, paso: 1 }, T0),
      js.saveValueResponse(jr.id, { answers: { nps: 0 }, paso: 9 }, T0),
    ]);
    expect((await js.getValueResponse(jr.id))!.answers).toEqual({ orden: ["precio"], cargo: "c0", nps: 0 });
  });

  it("completar a la vez desde dos instancias: completedAt una sola vez (el primero)", async () => {
    const { ids } = await pg.upsertCompanies([{ ruc: "20300000022", razonSocial: "DOBLE ENVIO SAC" }]);
    const r = await pg.createValueResponse({ origen: "empresa", companyId: ids["20300000022"]!, respondentHash: "doble", at: T0 });
    await pg.saveValueResponse(r.id, { completar: true }, at(1));
    await Promise.all([pg.saveValueResponse(r.id, { completar: true }, at(2)), pg2.saveValueResponse(r.id, { completar: true }, at(3))]);
    const back = (await pg.getValueResponse(r.id))!;
    expect(back.estado).toBe("completa");
    expect(back.completedAt).toEqual(at(1));
  });
});
