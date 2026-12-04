/**
 * Corrida N — oportunidades de la encuesta de valor: la lista (inspección, detractores, menos de la mitad), la próxima
 * acción (crea, actualiza la suya, no pisa la del vendedor) y Agendar la inspección con el mecanismo de citas.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { JsonPortalStore } from "../../store/json-portal-store";
import type { PortalUser, ValueSurveyAnswers } from "../../store/types";
import { loadValorConfig } from "./config";
import { loadValorDataset } from "./dataset";
import { applyValorFollowUp, defaultInspectionDate, listValorOpportunities, notedFollowUps, scheduleValorInspection, valorActionKind } from "./opportunities";

const cfg = loadValorConfig({ force: true });
const NOW = new Date("2026-12-03T15:00:00Z");

let store: JsonPortalStore;
let frank: PortalUser;
let lucia: PortalUser;
let sup: PortalUser;
let ids: number[];

async function respond(companyId: number | null, answers: ValueSurveyAnswers, opts: { prueba?: boolean; parcial?: boolean } = {}) {
  const r = await store.createValueResponse({ origen: companyId === null ? "general" : "empresa", companyId, empresaTexto: companyId === null ? "Kallpa" : null, respondentHash: `h${Math.random()}`, esPrueba: opts.prueba, at: NOW });
  return (await store.saveValueResponse(r.id, { answers, paso: 11, completar: !opts.parcial }, NOW))!;
}

beforeEach(async () => {
  store = JsonPortalStore.memory();
  frank = await store.upsertUser({ nombre: "Frank", whatsapp: "51900000001", rol: "vendedor" });
  lucia = await store.upsertUser({ nombre: "Lucía", whatsapp: "51900000002", rol: "vendedor" });
  sup = await store.upsertUser({ nombre: "Ana", whatsapp: "51900000003", rol: "supervisor" });
  const res = await store.upsertCompanies([
    { ruc: "20999000001", razonSocial: "EMPRESA UNO S.A.C.", unidades: 20 },
    { ruc: "20999000002", razonSocial: "EMPRESA DOS S.A.C.", unidades: 40 },
    { ruc: "20999000003", razonSocial: "EMPRESA TRES S.A.C.", unidades: 60 },
  ]);
  ids = Object.values(res.ids).sort((a, b) => a - b);
  await store.updateCompany(ids[0]!, { ownerUserId: frank.id, esCliente: true });
  await store.updateCompany(ids[1]!, { ownerUserId: lucia.id, esCliente: true });
});

describe("lista de oportunidades", () => {
  it("inspección (con nombre, celular y horario), detractores 0–6 y menos de la mitad; parciales sí, pruebas no", async () => {
    await respond(ids[0]!, { mas: ["precio", "stock", "entrega"], nps: 4, npsPorque: "Demoran", participacion: "menos_cuarto", masCompra: ["precio", "ya_todo"], inspeccion: "si", inspeccionNombre: "Juan", inspeccionCelular: "987654321", inspeccionHorario: "Mañanas" });
    await respond(ids[1]!, { mas: ["precio", "stock", "entrega"], nps: 9, participacion: "mas_mitad" });
    await respond(ids[2]!, { mas: ["precio"], nps: 7, inspeccion: "si", inspeccionNombre: "Rosa" }, { parcial: true });
    await respond(ids[0]!, { mas: ["precio", "stock", "entrega"], nps: 0, inspeccion: "si", participacion: "menos_cuarto" }, { prueba: true });
    const ds = await loadValorDataset(store, sup);
    const o = listValorOpportunities(ds.items, cfg);
    expect(o.inspeccion.map((x) => [x.empresa, x.nombre, x.estado])).toEqual([
      ["EMPRESA TRES S.A.C.", "Rosa", "parcial"],
      ["EMPRESA UNO S.A.C.", "Juan", "completa"],
    ]);
    expect(o.inspeccion.find((x) => x.nombre === "Juan")!.accion).toBe("Encuesta de valor: agendar la inspección gratuita que pidió Juan, 987654321 (mejor horario: Mañanas).");
    expect(o.detractor.map((x) => x.nps)).toEqual([4]);
    expect(o.detractor[0]!.accion).toBe("Encuesta de valor: llamar: nos dio 4/10 en recomendación («Demoran»).");
    expect(o.menos_mitad.map((x) => x.empresa)).toEqual(["EMPRESA UNO S.A.C."]);
    expect(o.menos_mitad[0]!.accion).toBe("Encuesta de valor: conversar qué le falta para comprarnos más: nos compra menos de la cuarta parte (pide: mejor precio).");
    expect(valorActionKind(o.detractor[0]!.accion)).toBe("detractor");
    expect(valorActionKind("Llamar el lunes")).toBeNull();
  });
});

describe("próxima acción", () => {
  it("sin próxima acción: la crea (abre la oportunidad si no hay) y deja la tarea; repetir no duplica", async () => {
    const r = await respond(ids[0]!, { nps: 3, participacion: "menos_cuarto" });
    const a = await applyValorFollowUp(store, { responseId: r.id, kind: "detractor", user: frank, cfg, now: NOW });
    expect(a).toMatchObject({ ok: true, status: "creada" });
    const opp = (await store.getOpenOpportunity(ids[0]!))!;
    expect(opp.proximaAccion).toBe("Encuesta de valor: llamar: nos dio 3/10 en recomendación.");
    expect(opp.proximaAccionAt).toEqual(NOW);
    const b = await applyValorFollowUp(store, { responseId: r.id, kind: "detractor", user: frank, cfg, now: NOW });
    expect(b).toMatchObject({ ok: true, status: "igual" });
    const acts = await store.listActivities({ companyId: ids[0]! });
    expect(acts.filter((x) => x.tipo === "tarea")).toHaveLength(1);
    expect(notedFollowUps(acts).has(`${r.id}:detractor`)).toBe(true);
  });

  it("no pisa la próxima acción que escribió el vendedor; la suya la reemplaza solo una de igual o mayor prioridad", async () => {
    const r = await respond(ids[0]!, { nps: 3, participacion: "menos_cuarto" });
    const { opportunity } = await store.openOrCreateOpportunity({ companyId: ids[0]!, ownerUserId: frank.id, createdBy: frank.id });
    await store.updateOpportunity(opportunity.id, { proximaAccion: "Llevar muestras el lunes", proximaAccionAt: NOW });
    const kept = await applyValorFollowUp(store, { responseId: r.id, kind: "detractor", user: frank, cfg, now: NOW });
    expect(kept).toMatchObject({ ok: true, status: "conservada" });
    expect((await store.getOpportunity(opportunity.id))!.proximaAccion).toBe("Llevar muestras el lunes");
    expect((await store.listActivities({ companyId: ids[0]! })).some((x) => x.tipo === "tarea" && x.texto.startsWith("Encuesta de valor: llamar"))).toBe(true);

    await store.updateOpportunity(opportunity.id, { proximaAccion: null, proximaAccionAt: null });
    expect(await applyValorFollowUp(store, { responseId: r.id, kind: "menos_mitad", user: frank, cfg, now: NOW })).toMatchObject({ status: "creada" });
    expect(await applyValorFollowUp(store, { responseId: r.id, kind: "detractor", user: frank, cfg, now: NOW })).toMatchObject({ status: "actualizada" });
    expect(valorActionKind((await store.getOpportunity(opportunity.id))!.proximaAccion)).toBe("detractor");
    expect(await applyValorFollowUp(store, { responseId: r.id, kind: "menos_mitad", user: frank, cfg, now: NOW })).toMatchObject({ status: "conservada" });
    expect(valorActionKind((await store.getOpportunity(opportunity.id))!.proximaAccion)).toBe("detractor");
  });

  it("el aviso no duplica el punto de una razón social que termina en punto («S.A.C..», visto en el navegador)", async () => {
    const r = await respond(ids[0]!, { nps: 3 });
    const a = await applyValorFollowUp(store, { responseId: r.id, kind: "detractor", user: frank, cfg, now: NOW });
    expect(a.text).toBe("Próxima acción anotada en EMPRESA UNO S.A.C.");
    expect(a.text).not.toContain("..");
  });

  it("permisos: la empresa de otro vendedor no; sin empresa no; de prueba no", async () => {
    const r = await respond(ids[1]!, { nps: 2 });
    expect(await applyValorFollowUp(store, { responseId: r.id, kind: "detractor", user: frank, cfg, now: NOW })).toMatchObject({ ok: false, text: "Esa empresa es de otro vendedor." });
    expect(await applyValorFollowUp(store, { responseId: r.id, kind: "detractor", user: sup, cfg, now: NOW })).toMatchObject({ ok: true });
    const g = await respond(null, { nps: 2 });
    expect(await applyValorFollowUp(store, { responseId: g.id, kind: "detractor", user: sup, cfg, now: NOW })).toMatchObject({ ok: false });
    const t = await respond(ids[0]!, { nps: 2 }, { prueba: true });
    expect(await applyValorFollowUp(store, { responseId: t.id, kind: "detractor", user: frank, cfg, now: NOW })).toMatchObject({ ok: false, text: "No encuentro esa respuesta." });
    const ok = await respond(ids[0]!, { nps: 9 });
    expect(await applyValorFollowUp(store, { responseId: ok.id, kind: "detractor", user: frank, cfg, now: NOW })).toMatchObject({ ok: false });
  });
});

describe("Agendar la inspección", () => {
  it("cita con el Dpto. Técnico, etapa Cita agendada, próxima acción en la fecha; la segunda vez no duplica", async () => {
    const r = await respond(ids[0]!, { inspeccion: "si", inspeccionNombre: "Juan", inspeccionCelular: "987654321", inspeccionHorario: "Mañanas" });
    const when = defaultInspectionDate(NOW);
    expect(when.toISOString()).toBe("2026-12-04T14:00:00.000Z"); // viernes 4, 9:00 de Lima
    const s = await scheduleValorInspection(store, { responseId: r.id, user: frank, startsAt: when, cfg, now: NOW });
    expect(s).toMatchObject({ ok: true, duplicate: false, assigned: false });
    if (!s.ok) throw new Error(s.text);
    expect(s.appointment).toMatchObject({ conTecnico: true, estado: "programada", companyId: ids[0] });
    expect(s.appointment.notas).toBe("Inspección gratuita (encuesta de valor): Juan · 987654321 · mejor horario: Mañanas");
    expect(s.opportunity.etapa).toBe("cita_agendada");
    expect(s.opportunity.proximaAccionAt).toEqual(when);
    const acts = await store.listActivities({ companyId: ids[0]! });
    expect(acts.find((a) => a.tipo === "cita")!.data).toMatchObject({ encuestaValor: { responseId: r.id, kind: "inspeccion" } });
    expect(notedFollowUps(acts).has(`${r.id}:inspeccion`)).toBe(true);
    const again = await scheduleValorInspection(store, { responseId: r.id, user: frank, startsAt: when, cfg, now: NOW });
    expect(again).toMatchObject({ ok: true, duplicate: true });
    expect(await store.listAppointments({ companyId: ids[0]! })).toHaveLength(1);
  });

  it("empresa sin dueño: el vendedor que agenda se la asigna; la de otro vendedor no; sin pedido de inspección no", async () => {
    const r = await respond(ids[2]!, { inspeccion: "si", inspeccionNombre: "Rosa" });
    const s = await scheduleValorInspection(store, { responseId: r.id, user: frank, startsAt: defaultInspectionDate(NOW), cfg, now: NOW });
    expect(s).toMatchObject({ ok: true, assigned: true });
    expect((await store.getCompany(ids[2]!))!.ownerUserId).toBe(frank.id);
    const other = await respond(ids[1]!, { inspeccion: "si" });
    expect(await scheduleValorInspection(store, { responseId: other.id, user: frank, startsAt: NOW, cfg, now: NOW })).toMatchObject({ ok: false });
    const no = await respond(ids[0]!, { inspeccion: "no" });
    expect(await scheduleValorInspection(store, { responseId: no.id, user: frank, startsAt: NOW, cfg, now: NOW })).toMatchObject({ ok: false, text: "Esa respuesta no pidió la inspección gratuita." });
  });

  it("fecha por defecto: el día hábil siguiente (lunes a sábado) a las 9:00 de Lima", () => {
    // sábado 5 de diciembre 10:00 Lima -> domingo 6 se salta -> lunes 7
    expect(defaultInspectionDate(new Date("2026-12-05T15:00:00Z")).toISOString()).toBe("2026-12-07T14:00:00.000Z");
    // viernes -> sábado
    expect(defaultInspectionDate(new Date("2026-12-04T15:00:00Z")).toISOString()).toBe("2026-12-05T14:00:00.000Z");
  });
});
