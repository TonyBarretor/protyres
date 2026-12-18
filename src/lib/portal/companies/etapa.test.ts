/**
 * Corrida U (parte A) — etapa de la empresa en el proceso (la etiqueta principal de las listas): Sin asignar → Asignada ·
 * sin agendar → Agendada → Contactada → las etapas del pipeline desde Visita realizada. Derivada de los datos (dueño,
 * acciones pendientes y hechas, citas, visitas, cotizaciones, OC y la etapa de la oportunidad). RUC y nombres inventados.
 */
import { describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store/json-portal-store";
import { ETAPAS, ETAPA_LABEL, etapaDe, etapasPorEmpresa, etapaDeEmpresa, type EtapaDatos } from "./etapa";
import { AVANCE_LABEL, AVANCES } from "../centro/avance";

const base: EtapaDatos = { owned: true, pendiente: false, contactada: false, visita: false, cotizacion: false, pedido: false, oportunidad: null };

describe("etapaDe (puro)", () => {
  it("sin dueño: Sin asignar (gris), aunque tenga algo registrado", () => {
    expect(etapaDe({ ...base, owned: false })).toEqual({ id: "sin_asignar", label: "Sin asignar", tono: "gris" });
    expect(etapaDe({ ...base, owned: false, pendiente: true, visita: true }).id).toBe("sin_asignar");
  });

  it("con dueño y nada pendiente ni hecho: Asignada · sin agendar (ámbar)", () => {
    expect(etapaDe(base)).toEqual({ id: "asignada_sin_agendar", label: "Asignada · sin agendar", tono: "ambar" });
    // una oportunidad en Prospecto no cuenta como acción
    expect(etapaDe({ ...base, oportunidad: { etapa: "prospecto", closedAt: null } }).id).toBe("asignada_sin_agendar");
  });

  it("una acción pendiente (o la oportunidad en Cita agendada): Agendada", () => {
    expect(etapaDe({ ...base, pendiente: true })).toMatchObject({ id: "agendada", label: "Agendada" });
    expect(etapaDe({ ...base, oportunidad: { etapa: "cita_agendada", closedAt: null } }).id).toBe("agendada");
  });

  it("una acción hecha: Contactada (aunque tenga otra pendiente)", () => {
    expect(etapaDe({ ...base, contactada: true })).toMatchObject({ id: "contactada", label: "Contactada" });
    expect(etapaDe({ ...base, contactada: true, pendiente: true }).id).toBe("contactada");
  });

  it("desde la visita, las etapas del pipeline (por lo registrado o por la oportunidad abierta)", () => {
    expect(etapaDe({ ...base, contactada: true, visita: true })).toMatchObject({ id: "visita_realizada", label: "Visita realizada" });
    expect(etapaDe({ ...base, oportunidad: { etapa: "visita_realizada", closedAt: null } }).id).toBe("visita_realizada");
    expect(etapaDe({ ...base, visita: true, cotizacion: true })).toMatchObject({ id: "cotizacion_enviada", label: "Cotización enviada" });
    expect(etapaDe({ ...base, oportunidad: { etapa: "cotizacion_enviada", closedAt: null } }).id).toBe("cotizacion_enviada");
    expect(etapaDe({ ...base, cotizacion: true, oportunidad: { etapa: "negociacion", closedAt: null } })).toMatchObject({ id: "negociacion", label: "Negociación" });
    expect(etapaDe({ ...base, pedido: true })).toMatchObject({ id: "cerrado_ganado", label: "Cerrado ganado", tono: "verde" });
    expect(etapaDe({ ...base, oportunidad: { etapa: "cerrado_ganado", closedAt: new Date() } }).id).toBe("cerrado_ganado");
  });

  it("la oportunidad más reciente cerrada como perdida: Cerrado perdido (gris), salvo que haya pedido", () => {
    expect(etapaDe({ ...base, contactada: true, visita: true, oportunidad: { etapa: "cerrado_perdido", closedAt: new Date() } })).toEqual({ id: "cerrado_perdido", label: "Cerrado perdido", tono: "gris" });
    expect(etapaDe({ ...base, pedido: true, oportunidad: { etapa: "cerrado_perdido", closedAt: new Date() } }).id).toBe("cerrado_ganado");
  });

  it("los ids siguen el orden del proceso y cada uno tiene etiqueta; ninguno es rojo", () => {
    expect(ETAPAS).toEqual(["sin_asignar", "asignada_sin_agendar", "agendada", "contactada", "visita_realizada", "cotizacion_enviada", "negociacion", "cerrado_ganado", "cerrado_perdido"]);
    for (const id of ETAPAS) expect(ETAPA_LABEL[id]).toBeTruthy();
  });
});

describe("centro de compra: etiqueta secundaria con su nombre delante (los ids no cambian)", () => {
  it("Centro de compra: por ubicar / oficina visitada / ubicado / decisor identificado", () => {
    // corrida U: antes "Sin ubicar" (en rojo) se leía como "no tiene dirección"; el comportamiento pedido cambia la etiqueta
    expect(AVANCES).toEqual(["sin_ubicar", "oficina_visitada", "centro_ubicado", "decisor_identificado"]);
    expect(AVANCES.map((a) => AVANCE_LABEL[a])).toEqual(["Centro de compra: por ubicar", "Centro de compra: oficina visitada", "Centro de compra: ubicado", "Centro de compra: decisor identificado"]);
  });
});

async function world() {
  const s = JsonPortalStore.memory();
  const u = await s.upsertUser({ nombre: "Vendedora Prueba", whatsapp: "51900000001", rol: "vendedor" });
  const rucs = ["20500000011", "20500000012", "20500000013", "20500000014", "20500000015", "20500000016", "20500000017"];
  const up = await s.upsertCompanies(rucs.map((ruc, i) => ({ ruc, razonSocial: `EMPRESA ${i + 1} SAC`, unidades: 12 })));
  const ids = rucs.map((r) => up.ids[r]!);
  return { s, u, ids };
}

describe("etapasPorEmpresa (lee lo registrado en lote)", () => {
  it("cada empresa en su etapa, en una sola ronda", async () => {
    const { s, u, ids } = await world();
    const [libre, asignada, agendada, contactada, visitada, cotizada, perdida] = ids;
    for (const id of ids.slice(1)) await s.setOwner(id, u.id);
    const now = new Date("2026-12-17T15:00:00Z");
    await s.createNextAction({ companyId: agendada, userId: u.id, tipo: "llamar", dueAt: new Date("2026-12-18T14:00:00Z"), origen: "agenda" });
    await s.addActivity({ companyId: contactada, userId: u.id, tipo: "llamada", data: { resultado: "no_contesto" } });
    await s.addActivity({ companyId: visitada, userId: u.id, tipo: "visita" });
    const opp = await s.createOpportunity({ companyId: cotizada, ownerUserId: u.id, etapa: "prospecto" });
    await s.moveStage(opp.id, "cotizacion_enviada", u.id);
    const lost = await s.createOpportunity({ companyId: perdida, ownerUserId: u.id });
    await s.moveStage(lost.id, "cerrado_perdido", u.id);
    // una tarea cancelada o reemplazada no deja la empresa agendada
    const t = await s.createNextAction({ companyId: asignada, userId: u.id, tipo: "whatsapp", dueAt: now, origen: "agenda" });
    await s.updateNextAction(t.action!.id, { estado: "cancelada" });
    const companies = await s.getCompaniesByIds(ids);
    const m = await etapasPorEmpresa(s, companies, { now });
    expect(ids.map((id) => m.get(id)?.id)).toEqual(["sin_asignar", "asignada_sin_agendar", "agendada", "contactada", "visita_realizada", "cotizacion_enviada", "cerrado_perdido"]);
    expect(libre).toBeTruthy();
  });

  it("una cita programada deja la empresa agendada; una OC la deja como Cerrado ganado", async () => {
    const { s, u, ids } = await world();
    await s.setOwner(ids[0], u.id);
    await s.setOwner(ids[1], u.id);
    await s.addAppointment({ companyId: ids[0], userId: u.id, startsAt: new Date("2026-12-20T15:00:00Z") });
    await s.addPurchaseOrder({ companyId: ids[1], userId: u.id, numero: "4500" });
    expect((await etapaDeEmpresa(s, (await s.getCompany(ids[0]))!)).id).toBe("agendada");
    expect((await etapaDeEmpresa(s, (await s.getCompany(ids[1]))!)).id).toBe("cerrado_ganado");
  });

  it("sin empresas: mapa vacío sin leer nada", async () => {
    const { s } = await world();
    expect((await etapasPorEmpresa(s, [])).size).toBe(0);
  });
});
