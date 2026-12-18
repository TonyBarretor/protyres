/**
 * Corrida U, sección 6 — "Agendar varias" de "Sin contactar": una llamada por empresa desde mañana, lunes a sábado sin
 * feriados, sin pasar el tope diario (contando lo que ya tiene pendiente ese día). Reloj inyectado.
 */
import { describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store/json-portal-store";
import { scheduleNextAction } from "../agenda/schedule";
import { atLimaHour } from "../agenda/fechas";
import { addDays } from "../ui/time";
import { agendarVarias, planAgendarVarias } from "./agendar-varias";

// jueves 17/12/2026, 10:00 de Lima
const NOW = new Date("2026-12-17T15:00:00Z");

describe("planAgendarVarias (puro)", () => {
  it("tope por día contando lo ocupado; salta el domingo y los feriados", () => {
    const plan = planAgendarVarias([1, 2, 3, 4, 5], { start: addDays(NOW, 1), topeDiario: 2, holidays: ["2026-12-21"], ocupados: new Map([["2026-12-18", 1]]) });
    expect(plan.map((p) => `${p.companyId}:${p.fecha}`)).toEqual(["1:2026-12-18", "2:2026-12-19", "3:2026-12-19", "4:2026-12-22", "5:2026-12-22"]);
  });
});

describe("agendarVarias (store JSON)", () => {
  it("agenda una llamada sin hora a cada empresa sin contactar y deja de estar sin contactar", async () => {
    const store = JsonPortalStore.memory();
    const frank = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
    const { ids } = await store.upsertCompanies([
      { ruc: "20100000001", razonSocial: "QUIETA UNO SAC" },
      { ruc: "20100000002", razonSocial: "QUIETA DOS SAC" },
      { ruc: "20100000003", razonSocial: "CON TAREA SAC" },
    ]);
    for (const id of Object.values(ids)) {
      await store.setOwner(id, frank.id);
      await store.addActivity({ companyId: id, tipo: "nota", texto: "Juan asignó la empresa a Frank Prueba.", data: { evento: "asignacion" }, occurredAt: addDays(NOW, -9) });
    }
    await scheduleNextAction(store, { companyId: ids["20100000003"], tipo: "llamar", user: frank, dueAt: atLimaHour("2026-12-18", "09:00")!, origen: "agenda", now: NOW });
    const r = await agendarVarias(store, { user: frank, now: NOW });
    expect(r).toMatchObject({ creadas: 2, fallas: [] });
    const pend = (await store.listNextActions({ userId: frank.id, estado: "pendiente" })).filter((a) => a.origenRef === "sin_contactar");
    expect(pend.map((a) => [a.tipo, a.conHora])).toEqual([
      ["llamar", false],
      ["llamar", false],
    ]);
    // de nuevo: ya no hay nada sin contactar
    expect((await agendarVarias(store, { user: frank, now: NOW })).creadas).toBe(0);
  });
});
