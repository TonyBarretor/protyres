/**
 * Corrida N — contrato del store de la encuesta de valor (JSON), configuración y enlaces personales.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { JsonPortalStore } from "../../store/json-portal-store";
import { hashSurveyToken, isSurveyTokenShape } from "../tokens";
import { loadValorConfig, parseValorConfig } from "./config";
import { ensureValueLink, generalSurveyUrl, renewValueLink, valueLinkToken } from "./tokens";

const ENV = { PORTAL_SESSION_SECRET: "secreto-de-prueba-0123456789", PORTAL_BASE_URL: "https://portal.ejemplo.pe" };
const T0 = new Date("2026-12-01T15:00:00Z");

async function storeWithCompany() {
  const store = new JsonPortalStore();
  const { ids } = await store.upsertCompanies([{ ruc: "20999999901", razonSocial: "TRANSPORTES ALFA S.A.C." }]);
  return { store, id: Object.values(ids)[0]! };
}

describe("config/encuesta-valor.json", () => {
  it("se carga: 12 atributos, elegir 3 y 2", () => {
    const c = loadValorConfig({ force: true });
    expect(c.atributos).toHaveLength(12);
    expect(c.preguntas.mas.elegir).toBe(3);
    expect(c.preguntas.menos.elegir).toBe(2);
  });
  it("rechaza ids repetidos", () => {
    const raw = JSON.parse(fs.readFileSync(path.join(process.cwd(), "config", "encuesta-valor.json"), "utf8"));
    raw.atributos[1].id = raw.atributos[0].id;
    expect(() => parseValorConfig(raw)).toThrow(/inválido/);
  });
});

describe("enlace personal", () => {
  it("mismo enlace cada vez; forma de token de 43; revocar crea la versión siguiente y el viejo deja de ser el vigente", async () => {
    const { store, id } = await storeWithCompany();
    const a = await ensureValueLink(store, id, { env: ENV, now: T0 });
    const b = await ensureValueLink(store, id, { env: ENV, now: T0 });
    expect(isSurveyTokenShape(a.token)).toBe(true);
    expect(b.token).toBe(a.token);
    expect(a.url).toBe(`https://portal.ejemplo.pe/encuesta/v/${a.token}`);
    expect(a.link.tokenHash).toBe(hashSurveyToken(a.token));
    const c = await renewValueLink(store, id, { env: ENV, now: T0 });
    expect(c.token).not.toBe(a.token);
    expect(c.link.version).toBe(2);
    expect((await store.getValueLinkByTokenHash(a.link.tokenHash))!.revokedAt).toEqual(T0);
    expect((await store.getActiveValueLink(id))!.id).toBe(c.link.id);
  });
  it("otro secreto: el guardado no coincide y se crea uno nuevo", async () => {
    const { store, id } = await storeWithCompany();
    const a = await ensureValueLink(store, id, { env: ENV });
    const b = await ensureValueLink(store, id, { env: { ...ENV, SURVEY_LINK_SECRET: "otro-secreto-propio-de-encuestas" } });
    expect(b.token).not.toBe(a.token);
    expect(b.token).toBe(valueLinkToken(id, b.link.version, { ...ENV, SURVEY_LINK_SECRET: "otro-secreto-propio-de-encuestas" }));
  });
  it("enlace general", () => {
    expect(generalSurveyUrl(ENV)).toBe("https://portal.ejemplo.pe/encuesta/valor");
  });
});

describe("respuestas e invitaciones (store JSON)", () => {
  it("guarda paso a paso combinando, borra con null, completa una vez, excluye pruebas y persiste", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "valor-"));
    const file = path.join(dir, "store.json");
    const store = new JsonPortalStore(file);
    const { ids } = await store.upsertCompanies([{ ruc: "20999999901", razonSocial: "ALFA" }]);
    const id = Object.values(ids)[0]!;
    const r = await store.createValueResponse({ origen: "empresa", companyId: id, respondentHash: "h1", answers: { orden: ["precio", "stock"] }, at: T0 });
    await expect(store.createValueResponse({ origen: "empresa", companyId: id, respondentHash: "h1" })).rejects.toThrow();
    await store.saveValueResponse(r.id, { answers: { cargo: "dueno", cargoOtro: "x" }, paso: 1 }, T0);
    await store.saveValueResponse(r.id, { answers: { cargoOtro: null, mas: ["precio", "stock", "credito"] }, paso: 2 }, T0);
    const back = await store.saveValueResponse(r.id, { paso: 1 }, T0);
    expect(back!.paso).toBe(2);
    expect(back!.answers).toEqual({ orden: ["precio", "stock"], cargo: "dueno", mas: ["precio", "stock", "credito"] });
    const done = await store.saveValueResponse(r.id, { answers: { nps: 9 }, paso: 11, completar: true }, new Date(T0.getTime() + 1000));
    expect(done!.estado).toBe("completa");
    const again = await store.saveValueResponse(r.id, { completar: true }, new Date(T0.getTime() + 5000));
    expect(again!.completedAt).toEqual(new Date(T0.getTime() + 1000));
    await store.createValueResponse({ origen: "general", empresaTexto: "ALFA", respondentHash: "h2", esPrueba: true, pruebaMotivo: "sesion" });
    expect(await store.listValueResponses()).toHaveLength(1);
    expect(await store.listValueResponses({ incluirPruebas: true })).toHaveLength(2);
    expect(await store.listValueResponses({ sinEmpresa: true, incluirPruebas: true })).toHaveLength(1);
    await store.recordValueInvites([{ companyId: id, canal: "whatsapp", tipo: "invitacion", userId: 1, at: T0 }]);
    await store.flush();
    const s2 = new JsonPortalStore(file);
    const [again2] = await s2.listValueResponses({ companyId: id });
    expect(again2!.answers.nps).toBe(9);
    expect(again2!.completedAt).toEqual(new Date(T0.getTime() + 1000));
    expect((await s2.listValueInvites())[0]!.createdAt).toEqual(T0);
  });
});
