/**
 * Corrida U, secciones 5.3 a 5.5 — aprobar (asignar en bloque con historial y aviso al vendedor), selección múltiple
 * ("Asignar a…" / "Liberar") y deshacer un reparto dentro de 24 horas si sus empresas no tuvieron actividad. Store JSON
 * en memoria, reloj inyectado y correo falso (nunca se envía nada de verdad).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store/json-portal-store";
import type { PortalUser } from "../store/types";
import { configureAvisosMailer, type AvisoEmail } from "../avisos/email";
import { scheduleNextAction } from "../agenda/schedule";
import { addDays } from "../ui/time";
import { defaultCarteraConfig } from "./config";
import { setCapacidad } from "./capacidad";
import { aplicarReparto, deshacerReparto, liberarEmpresas, resumenVendedores, revisarDeshacer } from "./servicio";

// jueves 17/12/2026, 10:00 de Lima (dentro del horario de avisos)
const NOW = new Date("2026-12-17T15:00:00Z");
const cfg = defaultCarteraConfig();
let store: JsonPortalStore;
let juan: PortalUser;
let frank: PortalUser;
let ana: PortalUser;
let ids: Record<string, number>;
let mails: AvisoEmail[];

beforeEach(async () => {
  store = JsonPortalStore.memory();
  mails = [];
  configureAvisosMailer(async (m) => {
    mails.push(m);
    return { sent: true, id: `re_${mails.length}` };
  });
  juan = await store.upsertUser({ nombre: "Juan Supervisor", whatsapp: "51900000009", rol: "supervisor" });
  frank = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor", email: "frank@ejemplo.pe" });
  ana = await store.upsertUser({ nombre: "Ana Prueba", whatsapp: "51900000002", rol: "vendedor" });
  ids = (
    await store.upsertCompanies([
      { ruc: "20100000001", razonSocial: "UNO SAC" },
      { ruc: "20100000002", razonSocial: "DOS SAC" },
      { ruc: "20100000003", razonSocial: "TRES SAC" },
      { ruc: "20100000004", razonSocial: "DE ANA SAC" },
    ])
  ).ids;
  await store.setOwner(ids["20100000004"], ana.id);
});

afterEach(() => configureAvisosMailer(null));

const deps = (now = NOW) => ({ now, cfg, env: {} });
const three = () => [ids["20100000001"], ids["20100000002"], ids["20100000003"]];

describe("aplicarReparto (aprobar)", () => {
  it("asigna en bloque solo las sin dueño, con su oportunidad y su historial; nunca le quita una a otro vendedor", async () => {
    const r = await aplicarReparto(store, { by: juan, vendedorId: frank.id, companyIds: [...three(), ids["20100000004"]], origen: "propuesta", criterios: { cantidad: 4 } }, deps());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.asignadas.map((c) => c.razonSocial)).toEqual(["UNO SAC", "DOS SAC", "TRES SAC"]);
    expect(r.conDueno.map((c) => c.razonSocial)).toEqual(["DE ANA SAC"]);
    expect((await store.getCompany(ids["20100000004"]))!.ownerUserId).toBe(ana.id);
    for (const id of three()) {
      expect((await store.getCompany(id))!.ownerUserId).toBe(frank.id);
      const opp = await store.getOpenOpportunity(id);
      expect(opp).toMatchObject({ ownerUserId: frank.id, etapa: "prospecto" });
      const [act] = await store.listActivities({ companyId: id });
      expect(act).toMatchObject({ userId: juan.id, tipo: "nota", texto: "Juan Supervisor asignó la empresa a Frank Prueba (reparto de cartera).", data: { evento: "asignacion", ownerUserId: frank.id, previousOwnerUserId: null } });
      // asignada y sin agendar: nada pendiente
      expect(await store.listNextActions({ companyId: id, estado: "pendiente" })).toEqual([]);
    }
    expect(r.reparto).toMatchObject({ vendedorUserId: frank.id, createdBy: juan.id, companyIds: three(), origen: "propuesta", criterios: { cantidad: 4 } });
    // aviso al vendedor: "Juan te asignó 3 empresas"
    expect(r.aviso).toMatchObject({ ok: true, canales: ["correo"] });
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "frank@ejemplo.pe", subject: "Juan te asignó 3 empresas" });
    expect(mails[0].text).toContain("UNO SAC");
  });

  it("nada se asigna si supera la capacidad que le queda (propuesta) o el límite por operación (bloque)", async () => {
    await setCapacidad(store, frank.id, 2, juan.id, NOW);
    const r = await aplicarReparto(store, { by: juan, vendedorId: frank.id, companyIds: three(), origen: "propuesta" }, deps());
    expect(r).toEqual({ ok: false, error: "Frank Prueba tiene capacidad para 2 empresas más y marcaste 3. Quita 1 o sube su capacidad." });
    for (const id of three()) expect((await store.getCompany(id))!.ownerUserId).toBeNull();
    const big = await aplicarReparto(store, { by: juan, vendedorId: frank.id, companyIds: three(), origen: "bloque" }, { ...deps(), cfg: defaultCarteraConfig({ maxPorOperacion: 2 }) });
    expect(big).toEqual({ ok: false, error: "Se asignan hasta 2 empresas por operación." });
  });

  it("solo supervisor o administrador; a un vendedor activo", async () => {
    expect(await aplicarReparto(store, { by: frank, vendedorId: frank.id, companyIds: three(), origen: "bloque" }, deps())).toEqual({ ok: false, error: "Solo supervisor o administrador reparten cartera." });
    const tec = await store.upsertUser({ nombre: "Tito Técnico", whatsapp: "51900000003", rol: "tecnico" });
    expect(await aplicarReparto(store, { by: juan, vendedorId: tec.id, companyIds: three(), origen: "bloque" }, deps())).toEqual({ ok: false, error: "Elige un vendedor activo." });
  });
});

describe("deshacer un reparto", () => {
  it("dentro de 24 horas y sin actividad: las empresas vuelven a quedar sin dueño (una sola vez)", async () => {
    const r = await aplicarReparto(store, { by: juan, vendedorId: frank.id, companyIds: three(), origen: "propuesta" }, deps());
    if (!r.ok || !r.reparto) throw new Error("no se asignó");
    const later = new Date(NOW.getTime() + 23 * 3600_000);
    expect(await revisarDeshacer(store, r.reparto, later, cfg)).toEqual({ puede: true });
    const d = await deshacerReparto(store, { repartoId: r.reparto.id, by: juan }, deps(later));
    expect(d).toMatchObject({ ok: true, liberadas: 3 });
    for (const id of three()) {
      expect((await store.getCompany(id))!.ownerUserId).toBeNull();
      expect((await store.getOpenOpportunity(id))?.ownerUserId ?? null).toBeNull();
      expect((await store.listActivities({ companyId: id }))[0]).toMatchObject({ texto: "Juan Supervisor deshizo el reparto: la empresa queda sin dueño.", data: { evento: "reparto_deshecho", repartoId: r.reparto.id } });
    }
    expect((await store.getReparto(r.reparto.id))!.deshechoAt).toEqual(later);
    expect(await deshacerReparto(store, { repartoId: r.reparto.id, by: juan }, deps(later))).toEqual({ ok: false, error: "Ese reparto ya se deshizo." });
  });

  it("pasadas las 24 horas, no", async () => {
    const r = await aplicarReparto(store, { by: juan, vendedorId: frank.id, companyIds: three(), origen: "propuesta" }, deps());
    if (!r.ok || !r.reparto) throw new Error("no se asignó");
    const d = await deshacerReparto(store, { repartoId: r.reparto.id, by: juan }, deps(new Date(NOW.getTime() + 25 * 3600_000)));
    expect(d).toEqual({ ok: false, error: "Pasaron más de 24 horas desde el reparto: ya no se puede deshacer entero. Libera una por una desde su ficha." });
    expect((await store.getCompany(three()[0]))!.ownerUserId).toBe(frank.id);
  });

  it("si una empresa ya tuvo actividad, cambió de dueño o tiene algo agendado, no se deshace nada", async () => {
    const r = await aplicarReparto(store, { by: juan, vendedorId: frank.id, companyIds: three(), origen: "propuesta" }, deps());
    if (!r.ok || !r.reparto) throw new Error("no se asignó");
    const later = addDays(NOW, 0.5);
    await store.addActivity({ companyId: ids["20100000001"], userId: frank.id, tipo: "llamada", texto: "Llamé", occurredAt: later });
    expect(await revisarDeshacer(store, r.reparto, later, cfg)).toEqual({ puede: false, motivo: "UNO SAC ya tuvo actividad." });
    const d = await deshacerReparto(store, { repartoId: r.reparto.id, by: juan }, deps(later));
    expect(d).toEqual({ ok: false, error: "No se puede deshacer: UNO SAC ya tuvo actividad." });
    for (const id of three()) expect((await store.getCompany(id))!.ownerUserId).toBe(frank.id);

    const r2 = await aplicarReparto(store, { by: juan, vendedorId: ana.id, companyIds: [], origen: "propuesta" }, deps());
    expect(r2).toEqual({ ok: false, error: "No marcaste ninguna empresa." });
  });

  it("una tarea agendada después del reparto también cuenta como actividad", async () => {
    const r = await aplicarReparto(store, { by: juan, vendedorId: frank.id, companyIds: three(), origen: "propuesta" }, deps());
    if (!r.ok || !r.reparto) throw new Error("no se asignó");
    const later = new Date(NOW.getTime() + 3600_000);
    await scheduleNextAction(store, { companyId: ids["20100000002"], tipo: "llamar", user: frank, dueAt: addDays(later, 1), origen: "agenda", now: later });
    expect(await revisarDeshacer(store, r.reparto, later, cfg)).toEqual({ puede: false, motivo: "DOS SAC ya tiene algo agendado." });
  });
});

describe("liberar en bloque y resumen por vendedor", () => {
  it("liberar deja sin dueño las que tenían y no toca las demás", async () => {
    const l = await liberarEmpresas(store, { by: juan, companyIds: [ids["20100000004"], ids["20100000001"]] }, deps());
    expect(l).toMatchObject({ ok: true, liberadas: [{ razonSocial: "DE ANA SAC" }], sinDueno: 1 });
    expect((await store.getCompany(ids["20100000004"]))!.ownerUserId).toBeNull();
    expect((await store.listActivities({ companyId: ids["20100000004"] }))[0]).toMatchObject({ texto: "Juan Supervisor liberó la empresa (sin dueño).", data: { evento: "liberar", previousOwnerUserId: ana.id } });
    expect(await liberarEmpresas(store, { by: frank, companyIds: [ids["20100000001"]] }, deps())).toEqual({ ok: false, error: "Solo supervisor o administrador reparten cartera." });
  });

  it("capacidad, asignadas, sin contactar y lo que le queda a cada vendedor", async () => {
    await aplicarReparto(store, { by: juan, vendedorId: frank.id, companyIds: three(), origen: "propuesta" }, deps(addDays(NOW, -10)));
    await setCapacidad(store, frank.id, 5, juan.id, NOW);
    await store.addActivity({ companyId: ids["20100000004"], tipo: "nota", texto: "Juan asignó la empresa a Ana Prueba.", data: { evento: "asignacion" }, occurredAt: addDays(NOW, -8) });
    const filas = await resumenVendedores(store, { now: NOW, cfg });
    expect(filas.map((f) => [f.user.nombre, f.asignadas, f.sinContactar.length, f.capacidad, f.restante])).toEqual([
      ["Ana Prueba", 1, 1, 20, 19],
      ["Frank Prueba", 3, 3, 5, 2],
    ]);
  });
});
