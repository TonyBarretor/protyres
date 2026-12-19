/**
 * Corrida U (rendimiento) — señales de la etapa y de "Sin contactar" contra Postgres real (JSON = Postgres): la consulta
 * única de listEtapaSenales / listSinContactoDatos da lo mismo que las lecturas de siempre (store/senales.ts), y la
 * etapa y la lista "Sin contactar" que salen de ahí también. Tareas pendientes, pasos hechos y tareas que no son paso;
 * llamadas, visitas viejas (fuera de la ventana), cotizaciones y eventos del sistema (asignación, sector, liberar); citas
 * realizadas, programadas, canceladas y reprogramadas; OC canceladas y vigentes; la última oportunidad por id (etapa) y por
 * updated_at con empate (sin contacto), con el filtro del dueño de la oportunidad.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultCarteraConfig } from "../lib/portal/cartera/config";
import { cargarSinContacto } from "../lib/portal/cartera/sin-contacto";
import { etapasPorEmpresa } from "../lib/portal/companies/etapa";
import { JsonPortalStore } from "../lib/portal/store/json-portal-store";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { PortalStore } from "../lib/portal/store/types";
import { addDays } from "../lib/portal/ui/time";
import { testDbUrl, truncateAll } from "./harness";
import { bothTraces, diffTraces } from "./parity";

let pg: PgPortalStore;

beforeAll(async () => {
  await truncateAll(testDbUrl());
  pg = PgPortalStore.connect(testDbUrl());
});
afterAll(async () => {
  await pg?.close();
});

const cfg = defaultCarteraConfig().sinContacto;
// fijas para los dos stores (las tareas se cierran "ahora": updated_at es del reloj de cada store)
const NOW = new Date(Math.floor(Date.now() / 1000) * 1000);
const SINCE = addDays(NOW, -61);
const T = (dias: number) => addDays(NOW, dias);

async function scenario(s: PortalStore, trace: (label: string, v: unknown) => void): Promise<void> {
  const frank = await s.upsertUser({ nombre: "Frank Señales", whatsapp: "51900000911", rol: "vendedor" });
  const juan = await s.upsertUser({ nombre: "Juan Señales", whatsapp: "51900000912", rol: "supervisor" });
  const nombres = ["NADA", "PENDIENTE", "PASO HECHO", "ACTIVIDADES", "CITAS", "CITA CANCELADA", "OC CANCELADA", "OC", "PERDIDA", "COTIZACION", "SIN DUENO", "DE JUAN", "EMPATE"];
  const r = await s.upsertCompanies(nombres.map((n, i) => ({ ruc: `2099950${String(i).padStart(4, "0")}`, razonSocial: `${n} SEÑALES SAC` })));
  const id: Record<string, number> = Object.fromEntries(nombres.map((n, i) => [n, r.ids[`2099950${String(i).padStart(4, "0")}`]]));
  for (const n of nombres) if (n !== "SIN DUENO") await s.setOwner(id[n], n === "DE JUAN" ? juan.id : frank.id);

  // tareas
  await s.createNextAction({ companyId: id.PENDIENTE, userId: frank.id, tipo: "llamar", dueAt: T(2), origen: "agenda" });
  const paso = (await s.createNextAction({ companyId: id["PASO HECHO"], userId: frank.id, tipo: "llamar", dueAt: T(-3), origen: "agenda" })).action!;
  await s.updateNextAction(paso.id, { estado: "hecha", doneAt: T(-3) });
  const tarea = (await s.createNextAction({ companyId: id["PASO HECHO"], userId: frank.id, tipo: "cotizacion", esPaso: false, dueAt: T(-5), origen: "agenda" })).action!;
  await s.updateNextAction(tarea.id, { estado: "no_realizada", doneAt: T(-5) });
  // una tarea que no es paso, hecha: no deja la empresa contactada
  const noPaso = (await s.createNextAction({ companyId: id["OC CANCELADA"], userId: frank.id, tipo: "cotizacion", esPaso: false, dueAt: T(-5), origen: "agenda" })).action!;
  await s.updateNextAction(noPaso.id, { estado: "hecha", doneAt: T(-5) });
  const cancelada = (await s.createNextAction({ companyId: id.NADA, userId: frank.id, tipo: "whatsapp", dueAt: T(-1), origen: "agenda" })).action!;
  await s.updateNextAction(cancelada.id, { estado: "cancelada" });

  // actividades (con eventos del sistema que no son contacto, y una visita fuera de la ventana)
  await s.addActivity({ companyId: id.ACTIVIDADES, userId: frank.id, tipo: "nota", texto: "Juan asignó la empresa a Frank", data: { evento: "asignacion" }, occurredAt: T(-40) });
  await s.addActivity({ companyId: id.ACTIVIDADES, userId: frank.id, tipo: "llamada", texto: "Llamé al jefe de flota", occurredAt: T(-35) });
  await s.addActivity({ companyId: id.ACTIVIDADES, userId: frank.id, tipo: "nota", texto: "Sector: minería", data: { evento: "sector", sector: "mineria" }, occurredAt: T(-2) });
  await s.addActivity({ companyId: id.ACTIVIDADES, userId: frank.id, tipo: "visita", texto: "Visita vieja", occurredAt: T(-200) });
  await s.addActivity({ companyId: id.NADA, userId: juan.id, tipo: "nota", texto: "Juan liberó la empresa", occurredAt: T(-20) });
  await s.addActivity({ companyId: id.COTIZACION, userId: frank.id, tipo: "cotizacion_enviada", texto: "COT-1", data: { quoteNumber: "COT-1" }, occurredAt: T(-10) });
  await s.addActivity({ companyId: id["SIN DUENO"], userId: frank.id, tipo: "whatsapp", texto: "Hola", occurredAt: T(-1) });

  // citas
  await s.addAppointment({ companyId: id.CITAS, userId: frank.id, startsAt: T(-4), estado: "realizada" });
  await s.addAppointment({ companyId: id.CITAS, userId: frank.id, startsAt: T(3), estado: "programada" });
  // una cita realizada no la deja agendada (OC sigue en "Sin contactar")
  await s.addAppointment({ companyId: id.OC, userId: frank.id, startsAt: T(-7), estado: "realizada" });
  await s.addAppointment({ companyId: id["CITA CANCELADA"], userId: frank.id, startsAt: T(1), estado: "cancelada" });
  await s.addAppointment({ companyId: id["CITA CANCELADA"], userId: frank.id, startsAt: T(2), estado: "reprogramada" });

  // órdenes de compra
  await s.addPurchaseOrder({ companyId: id["OC CANCELADA"], userId: frank.id, numero: "OC-1", status: "cancelada", createdAt: T(-6) });
  await s.addPurchaseOrder({ companyId: id.OC, userId: frank.id, numero: "OC-2", createdAt: T(-6) });

  // oportunidades: en PERDIDA la más reciente por id está perdida; la de Juan, abierta, es la de updated_at más reciente
  const o1 = await s.createOpportunity({ companyId: id.PERDIDA, ownerUserId: frank.id, etapa: "cotizacion_enviada", at: T(-30) });
  await s.moveStage(o1.id, "cerrado_perdido", frank.id, T(-9));
  await s.createOpportunity({ companyId: id.PERDIDA, ownerUserId: juan.id, etapa: "cita_agendada", at: T(-50) }).then((o) => s.moveStage(o.id, "negociacion", juan.id, T(-1)));
  await s.createOpportunity({ companyId: id.COTIZACION, ownerUserId: frank.id, etapa: "visita_realizada", quoteNumber: "COT-1", at: T(-10) });
  // empate de updated_at: gana el id mayor (perdida)
  await s.createOpportunity({ companyId: id.EMPATE, ownerUserId: frank.id, etapa: "prospecto", at: T(-15) });
  const e2 = await s.createOpportunity({ companyId: id.EMPATE, ownerUserId: frank.id, etapa: "cerrado_perdido", at: T(-15) });
  trace("empate cerrada", e2.closedAt?.toISOString());

  const nombre = new Map(nombres.map((n) => [id[n], n]));
  const ids = [...nombres.map((n) => id[n]), id.NADA, 99_999_999];
  trace(
    "listEtapaSenales",
    (await s.listEtapaSenales(ids)).map((x) => ({ ...x, companyId: nombre.get(x.companyId) ?? x.companyId })),
  );
  trace("listEtapaSenales vacío", await s.listEtapaSenales([]));
  const etapas = await etapasPorEmpresa(s, await Promise.all(nombres.map(async (n) => (await s.getCompany(id[n]))!)));
  trace("etapas", Object.fromEntries([...etapas].map(([k, v]) => [nombre.get(k), v.id])));

  const datos = async (o: { ownerUserId?: number; companyIds?: number[] }) => {
    const d = await s.listSinContactoDatos({ since: SINCE, ...o });
    return {
      companies: d.companies.map((c) => nombre.get(c.id)),
      senales: d.senales.map((x) => ({ ...x, companyId: nombre.get(x.companyId), activities: x.activities.map((a) => ({ ...a, companyId: nombre.get(a.companyId) })) })),
    };
  };
  trace("sinContacto todos", await datos({}));
  trace("sinContacto frank", await datos({ ownerUserId: frank.id }));
  trace("sinContacto ids", await datos({ companyIds: [id.ACTIVIDADES, id["SIN DUENO"], id.EMPATE, id.ACTIVIDADES] }));
  trace("sinContacto ids vacío", await s.listSinContactoDatos({ since: SINCE, companyIds: [] }));

  const lista = async (o: { ownerUserId?: number; companies?: boolean }) =>
    (await cargarSinContacto(s, { now: T(8), cfg, ownerUserId: o.ownerUserId, companies: o.companies ? await s.listOwnedCompanies() : undefined })).map((e) => ({
      ...e,
      companyId: nombre.get(e.companyId),
      ownerUserId: e.ownerUserId === frank.id ? "frank" : "juan",
    }));
  trace("cargarSinContacto todos", await lista({}));
  trace("cargarSinContacto frank", await lista({ ownerUserId: frank.id }));
  trace("cargarSinContacto con empresas", await lista({ companies: true }));
}

describe("señales de etapa y de sin contacto (Postgres = JSON)", () => {
  it("mismas salidas observables", async () => {
    const { json, pg: p } = await bothTraces<PortalStore>(JsonPortalStore.memory(), pg, scenario);
    expect(diffTraces(json, p)).toEqual([]);
    const etapas = json["etapas"] as Record<string, string>;
    expect(etapas).toEqual({
      NADA: "asignada_sin_agendar",
      PENDIENTE: "agendada",
      "PASO HECHO": "contactada",
      ACTIVIDADES: "visita_realizada",
      CITAS: "visita_realizada",
      "CITA CANCELADA": "asignada_sin_agendar",
      "OC CANCELADA": "asignada_sin_agendar",
      OC: "cerrado_ganado",
      PERDIDA: "negociacion",
      COTIZACION: "cotizacion_enviada",
      "SIN DUENO": "sin_asignar",
      "DE JUAN": "asignada_sin_agendar",
      EMPATE: "cerrado_perdido",
    });
    const todos = (json["cargarSinContacto todos"] as { companyId: string }[]).map((e) => e.companyId).sort();
    const frank = (json["cargarSinContacto frank"] as { companyId: string }[]).map((e) => e.companyId).sort();
    // CITAS y PENDIENTE tienen algo agendado; EMPATE está perdida y PERDIDA solo entre las oportunidades de Frank (la más
    // reciente de todas es la de Juan, abierta). PASO HECHO y COTIZACION: su contacto es anterior a la asignación (sin
    // registro, cuenta desde que se creó la empresa) y quedan como nuevas; ACTIVIDADES: la llamada de hace 35 días, después
    // de la asignación (la nota de sector de hace 2 días no cuenta)
    expect(todos).toEqual(["ACTIVIDADES", "CITA CANCELADA", "COTIZACION", "DE JUAN", "NADA", "OC", "OC CANCELADA", "PASO HECHO", "PERDIDA"]);
    expect(frank).toEqual(["ACTIVIDADES", "CITA CANCELADA", "COTIZACION", "NADA", "OC", "OC CANCELADA", "PASO HECHO"]);
    expect((json["cargarSinContacto todos"] as { companyId: string; motivo: string; dias: number }[]).find((e) => e.companyId === "ACTIVIDADES")).toMatchObject({ motivo: "inactiva", dias: 43 });
    expect(json["cargarSinContacto con empresas"]).toEqual(json["cargarSinContacto todos"]);
  });
});
