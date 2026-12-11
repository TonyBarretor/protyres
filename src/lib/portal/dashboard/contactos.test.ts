/**
 * Corrida M (Tablero) — contactos y visitas por vendedor y semana, tasa de contacto efectivo, embudo, "sin próximo paso",
 * atrasadas y permisos (el vendedor solo ve lo suyo). Store JSON en memoria; viernes 11/12/2026, 10:00 de Lima.
 */
import { describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store/json-portal-store";
import type { PortalUser } from "../store/types";
import { defaultProximaAccionConfig } from "../agenda/config";
import { atLimaHour } from "../agenda/fechas";
import { completeNextAction, noFui, reprogramarVisita, scheduleNextAction } from "../agenda";
import { embudo, tasa } from "./contactos";
import { loadContactosDashboard } from "./contactos-load";

const cfg = defaultProximaAccionConfig();
const NOW = new Date("2026-12-11T15:00:00Z");
const at = (day: string, hm = "10:00") => atLimaHour(day, hm)!;
const u = (x: PortalUser) => ({ id: x.id, nombre: x.nombre, rol: x.rol });

async function world() {
  const store = JsonPortalStore.memory();
  const frank = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
  const ana = await store.upsertUser({ nombre: "Ana Prueba", whatsapp: "51900000003", rol: "vendedor" });
  const sup = await store.upsertUser({ nombre: "Sara Supervisora", whatsapp: "51900000002", rol: "supervisor" });
  const { ids } = await store.upsertCompanies([
    { ruc: "20100000001", razonSocial: "TRANSPORTES PRISMA SAC" },
    { ruc: "20100000002", razonSocial: "ANCRO SRL" },
    { ruc: "20100000003", razonSocial: "CIVA SAC" },
    { ruc: "20100000004", razonSocial: "DELTA CARGO SAC" },
  ]);
  const [P, A, C, D] = ["20100000001", "20100000002", "20100000003", "20100000004"].map((r) => ids[r]);
  await store.setOwner(P, frank.id);
  await store.setOwner(A, frank.id);
  await store.setOwner(C, ana.id);
  await store.setOwner(D, ana.id);

  const paso = async (who: PortalUser, companyId: number, tipo: "llamar" | "whatsapp" | "correo" | "visita", day: string, resultado: string | null, hm = "10:00") => {
    const s = await scheduleNextAction(store, { companyId, tipo, user: u(who), dueAt: at(day, hm), conHora: tipo === "visita", origen: "agenda", now: at(day, "08:00"), cfg });
    if (!s.ok) throw new Error(s.text);
    if (resultado) {
      const c = await completeNextAction(store, { actionId: s.action.id, user: u(who), resultado, now: at(day, "11:00"), cfg });
      if (!c.ok) throw new Error(c.text);
    }
    return s.action;
  };
  // semana anterior (30/11): una llamada efectiva de Frank
  await paso(frank, P, "llamar", "2026-12-01", "contesto");
  // semana actual (07/12)
  await paso(frank, P, "llamar", "2026-12-07", "no_contesto");
  await paso(frank, P, "llamar", "2026-12-08", "contesto");
  await paso(frank, A, "whatsapp", "2026-12-08", "enviado");
  await paso(frank, P, "visita", "2026-12-08", "realizada", "15:00");
  const vA = await paso(frank, A, "visita", "2026-12-09", null, "15:00");
  await noFui(store, { actionId: vA.id, user: u(frank), motivo: "cliente_cancelo", nuevaFecha: { dueAt: at("2026-12-14", "15:00"), conHora: true }, now: at("2026-12-09", "18:00"), cfg });
  const vP = await paso(frank, P, "visita", "2026-12-10", null, "15:00");
  await reprogramarVisita(store, { actionId: vP.id, user: u(frank), dueAt: at("2026-12-11", "16:00"), conHora: true, now: at("2026-12-10", "12:00"), cfg });
  // citas de antes de la corrida M (sin fila): una reportada por el bot, otra sin registro
  await store.addAppointment({ companyId: A, userId: frank.id, startsAt: at("2026-12-07", "11:00") });
  await store.addActivity({ companyId: A, userId: frank.id, tipo: "visita", texto: "Visité Ancro", occurredAt: at("2026-12-07", "13:00") });
  await store.addAppointment({ companyId: P, userId: frank.id, startsAt: at("2026-12-08", "09:00") });
  // cotización y pedido de Prisma
  await store.addActivity({ companyId: P, userId: frank.id, tipo: "cotizacion", texto: "Cotización", occurredAt: at("2026-12-09", "12:00") });
  await store.addPurchaseOrder({ companyId: P, userId: frank.id, createdAt: at("2026-12-10", "12:00") });
  // Ana: una llamada efectiva y otra pendiente de ayer (atrasada); Delta sin nada (sin próximo paso)
  await paso(ana, C, "llamar", "2026-12-09", "contesto");
  await paso(ana, C, "llamar", "2026-12-10", null);
  return { store, frank, ana, sup, P, A, C, D };
}

describe("Tablero: contactos por vendedor y semana", () => {
  it("equipo: programados y hechos por tipo, tasa efectiva, visitas por estado y motivo, filas por vendedor", async () => {
    const w = await world();
    const d = await loadContactosDashboard(w.store, { scope: { kind: "equipo" }, users: w.store.listUsers(), now: NOW, cfg });
    expect(d.semanas).toHaveLength(8);
    const s = d.semanas[7];
    expect(s.start).toBe("2026-12-07");
    expect(s.porTipo.llamar).toEqual({ programados: 4, hechos: 3 });
    expect(s.porTipo.whatsapp).toEqual({ programados: 1, hechos: 1 });
    expect(s.porTipo.correo).toEqual({ programados: 0, hechos: 0 });
    // 3 llamadas con resultado (no contestó, contestó, contestó) + 1 WhatsApp enviado: 2 de 4
    expect(s.tasa).toEqual({ efectivos: 2, intentos: 4, pct: 50, muestraPequena: true });
    expect(s.visitas).toEqual({
      programadas: 6,
      realizadas: 2,
      noRealizadas: 1,
      porMotivo: [{ motivo: "cliente_cancelo", etiqueta: "El cliente canceló", n: 1 }],
      reprogramadas: 1,
      sinRegistrar: 1,
      porVenir: 1,
    });
    expect(s.porTipo.visita).toEqual({ programados: 6, hechos: 2 });
    expect(d.semanas[6].porTipo.llamar).toEqual({ programados: 1, hechos: 1 });
    expect(d.elegida).toBe(7);

    expect(d.vendedores.map((v) => v.user.nombre)).toEqual(["Frank Prueba", "Ana Prueba"]);
    const [f, a] = d.vendedores;
    expect(f.semana.porTipo.llamar).toEqual({ programados: 2, hechos: 2 });
    expect(f.semana.tasa).toMatchObject({ efectivos: 1, intentos: 3 });
    expect(a.semana.porTipo.llamar).toEqual({ programados: 2, hechos: 1 });
    expect(a.semana.tasa).toMatchObject({ efectivos: 1, intentos: 1 });
    // Ana: la llamada de ayer está atrasada; Delta no tiene próximo paso
    expect(a.atrasadas).toBe(1);
    expect(a.sinProximoPaso).toBe(1);
    expect(d.sinProximoPaso).toEqual([{ companyId: w.D, razonSocial: "DELTA CARGO SAC", userId: w.ana.id }]);
    // Frank: las dos citas de antes sin fila quedan en Atrasadas de su Agenda ("¿Fuiste?")
    expect(f.atrasadas).toBe(2);
    expect(f.sinProximoPaso).toBe(0);
    expect(d.atrasadas).toBe(3);
  });

  it("semana elegida: las filas por vendedor son de esa semana", async () => {
    const w = await world();
    const d = await loadContactosDashboard(w.store, { scope: { kind: "equipo" }, users: w.store.listUsers(), now: NOW, cfg, semana: "2026-11-30" });
    expect(d.elegida).toBe(6);
    expect(d.vendedores[0].semana.porTipo.llamar).toEqual({ programados: 1, hechos: 1 });
    expect(d.vendedores[1].semana.hechos).toBe(0);
    // una semana que no está en la ventana: la actual
    expect((await loadContactosDashboard(w.store, { scope: { kind: "equipo" }, users: [], now: NOW, cfg, semana: "1999-01-04" })).elegida).toBe(7);
  });

  it("embudo: contactadas → efectivo → visita → cotización → pedido (una empresa que llegó a un paso cuenta en los anteriores)", async () => {
    const w = await world();
    const d = await loadContactosDashboard(w.store, { scope: { kind: "equipo" }, users: w.store.listUsers(), now: NOW, cfg });
    // Prisma llega al pedido; Ancro a la visita (reporte de antes); Civa al contacto efectivo
    expect(d.embudo.map((e) => [e.id, e.empresas, e.pctAnterior])).toEqual([
      ["contactada", 3, null],
      ["efectiva", 3, 100],
      ["visita", 2, 67],
      ["cotizacion", 1, 50],
      ["pedido", 1, 100],
    ]);
    expect(d.embudoMuestraPequena).toBe(true);
  });

  it("embudo: 'No fui' no cuenta como contacto y un WhatsApp sin respuesta no es efectivo", () => {
    const mk = (companyId: number, tipo: string, data: Record<string, unknown> | null) => ({ id: companyId, companyId, opportunityId: null, userId: 1, tipo, texto: "", canal: null, data, occurredAt: NOW, createdAt: NOW });
    const e = embudo(
      { cfg, activities: [mk(1, "visita", { resultado: "no_fui" }), mk(2, "whatsapp", { resultado: "sin_respuesta" }), mk(3, "llamada", null)], opportunities: [], orders: [], appointments: [] },
      new Date(NOW.getTime() - 1000),
      new Date(NOW.getTime() + 1000),
    );
    expect(e.map((x) => x.empresas)).toEqual([2, 0, 0, 0, 0]);
    expect(e[1].pctAnterior).toBe(0);
  });

  it("tasa: sin intentos no hay porcentaje; con 5 o más ya no es muestra pequeña", () => {
    expect(tasa(0, 0)).toEqual({ efectivos: 0, intentos: 0, pct: null, muestraPequena: true });
    expect(tasa(2, 5)).toEqual({ efectivos: 2, intentos: 5, pct: 40, muestraPequena: false });
  });

  it("permisos: el alcance de un vendedor solo trae lo suyo (sin filas de otros ni sus empresas sin paso)", async () => {
    const w = await world();
    const d = await loadContactosDashboard(w.store, { scope: { kind: "usuario", userId: w.frank.id }, users: [], now: NOW, cfg });
    expect(d.vendedores).toEqual([]);
    expect(d.semanas[7].porTipo.llamar).toEqual({ programados: 2, hechos: 2 });
    expect(d.semanas[7].visitas.programadas).toBe(6);
    expect(d.sinProximoPaso).toEqual([]);
    expect(d.atrasadas).toBe(2);
    // el embudo de Frank no incluye a Civa (de Ana)
    expect(d.embudo[0].empresas).toBe(2);
    const ana = await loadContactosDashboard(w.store, { scope: { kind: "usuario", userId: w.ana.id }, users: [], now: NOW, cfg });
    expect(ana.semanas[7].visitas.programadas).toBe(0);
    expect(ana.sinProximoPaso.map((s) => s.razonSocial)).toEqual(["DELTA CARGO SAC"]);
  });
});
