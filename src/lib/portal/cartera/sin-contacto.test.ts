/**
 * Corrida U, sección 6 — "Sin contacto" (puro y con el store JSON): empresa con dueño sin ninguna acción registrada ni
 * agendada en los últimos N días (7 desde la asignación; 30 para las ya contactadas) y la sugerencia de liberar a los 60.
 * Reloj inyectado.
 */
import { describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store/json-portal-store";
import { scheduleNextAction } from "../agenda/schedule";
import { addDays } from "../ui/time";
import { defaultCarteraConfig } from "./config";
import { cargarSinContacto, sinContacto, sinContactoTexto, type SinContactoEmpresa } from "./sin-contacto";

const NOW = new Date("2026-12-17T15:00:00Z");
const cfg = defaultCarteraConfig().sinContacto;
const dias = (n: number) => addDays(NOW, -n);
const co = (id: number, createdAt = dias(400)) => ({ id, razonSocial: `EMPRESA ${id}`, ownerUserId: 7, createdAt });
const asig = (companyId: number, at: Date) => ({ companyId, tipo: "nota", texto: "Supervisor asignó la empresa a Frank.", data: { evento: "asignacion" }, occurredAt: at });
const llamada = (companyId: number, at: Date) => ({ companyId, tipo: "llamada", texto: "Llamé", data: null, occurredAt: at });
const ids = (r: SinContactoEmpresa[]) => r.map((x) => x.companyId);

describe("sinContacto (puro)", () => {
  it("asignada hace 7 días o más sin ningún contacto: sí; hace 6: todavía no", () => {
    const r = sinContacto({ now: NOW, cfg, companies: [co(1), co(2)], activities: [asig(1, dias(7)), asig(2, dias(6))], pendientes: new Set() });
    expect(ids(r)).toEqual([1]);
    expect(r[0]).toMatchObject({ motivo: "nueva", dias: 7, sugerirLiberar: false });
    expect(sinContactoTexto(r[0])).toBe("Asignada hace 7 días, sin ningún contacto");
  });

  it("la asignación y la liberación no cuentan como contacto; una nota del vendedor sí", () => {
    const lib = { companyId: 1, tipo: "nota", texto: "Supervisor liberó la empresa (sin dueño).", data: null, occurredAt: dias(2) };
    const nota = { companyId: 2, tipo: "nota", texto: "Pidió catálogo", data: null, occurredAt: dias(2) };
    const r = sinContacto({ now: NOW, cfg, companies: [co(1), co(2)], activities: [asig(1, dias(10)), lib, asig(2, dias(10)), nota], pendientes: new Set() });
    expect(ids(r)).toEqual([1]);
  });

  it("confirmar el sector o el tipo de cliente (notas administrativas) no cuenta como contacto", () => {
    const sec = { companyId: 1, tipo: "nota", texto: "Sector: Minería.", data: { evento: "sector" }, occurredAt: dias(1) };
    const tc = { companyId: 1, tipo: "nota", texto: "Tipo de cliente: Flota.", data: { evento: "tipo_cliente" }, occurredAt: dias(1) };
    expect(ids(sinContacto({ now: NOW, cfg, companies: [co(1)], activities: [asig(1, dias(10)), sec, tc], pendientes: new Set() }))).toEqual([1]);
  });

  it("con algo agendado (tarea o cita pendiente) no está sin contacto aunque nunca la hayan contactado", () => {
    const r = sinContacto({ now: NOW, cfg, companies: [co(1)], activities: [asig(1, dias(20))], pendientes: new Set([1]) });
    expect(r).toEqual([]);
  });

  it("ya contactada: sin contacto recién a los 30 días sin actividad", () => {
    const r = sinContacto({ now: NOW, cfg, companies: [co(1), co(2)], activities: [asig(1, dias(50)), llamada(1, dias(30)), asig(2, dias(50)), llamada(2, dias(29))], pendientes: new Set() });
    expect(ids(r)).toEqual([1]);
    expect(r[0]).toMatchObject({ motivo: "inactiva", dias: 30, sugerirLiberar: false });
    expect(sinContactoTexto(r[0])).toBe("Sin actividad hace 30 días");
  });

  it("a los 60 días sin actividad se sugiere liberar (nunca se libera sola)", () => {
    const r = sinContacto({ now: NOW, cfg, companies: [co(1), co(2)], activities: [asig(1, dias(90)), llamada(1, dias(60)), asig(2, dias(61))], pendientes: new Set() });
    expect(r.map((x) => [x.companyId, x.sugerirLiberar])).toEqual([
      [2, true],
      [1, true],
    ]);
  });

  it("sin registro de la asignación cuenta desde que se creó la empresa (las recién creadas esperan sus 7 días)", () => {
    const r = sinContacto({ now: NOW, cfg, companies: [co(1, dias(3)), co(2, dias(400))], activities: [], pendientes: new Set() });
    expect(ids(r)).toEqual([2]);
    expect(r[0].sugerirLiberar).toBe(true);
  });

  it("una reasignación reinicia la cuenta (vale la última asignación)", () => {
    const r = sinContacto({ now: NOW, cfg, companies: [co(1)], activities: [asig(1, dias(40)), llamada(1, dias(35)), asig(1, dias(2))], pendientes: new Set() });
    expect(r).toEqual([]);
  });

  it("las perdidas (última oportunidad en cerrado perdido) y las sin dueño no entran; la más antigua primero", () => {
    const r = sinContacto({
      now: NOW,
      cfg,
      companies: [co(1), co(2), co(3), { ...co(4), ownerUserId: null }],
      activities: [asig(1, dias(9)), asig(2, dias(20)), asig(3, dias(20))],
      pendientes: new Set(),
      perdidas: new Set([3]),
    });
    expect(ids(r)).toEqual([2, 1]);
  });
});

describe("cargarSinContacto (store JSON)", () => {
  it("lee empresas, actividades, tareas y citas del dueño", async () => {
    const store = JsonPortalStore.memory();
    const frank = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
    const ana = await store.upsertUser({ nombre: "Ana Prueba", whatsapp: "51900000002", rol: "vendedor" });
    const { ids: r } = await store.upsertCompanies([
      { ruc: "20100000001", razonSocial: "QUIETA SAC" },
      { ruc: "20100000002", razonSocial: "AGENDADA SAC" },
      { ruc: "20100000003", razonSocial: "DE ANA SAC" },
    ]);
    for (const [ruc, u] of [["20100000001", frank], ["20100000002", frank], ["20100000003", ana]] as const) {
      await store.setOwner(r[ruc], u.id);
      await store.addActivity({ companyId: r[ruc], tipo: "nota", texto: `Juan asignó la empresa a ${u.nombre}.`, data: { evento: "asignacion" }, occurredAt: dias(10) });
    }
    await scheduleNextAction(store, { companyId: r["20100000002"], tipo: "llamar", user: frank, dueAt: addDays(NOW, 1), origen: "agenda", now: NOW });
    const mias = await cargarSinContacto(store, { now: NOW, ownerUserId: frank.id, cfg });
    expect(mias.map((x) => x.razonSocial)).toEqual(["QUIETA SAC"]);
    const todas = await cargarSinContacto(store, { now: NOW, cfg });
    expect(todas.map((x) => [x.razonSocial, x.ownerUserId])).toEqual([
      ["DE ANA SAC", ana.id],
      ["QUIETA SAC", frank.id],
    ]);
  });
});
