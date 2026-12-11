/**
 * Corrida M — próxima acción con tipo: programar, registrar, reprogramar, enlaces y la selección de la Agenda.
 * Todo contra el store JSON en memoria (la paridad con Postgres está en src/test-pg/portal-store.pg.test.ts y la
 * concurrencia real en src/test-pg/agenda.pg.test.ts).
 */
import { describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store/json-portal-store";
import type { PortalStore, PortalUser } from "../store/types";
import { defaultProximaAccionConfig } from "./config";
import { atLimaHour, atajoDay, dueAtFor, inferTipo } from "./fechas";
import { contactLink, mailtoHref, parsePhonePe, telHref, waHref } from "./links";
import { scheduleFromText, scheduleNextAction } from "./schedule";
import { completeNextAction, perderOportunidad, proponerSiguiente, soltarEmpresa } from "./complete";
import { noFui, posponer, reprogramarVisita } from "./reschedule";
import { selectAgenda } from "./select";
import { loadAgenda } from "./load";
import { proposeContactPlan } from "./plan";
import { markMatchVisitsReported, scheduleMatchVisit } from "../match/schedule";
import { limaDateKey } from "../ui/time";

const cfg = defaultProximaAccionConfig();
// miércoles 11/11/2026, 10:00 de Lima
const NOW = new Date("2026-11-11T15:00:00Z");
const lima = (day: string, hm: string) => atLimaHour(day, hm)!;

async function world() {
  const store = JsonPortalStore.memory();
  const frank = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
  const ana = await store.upsertUser({ nombre: "Ana Prueba", whatsapp: "51900000003", rol: "vendedor" });
  const juan = await store.upsertUser({ nombre: "Juan Prueba", whatsapp: "51900000002", rol: "supervisor" });
  const { ids } = await store.upsertCompanies([
    { ruc: "20100000001", razonSocial: "TRANSPORTES PRISMA SAC" },
    { ruc: "20100000002", razonSocial: "ANCRO SRL" },
    { ruc: "20100000003", razonSocial: "MOVIL BUS SAC" },
    { ruc: "20100000004", razonSocial: "CIVA SAC" },
  ]);
  const P = ids["20100000001"];
  const A = ids["20100000002"];
  const M = ids["20100000003"];
  const C = ids["20100000004"];
  await store.setOwner(P, frank.id);
  await store.setOwner(A, frank.id);
  await store.setOwner(C, ana.id);
  return { store, frank, ana, juan, P, A, M, C };
}

const u = (x: PortalUser) => ({ id: x.id, nombre: x.nombre, rol: x.rol });

async function pending(store: PortalStore, companyId: number) {
  return store.listNextActions({ companyId, estado: "pendiente", esPaso: true });
}

describe("enlaces tel:, wa.me y mailto: con números peruanos", () => {
  it("celular con y sin +51, con espacios y guiones", () => {
    for (const raw of ["987654321", "+51 987 654 321", "51987654321", "987-654-321", "(+51) 987654321", "0051 987 654 321"]) {
      expect(parsePhonePe(raw), raw).toEqual({ e164: "51987654321", tipo: "movil", display: "+51 987 654 321" });
      expect(telHref(raw)).toBe("tel:+51987654321");
      expect(waHref(raw, "Hola, ¿cómo está?")).toBe("https://wa.me/51987654321?text=Hola%2C%20%C2%BFc%C3%B3mo%20est%C3%A1%3F");
    }
  });
  it("fijo de Lima (con 01, con 1, sin código, con +51 1) y de provincia: llamar sí, WhatsApp no", () => {
    for (const raw of ["(01) 234-5678", "01 2345678", "2345678", "+51 1 234 5678", "1 2345678"]) {
      expect(parsePhonePe(raw), raw).toEqual({ e164: "5112345678", tipo: "fijo", display: "+51 1 234 5678" });
      expect(waHref(raw)).toBeNull();
    }
    expect(telHref("054 123456")).toBe("tel:+5154123456");
    expect(telHref("+51 54 123456")).toBe("tel:+5154123456");
  });
  it("varios números en un campo: llamar usa el primero; WhatsApp, el primer celular", () => {
    expect(telHref("01 4567890 / 987 654 321")).toBe("tel:+5114567890");
    expect(waHref("01 4567890 / 987 654 321")).toBe("https://wa.me/51987654321");
  });
  it("basura o vacío: sin enlace", () => {
    for (const raw of ["", null, "123", "no tiene", "98765432"]) {
      expect(telHref(raw)).toBeNull();
      expect(waHref(raw)).toBeNull();
    }
  });
  it("mailto con asunto y cuerpo codificados; correo mal escrito: null", () => {
    expect(mailtoHref("carlos@prisma.pe", { asunto: "Cotización 295/80R22.5", cuerpo: "Buenos días & gracias" })).toBe(
      "mailto:carlos@prisma.pe?subject=Cotizaci%C3%B3n%20295%2F80R22.5&body=Buenos%20d%C3%ADas%20%26%20gracias",
    );
    expect(mailtoHref("no es correo")).toBeNull();
  });
  it("contactLink: el decisor primero; sin el dato, lo que falta (Agregar contacto)", () => {
    const base = { companyId: 1, cargo: null, notas: null, createdBy: null, createdAt: NOW, updatedAt: NOW };
    const contacts = [
      { ...base, id: 1, nombre: "Rosa Fijo", telefono: "01 2345678", email: null },
      { ...base, id: 2, nombre: "Carlos Decisor", telefono: "987654321", email: "carlos@prisma.pe", decisorPrincipal: true },
    ];
    expect(contactLink("llamar", contacts).href).toBe("tel:+51987654321");
    const wa = contactLink("whatsapp", contacts, { vendedor: "Frank Prueba", now: NOW });
    expect(wa.href).toBe(`https://wa.me/51987654321?text=${encodeURIComponent("Buenos días, Carlos. Le escribe Frank, de 360 Tyres.")}`);
    expect(contactLink("correo", contacts).destino).toBe("carlos@prisma.pe");
    expect(contactLink("whatsapp", [contacts[0]])).toMatchObject({ href: null, falta: "celular" });
    expect(contactLink("correo", [])).toMatchObject({ href: null, falta: "correo", contacto: null });
    expect(contactLink("llamar", [])).toMatchObject({ href: null, falta: "telefono" });
    expect(contactLink("visita", contacts)).toMatchObject({ href: null, falta: null });
  });
});

describe("Planificar con tipo", () => {
  const empresas = Array.from({ length: 20 }, (_, i) => ({ companyId: i + 1, razonSocial: `E${i}`, departamento: i % 2 ? "LIMA" : "AREQUIPA", provincia: null, distrito: null }));
  it("llamadas: sin agrupar por zona, tope diario 15, sin domingos ni feriados", () => {
    // sábado 14/11: 15 ese día; domingo saltado; lunes 16 feriado → martes 17
    const plan = proposeContactPlan(empresas, { tipo: "llamar", start: lima("2026-11-14", "09:00"), topeDiario: cfg.topeDiario, holidays: ["2026-11-16"] });
    expect(plan.map((d) => [d.fecha, d.empresas.length])).toEqual([["2026-11-14", 15], ["2026-11-17", 5]]);
    expect(plan[0].empresas.map((e) => e.companyId)).toEqual(empresas.slice(0, 15).map((e) => e.companyId));
  });
  it("visitas: el reparto por zona de siempre (4 por día)", () => {
    const plan = proposeContactPlan(empresas.slice(0, 6), { tipo: "visita", start: lima("2026-11-12", "09:00"), topeDiario: 15, visitasPorDia: 4 });
    expect(plan.every((d) => d.empresas.length <= 4 && new Set(d.empresas.map((e) => e.departamento)).size === 1)).toBe(true);
  });
});

describe("fechas", () => {
  it("sin hora = 09:00 de Lima y conHora false; atajos", () => {
    expect(dueAtFor("2026-11-12", null)).toEqual({ dueAt: new Date("2026-11-12T14:00:00Z"), conHora: false });
    expect(dueAtFor("2026-11-12", "16:30")).toEqual({ dueAt: new Date("2026-11-12T21:30:00Z"), conHora: true });
    expect(limaDateKey(atajoDay("manana", NOW))).toBe("2026-11-12");
    expect(limaDateKey(atajoDay("en3", NOW))).toBe("2026-11-14");
    expect(limaDateKey(atajoDay("proxima_semana", NOW))).toBe("2026-11-16"); // lunes
  });
  it("inferTipo: el canal que se nombra primero", () => {
    expect(inferTipo("Llamar al jefe de flota")).toBe("llamar");
    expect(inferTipo("escribirle por WhatsApp a Carlos")).toBe("whatsapp");
    expect(inferTipo("mandar correo con la cotización")).toBe("correo");
    expect(inferTipo("Visita")).toBe("visita");
    expect(inferTipo("llamar o escribir por wsp")).toBe("llamar");
    expect(inferTipo("enviar cotización")).toBe("otro");
  });
});

describe("programar", () => {
  it("cada tipo de contacto, la visita crea su cita y la tarea libre sin empresa", async () => {
    const w = await world();
    const day = lima("2026-11-12", "09:00");
    for (const tipo of ["llamar", "whatsapp", "correo", "otro"] as const) {
      const r = await scheduleNextAction(w.store, { companyId: w.A, tipo, user: u(w.frank), dueAt: day, origen: "agenda", now: NOW, cfg });
      expect(r.ok && r.action.tipo).toBe(tipo);
      expect(r.ok && r.action.esPaso).toBe(true);
    }
    const v = await scheduleNextAction(w.store, { companyId: w.P, tipo: "visita", user: u(w.frank), dueAt: lima("2026-11-13", "10:00"), conHora: true, nota: "llevar muestras", origen: "ficha", now: NOW, cfg });
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.appointment?.estado).toBe("programada");
    expect(v.action.appointmentId).toBe(v.appointment!.id);
    expect(v.opportunity?.etapa).toBe("cita_agendada");
    expect(v.opportunity?.proximaAccion).toBe("Visita: llevar muestras");
    const libre = await scheduleNextAction(w.store, { companyId: null, tipo: "libre", user: u(w.frank), dueAt: day, nota: "llevar muestras a Prisma", origen: "agenda", now: NOW, cfg });
    expect(libre.ok && libre.action).toMatchObject({ companyId: null, esPaso: false, userId: w.frank.id });
  });

  it("programar una segunda REEMPLAZA a la primera (una sola pendiente; historial con reemplazadaPor)", async () => {
    const w = await world();
    const a = await scheduleNextAction(w.store, { companyId: w.A, tipo: "llamar", user: u(w.frank), dueAt: lima("2026-11-12", "09:00"), origen: "agenda", now: NOW, cfg });
    const b = await scheduleNextAction(w.store, { companyId: w.A, tipo: "whatsapp", user: u(w.frank), dueAt: lima("2026-11-13", "09:00"), origen: "agenda", now: NOW, cfg });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(b.replaced?.id).toBe(a.action.id);
    expect(b.text).toContain("Reemplaza: Llamar");
    expect((await pending(w.store, w.A)).map((x) => x.id)).toEqual([b.action.id]);
    expect(await w.store.getNextAction(a.action.id)).toMatchObject({ estado: "reemplazada", reemplazadaPor: b.action.id });
    // las tareas (no pasos) no reemplazan
    await scheduleNextAction(w.store, { companyId: w.A, tipo: "cotizacion", user: u(w.frank), dueAt: lima("2026-11-12", "09:00"), origen: "agenda", now: NOW, cfg });
    expect((await w.store.listNextActions({ companyId: w.A, estado: "pendiente" })).length).toBe(2);
  });

  it("empresa sin dueño: se asigna al agendar; dos vendedores a la vez, solo uno la toma", async () => {
    const w = await world();
    const [r1, r2] = await Promise.all([
      scheduleNextAction(w.store, { companyId: w.M, tipo: "llamar", user: u(w.frank), dueAt: lima("2026-11-12", "09:00"), origen: "match", now: NOW, cfg }),
      scheduleNextAction(w.store, { companyId: w.M, tipo: "whatsapp", user: u(w.ana), dueAt: lima("2026-11-12", "09:00"), origen: "match", now: NOW, cfg }),
    ]);
    const oks = [r1, r2].filter((r) => r.ok);
    expect(oks.length).toBe(1);
    const lost = [r1, r2].find((r) => !r.ok)!;
    expect(!lost.ok && lost.reason).toBe("otro_dueno");
    const company = await w.store.getCompany(w.M);
    expect(company?.ownerUserId).toBe(oks[0].ok ? oks[0].action.userId : null);
    expect(oks[0].ok && oks[0].assigned).toBe(true);
    expect((await pending(w.store, w.M)).length).toBe(1);
  });

  it("un vendedor no agenda en empresa de otro; el supervisor sí (la tarea queda del dueño)", async () => {
    const w = await world();
    const r = await scheduleNextAction(w.store, { companyId: w.C, tipo: "llamar", user: u(w.frank), dueAt: NOW, origen: "agenda", now: NOW, cfg });
    expect(!r.ok && r.reason).toBe("otro_dueno");
    const s = await scheduleNextAction(w.store, { companyId: w.C, tipo: "llamar", user: u(w.juan), dueAt: NOW, origen: "agenda", now: NOW, cfg });
    expect(s.ok && s.action.userId).toBe(w.ana.id);
  });

  it("texto libre (reporte, ficha): tipo inferido, sin asignar ni crear cita, espejo intacto; vacío cancela", async () => {
    const w = await world();
    const opp = await w.store.createOpportunity({ companyId: w.M, proximaAccion: "Visitar la base", createdBy: w.frank.id });
    const r = await scheduleFromText(w.store, { companyId: w.M, opportunityId: opp.id, user: u(w.frank), texto: "Visitar la base", dueAt: null, origen: "ficha", now: NOW, cfg });
    expect(r.action).toMatchObject({ tipo: "visita", appointmentId: null, conHora: false, userId: w.frank.id });
    expect(limaDateKey(r.action!.dueAt)).toBe("2026-11-11");
    expect((await w.store.getCompany(w.M))?.ownerUserId).toBeNull();
    expect(await w.store.listAppointments({ companyId: w.M })).toEqual([]);
    expect((await w.store.getOpportunity(opp.id))?.proximaAccion).toBe("Visitar la base");
    const c = await scheduleFromText(w.store, { companyId: w.M, user: u(w.frank), texto: "", dueAt: null, origen: "ficha", now: NOW, cfg });
    expect(c.cancelled?.estado).toBe("cancelada");
  });

  it("Match Venta: la visita agendada crea su tarea; reportarla la deja hecha (avance de Match intacto)", async () => {
    const w = await world();
    const r = await scheduleMatchVisit(w.store, { companyId: w.P, productCode: "P0001", user: u(w.frank), startsAt: lima("2026-11-12", "10:00"), now: NOW });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.action).toMatchObject({ tipo: "visita", appointmentId: r.appointment.id, origen: "match", origenRef: "P0001" });
    const act = await w.store.addActivity({ companyId: w.P, userId: w.frank.id, tipo: "visita", texto: "fui" });
    await markMatchVisitsReported(w.store, [r.visit], act.id, NOW);
    expect(await w.store.getNextAction(r.action!.id)).toMatchObject({ estado: "hecha", resultado: "realizada" });
    expect((await w.store.listMatchVisits({ companyId: w.P }))[0].activityId).toBe(act.id);
  });
});

describe("registrar: resultado → siguiente propuesto", () => {
  const casos: [string, string, { kind: string; tipo?: string; enDias?: number }][] = [
    ["llamar", "no_contesto", { kind: "paso", tipo: "llamar", enDias: 1 }],
    ["llamar", "llamar_despues", { kind: "paso", tipo: "llamar", enDias: 1 }],
    ["llamar", "numero_equivocado", { kind: "paso", tipo: "whatsapp", enDias: 0 }],
    ["llamar", "contesto", { kind: "elegir" }],
    ["whatsapp", "enviado", { kind: "paso", tipo: "whatsapp", enDias: 2 }],
    ["whatsapp", "respondio", { kind: "elegir" }],
    ["whatsapp", "sin_respuesta", { kind: "paso", tipo: "llamar", enDias: 1 }],
    ["correo", "enviado", { kind: "paso", tipo: "correo", enDias: 2 }],
    ["correo", "respondio", { kind: "elegir" }],
    ["correo", "sin_respuesta", { kind: "paso", tipo: "llamar", enDias: 1 }],
    ["visita", "realizada", { kind: "elegir" }],
    ["visita", "no_me_recibieron", { kind: "paso", tipo: "visita", enDias: 7 }],
  ];
  for (const [tipo, resultado, want] of casos) {
    it(`${tipo} · ${resultado}`, async () => {
      const w = await world();
      const s = await scheduleNextAction(w.store, { companyId: w.A, tipo: tipo as "llamar", user: u(w.frank), dueAt: lima("2026-11-11", "09:00"), origen: "agenda", now: NOW, cfg });
      expect(s.ok).toBe(true);
      if (!s.ok) return;
      const r = await completeNextAction(w.store, { actionId: s.action.id, user: u(w.frank), resultado, now: NOW, cfg });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.propuesta).toMatchObject(want);
      if (want.kind === "paso") expect(limaDateKey((r.propuesta as { dueAt: Date }).dueAt)).toBe(limaDateKey(new Date(NOW.getTime() + want.enDias! * 86_400_000)));
      expect(r.efectivo).toBe(["contesto", "respondio", "realizada"].includes(resultado));
      expect(r.activity).toMatchObject({ tipo: { llamar: "llamada", whatsapp: "whatsapp", correo: "correo", visita: "visita" }[tipo], data: { nextActionId: s.action.id, resultado, intento: 1 } });
      expect(await w.store.getNextAction(s.action.id)).toMatchObject({ estado: resultado === "no_me_recibieron" ? "no_realizada" : "hecha", resultado, doneBy: w.frank.id });
    });
  }

  it("resultado que no es del tipo: no cierra; dos toques: el segundo dice ya_cerrada", async () => {
    const w = await world();
    const s = await scheduleNextAction(w.store, { companyId: w.A, tipo: "llamar", user: u(w.frank), dueAt: NOW, origen: "agenda", now: NOW, cfg });
    if (!s.ok) throw new Error(s.text);
    expect(await completeNextAction(w.store, { actionId: s.action.id, user: u(w.frank), resultado: "enviado", now: NOW, cfg })).toMatchObject({ ok: false, reason: "resultado_invalido" });
    expect((await completeNextAction(w.store, { actionId: s.action.id, user: u(w.frank), resultado: "contesto", now: NOW, cfg })).ok).toBe(true);
    expect(await completeNextAction(w.store, { actionId: s.action.id, user: u(w.frank), resultado: "contesto", now: NOW, cfg })).toMatchObject({ ok: false, reason: "ya_cerrada" });
  });

  it("contador de intentos: 1.º…4.º sin respuesta; al 4.º sugiere cambiar de canal o soltar, sin hacerlo solo", async () => {
    const w = await world();
    let s = await scheduleNextAction(w.store, { companyId: w.A, tipo: "llamar", user: u(w.frank), dueAt: NOW, origen: "agenda", now: NOW, cfg });
    const textos: string[] = [];
    for (let i = 1; i <= 4; i++) {
      if (!s.ok) throw new Error(s.text);
      expect(s.action.intento).toBe(i);
      const at = new Date(NOW.getTime() + i * 60_000);
      const r = await completeNextAction(w.store, { actionId: s.action.id, user: u(w.frank), resultado: "no_contesto", siguiente: i < 4 ? { tipo: "llamar", dueAt: at } : null, now: at, cfg });
      if (!r.ok) throw new Error(r.text);
      textos.push(r.text);
      expect(r.intento).toBe(i);
      expect(r.sugerencia === null).toBe(i < 4);
      if (r.propuesta.kind === "paso") expect(r.propuesta.intento).toBe(i + 1);
      if (i < 4) s = r.siguiente!;
    }
    expect(textos[2]).toContain("3.er intento de llamada sin respuesta");
    expect(textos[3]).toContain("Van 4 intentos sin respuesta");
    // nunca automático: la empresa sigue siendo suya
    expect((await w.store.getCompany(w.A))?.ownerUserId).toBe(w.frank.id);
    // el siguiente agendado aparte también continúa la racha; uno efectivo la corta
    const again = await scheduleNextAction(w.store, { companyId: w.A, tipo: "llamar", user: u(w.frank), dueAt: NOW, origen: "agenda", now: new Date(NOW.getTime() + 10 * 60_000), cfg });
    expect(again.ok && again.action.intento).toBe(5);
    const wa = await scheduleNextAction(w.store, { companyId: w.A, tipo: "whatsapp", user: u(w.frank), dueAt: NOW, origen: "agenda", now: NOW, cfg });
    expect(wa.ok && wa.action.intento).toBe(1); // otro canal: racha nueva
    if (!wa.ok) return;
    await completeNextAction(w.store, { actionId: wa.action.id, user: u(w.frank), resultado: "respondio", now: new Date(NOW.getTime() + 11 * 60_000), cfg });
    const after = await scheduleNextAction(w.store, { companyId: w.A, tipo: "llamar", user: u(w.frank), dueAt: NOW, origen: "agenda", now: NOW, cfg });
    expect(after.ok && after.action.intento).toBe(1);
    // soltar es una acción aparte que elige el vendedor
    expect((await soltarEmpresa(w.store, { companyId: w.A, user: u(w.frank), now: NOW })).ok).toBe(true);
    expect((await w.store.getCompany(w.A))?.ownerUserId).toBeNull();
    expect(await pending(w.store, w.A)).toEqual([]);
  });

  it("proponerSiguiente es pura y sigue la config", () => {
    expect(proponerSiguiente(cfg, { tipo: "llamar", intento: 2 }, "no_contesto", NOW)).toMatchObject({ kind: "paso", tipo: "llamar", intento: 3, texto: "Volver a llamar mañana" });
    expect(proponerSiguiente(cfg, { tipo: "whatsapp", intento: 1 }, "enviado", NOW)).toMatchObject({ texto: "Revisar respuesta en 2 días" });
    expect(proponerSiguiente(cfg, { tipo: "llamar", intento: 1 }, "desconocido", NOW)).toEqual({ kind: "ninguna" });
  });

  it("Contestó → elegir 'Sin interés': pide el motivo, lo guarda y cierra la oportunidad como perdida", async () => {
    const w = await world();
    const opp = await w.store.createOpportunity({ companyId: w.A, ownerUserId: w.frank.id, etapa: "visita_realizada", createdBy: w.frank.id });
    const s = await scheduleNextAction(w.store, { companyId: w.A, tipo: "llamar", user: u(w.frank), dueAt: NOW, origen: "agenda", now: NOW, cfg });
    if (!s.ok) throw new Error(s.text);
    expect(await completeNextAction(w.store, { actionId: s.action.id, user: u(w.frank), resultado: "contesto", sinInteres: true, now: NOW, cfg })).toMatchObject({ ok: false, reason: "falta_motivo" });
    const r = await completeNextAction(w.store, { actionId: s.action.id, user: u(w.frank), resultado: "contesto", sinInteres: true, motivo: "ya_tiene_proveedor", now: NOW, cfg });
    expect(r.ok).toBe(true);
    expect(await w.store.getOpportunity(opp.id)).toMatchObject({ etapa: "cerrado_perdido", motivoPerdida: "ya_tiene_proveedor" });
    // sin interés: no aparece en "Sin próximo paso"
    const sel = selectAgenda({ now: NOW, userId: w.frank.id, cfg, actions: await w.store.listNextActions({}), appointments: [], opportunities: await w.store.listOpportunities({}), companies: await w.store.listOwnedCompanies(w.frank.id) });
    expect(sel.sinProximoPaso.map((c) => c.companyId)).toEqual([w.P]);
  });

  it("Cambiar etapa a Perdido pide el motivo y lo guarda", async () => {
    const w = await world();
    const opp = await w.store.createOpportunity({ companyId: w.P, ownerUserId: w.frank.id, createdBy: w.frank.id });
    expect(await perderOportunidad(w.store, { opportunityId: opp.id, user: u(w.frank), motivo: null, now: NOW, cfg })).toMatchObject({ ok: false, reason: "falta_motivo" });
    const r = await perderOportunidad(w.store, { opportunityId: opp.id, user: u(w.frank), motivo: "precio", now: NOW, cfg });
    expect(r.ok && r.opportunity).toMatchObject({ etapa: "cerrado_perdido", motivoPerdida: "precio" });
    expect(r.ok && r.text).toContain("Precio");
  });

  it("completar con el siguiente en el mismo paso: la empresa no queda sin próximo paso; el espejo lo sigue", async () => {
    const w = await world();
    const opp = await w.store.createOpportunity({ companyId: w.A, ownerUserId: w.frank.id, createdBy: w.frank.id });
    const s = await scheduleNextAction(w.store, { companyId: w.A, tipo: "llamar", user: u(w.frank), dueAt: NOW, nota: "jefe de flota", origen: "agenda", now: NOW, cfg });
    if (!s.ok) throw new Error(s.text);
    expect((await w.store.getOpportunity(opp.id))?.proximaAccion).toBe("Llamar: jefe de flota");
    const next = lima("2026-11-13", "09:00");
    const r = await completeNextAction(w.store, { actionId: s.action.id, user: u(w.frank), resultado: "contesto", siguiente: { tipo: "visita", dueAt: next, conHora: true }, now: NOW, cfg });
    expect(r.ok && r.siguiente?.ok).toBe(true);
    expect((await pending(w.store, w.A)).map((a) => a.tipo)).toEqual(["visita"]);
    expect(await w.store.getOpportunity(opp.id)).toMatchObject({ proximaAccion: "Visita", proximaAccionAt: next, etapa: "cita_agendada" });
    // cerrar sin siguiente borra el espejo
    const v = (await pending(w.store, w.A))[0];
    await completeNextAction(w.store, { actionId: v.id, user: u(w.frank), resultado: "realizada", now: NOW, cfg });
    expect(await w.store.getOpportunity(opp.id)).toMatchObject({ proximaAccion: null, etapa: "visita_realizada" });
  });
});

describe("visita: no fui y reprogramar (historial sin borrar, la etapa no retrocede)", () => {
  async function visita() {
    const w = await world();
    const s = await scheduleNextAction(w.store, { companyId: w.P, tipo: "visita", user: u(w.frank), dueAt: lima("2026-11-10", "10:00"), conHora: true, origen: "agenda", now: NOW, cfg });
    if (!s.ok) throw new Error(s.text);
    await w.store.moveStage(s.opportunity!.id, "cotizacion_enviada", w.frank.id, NOW);
    return { ...w, s };
  }

  it("No fui: motivo obligatorio; con nueva fecha crea la nueva cita y la nueva tarea", async () => {
    const w = await visita();
    expect(await noFui(w.store, { actionId: w.s.action.id, user: u(w.frank), motivo: null, now: NOW, cfg })).toMatchObject({ ok: false, reason: "falta_motivo" });
    const lines: string[] = [];
    const r = await noFui(w.store, {
      actionId: w.s.action.id,
      user: u(w.frank),
      motivo: "cliente_cancelo",
      nuevaFecha: { dueAt: lima("2026-11-13", "10:00"), conHora: true },
      now: NOW,
      cfg,
      calendar: async (c) => {
        lines.push(`${c.kind}:${c.anterior.id}->${c.nueva?.id}`);
        return ["✉️ invitación"];
      },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.anterior).toMatchObject({ estado: "no_realizada", motivo: "cliente_cancelo" });
    expect(r.previousAppointment?.id).toBe(w.s.appointment!.id);
    expect(await w.store.getAppointment(w.s.appointment!.id)).toMatchObject({ estado: "no_realizada" });
    expect(r.appointment).toMatchObject({ estado: "programada", startsAt: lima("2026-11-13", "10:00"), lugar: w.s.appointment!.lugar });
    expect(r.action).toMatchObject({ estado: "pendiente", appointmentId: r.appointment!.id });
    expect(lines).toEqual([`reprogramar:${w.s.appointment!.id}->${r.appointment!.id}`]);
    expect(r.text).toContain("El cliente canceló");
    expect((await w.store.listAppointments({ companyId: w.P })).length).toBe(2);
    expect((await w.store.getOpportunity(w.s.opportunity!.id))?.etapa).toBe("cotizacion_enviada");
    expect((await w.store.listActivities({ companyId: w.P }))[0].data).toMatchObject({ resultado: "no_fui", motivo: "cliente_cancelo" });
  });

  it("Reprogramar: la cita vieja queda reprogramada, su visita de Match pasa a la nueva", async () => {
    const w = await world();
    const m = await scheduleMatchVisit(w.store, { companyId: w.P, productCode: "P0001", user: u(w.frank), startsAt: lima("2026-11-12", "10:00"), now: NOW });
    if (!m.ok) throw new Error(m.text);
    const r = await reprogramarVisita(w.store, { appointmentId: m.appointment.id, user: u(w.frank), dueAt: lima("2026-11-16", "11:00"), now: NOW, cfg });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(await w.store.getAppointment(m.appointment.id)).toMatchObject({ estado: "reprogramada" });
    expect(await w.store.getNextAction(m.action!.id)).toMatchObject({ estado: "reprogramada" });
    expect((await w.store.listMatchVisits({ appointmentIds: [r.appointment!.id] }))[0]).toMatchObject({ productCode: "P0001" });
    expect((await w.store.getOpportunity(m.opportunity.id))?.proximaAccionAt).toEqual(lima("2026-11-16", "11:00"));
    expect((await pending(w.store, w.P)).map((a) => a.id)).toEqual([r.action!.id]);
  });

  it("Posponer una llamada mueve la misma tarea; posponer una visita la reprograma", async () => {
    const w = await world();
    const s = await scheduleNextAction(w.store, { companyId: w.A, tipo: "llamar", user: u(w.frank), dueAt: NOW, origen: "agenda", now: NOW, cfg });
    if (!s.ok) throw new Error(s.text);
    const r = await posponer(w.store, { actionId: s.action.id, user: u(w.frank), dueAt: lima("2026-11-12", "09:00"), now: NOW, cfg });
    expect(r.ok && r.action?.id).toBe(s.action.id);
    const v = await scheduleNextAction(w.store, { companyId: w.P, tipo: "visita", user: u(w.frank), dueAt: lima("2026-11-12", "10:00"), conHora: true, origen: "agenda", now: NOW, cfg });
    if (!v.ok) throw new Error(v.text);
    const pv = await posponer(w.store, { actionId: v.action.id, user: u(w.frank), dueAt: lima("2026-11-19", "10:00"), conHora: true, now: NOW, cfg });
    expect(pv.ok && pv.anterior.estado).toBe("reprogramada");
  });

  it("una cita de antes (sin fila) se puede marcar No fui: se crea su tarea", async () => {
    const w = await world();
    const ap = await w.store.addAppointment({ companyId: w.P, userId: w.frank.id, startsAt: lima("2026-11-10", "10:00") });
    const r = await noFui(w.store, { appointmentId: ap.id, user: u(w.frank), motivo: "no_llegue", now: NOW, cfg });
    expect(r.ok && r.anterior).toMatchObject({ estado: "no_realizada", appointmentId: ap.id });
    expect(await w.store.getAppointment(ap.id)).toMatchObject({ estado: "no_realizada" });
  });
});

describe("selección de la Agenda", () => {
  it("pestañas: atrasadas con y sin hora, ¿Fuiste?, grupos con avance, semana, hechas y sin próximo paso", async () => {
    const w = await world();
    const sch = (companyId: number, tipo: "llamar" | "whatsapp" | "correo" | "visita", dueAt: Date, conHora: boolean) => scheduleNextAction(w.store, { companyId, tipo, user: u(w.frank), dueAt, conHora, origen: "agenda", now: NOW, cfg });
    const { ids } = await w.store.upsertCompanies([
      { ruc: "20100000011", razonSocial: "UNO SAC" },
      { ruc: "20100000012", razonSocial: "DOS SAC" },
      { ruc: "20100000013", razonSocial: "TRES SAC" },
      { ruc: "20100000014", razonSocial: "CUATRO SAC" },
      { ruc: "20100000015", razonSocial: "CINCO SAC" },
    ]);
    const [U1, U2, U3, U4, U5] = Object.values(ids);
    // ayer sin hora (atrasada 1 día), hoy 08:00 con hora (ya pasó: atrasada 0 días), hoy sin hora (no atrasada),
    // visita de ayer con hora (¿Fuiste?), WhatsApp mañana
    await sch(U1, "llamar", dueAtFor("2026-11-10", null)!.dueAt, false);
    await sch(U2, "llamar", lima("2026-11-11", "08:00"), true);
    await sch(U3, "correo", dueAtFor("2026-11-11", null)!.dueAt, false);
    await sch(U4, "visita", lima("2026-11-10", "16:00"), true);
    await sch(U5, "whatsapp", lima("2026-11-12", "11:00"), true);
    const hecha = await sch(w.A, "llamar", lima("2026-11-11", "07:00"), true);
    if (!hecha.ok) throw new Error(hecha.text);
    await completeNextAction(w.store, { actionId: hecha.action.id, user: u(w.frank), resultado: "contesto", now: NOW, cfg });
    const data = await loadAgenda(w.store, u(w.frank), { now: NOW, sugerencias: false });
    const byCo = (t: { companyId: number | null }) => t.companyId;
    expect(data.atrasadas.map(byCo)).toEqual([U1, U4, U2]);
    expect(data.atrasadas.map((t) => t.diasAtraso)).toEqual([1, 1, 0]);
    expect(data.atrasadas.find((t) => t.companyId === U4)?.fuiste).toBe(true);
    expect(data.atrasadas.find((t) => t.companyId === U1)?.fuiste).toBe(false);
    expect(data.hoy.grupos.map((g) => g.avance)).toEqual(["Llamadas: 1 de 1", "Correos: 0 de 1"]);
    expect(data.semana).toEqual([expect.objectContaining({ day: "2026-11-12", tareas: [expect.objectContaining({ companyId: U5, tipo: "whatsapp" })] })]);
    expect(data.hechas.map(byCo)).toEqual([w.A]);
    expect(data.sinProximoPaso.map((c) => c.razonSocial)).toEqual(["ANCRO SRL", "TRANSPORTES PRISMA SAC"]);
    expect(data.counts).toMatchObject({ atrasadas: 3, hoy: 4, semana: 1, hechas: 1, sinProximoPaso: 2 });
    expect(data.atrasadas[0].razonSocial).toBe("UNO SAC");
  });

  it("tareas derivadas: cita sin fila, próxima acción de antes, cotización pendiente, seguimiento y pedido por registrar", async () => {
    const w = await world();
    // cita de antes, sin fila
    const ap = await w.store.addAppointment({ companyId: w.P, userId: w.frank.id, startsAt: lima("2026-11-11", "16:00"), lugar: "Base de Ate" });
    // próxima acción escrita antes (sin fila)
    await w.store.createOpportunity({ companyId: w.A, ownerUserId: w.frank.id, proximaAccion: "Llamar al jefe de flota", proximaAccionAt: lima("2026-11-11", "11:00"), createdBy: w.frank.id });
    // cotización prometida en un reporte (medidas) y sin cotización enlazada
    const { ids } = await w.store.upsertCompanies([{ ruc: "20100000021", razonSocial: "COTIZA SAC" }, { ruc: "20100000022", razonSocial: "SEGUIR SAC" }, { ruc: "20100000023", razonSocial: "GANADA SAC" }]);
    const [Q, S, G] = Object.values(ids);
    for (const id of [Q, S, G]) await w.store.setOwner(id, w.frank.id);
    await w.store.createOpportunity({ companyId: Q, ownerUserId: w.frank.id, etapa: "visita_realizada", createdBy: w.frank.id, at: lima("2026-11-09", "10:00") });
    const rep = await w.store.addActivity({ companyId: Q, userId: w.frank.id, tipo: "visita", texto: "Visita", data: { reporte: { interes: { medidas: ["295/80R22.5"] } } }, occurredAt: lima("2026-11-10", "10:00") });
    // cotización enlazada hace 5 días hábiles sin respuesta
    const os = await w.store.createOpportunity({ companyId: S, ownerUserId: w.frank.id, etapa: "cotizacion_enviada", quoteNumber: "COT-9", createdBy: w.frank.id, at: lima("2026-11-03", "10:00") });
    await w.store.addActivity({ companyId: S, opportunityId: os.id, userId: w.frank.id, tipo: "cotizacion", data: { quoteNumber: "COT-9" }, occurredAt: lima("2026-11-04", "10:00") });
    // ganada sin OC
    const og = await w.store.createOpportunity({ companyId: G, ownerUserId: w.frank.id, etapa: "negociacion", createdBy: w.frank.id, at: lima("2026-11-01", "10:00") });
    await w.store.moveStage(og.id, "cerrado_ganado", w.frank.id, lima("2026-11-09", "12:00"));

    const data = await loadAgenda(w.store, u(w.frank), { now: NOW, sugerencias: false });
    const all = [...data.atrasadas, ...data.hoy.grupos.flatMap((g) => g.tareas)];
    const keys = all.map((t) => `${t.derivada}:${t.tipo}:${t.companyId}`).sort();
    expect(keys).toEqual(
      [`cita:visita:${w.P}`, `oportunidad:llamar:${w.A}`, `cotizacion:cotizacion:${Q}`, `seguimiento_cotizacion:seguimiento_cotizacion:${S}`, `pedido:pedido:${G}`].sort(),
    );
    expect(all.find((t) => t.derivada === "cotizacion")).toMatchObject({ nota: "Medidas: 295/80R22.5", atrasada: true, diasAtraso: 1, origenRef: `act:${rep.id}` });
    expect(all.find((t) => t.derivada === "oportunidad")).toMatchObject({ atrasada: false, conHora: true, nota: "Llamar al jefe de flota" });
    expect(data.sinProximoPaso.map((c) => c.companyId).sort()).toEqual([Q, S, G].sort());

    // completar la cita derivada crea su fila; completar la cotización derivada no la vuelve a mostrar
    const cita = all.find((t) => t.derivada === "cita")!;
    const r = await completeNextAction(w.store, { derived: { tipo: "visita", companyId: w.P, appointmentId: ap.id, dueAt: cita.dueAt, conHora: true }, user: u(w.frank), resultado: "realizada", now: NOW, cfg });
    expect(r.ok).toBe(true);
    expect(await w.store.getAppointment(ap.id)).toMatchObject({ estado: "realizada" });
    const cot = all.find((t) => t.derivada === "cotizacion")!;
    await completeNextAction(w.store, { derived: { tipo: "cotizacion", companyId: Q, opportunityId: cot.opportunityId, dueAt: cot.dueAt, origenRef: cot.origenRef }, user: u(w.frank), now: NOW, cfg });
    const after = await loadAgenda(w.store, u(w.frank), { now: NOW, sugerencias: false });
    const left = [...after.atrasadas, ...after.hoy.grupos.flatMap((g) => g.tareas)].map((t) => t.derivada);
    expect(left).not.toContain("cita");
    expect(left).not.toContain("cotizacion");
    expect(after.hechas.map((t) => t.tipo).sort()).toEqual(["cotizacion", "visita"]);
  });

  it("una visita vieja (más de diasFuiste) sin fila ya no pregunta; con fila sí sigue en Atrasadas", async () => {
    const w = await world();
    await w.store.addAppointment({ companyId: w.P, userId: w.frank.id, startsAt: lima("2026-09-01", "10:00") });
    const data = await loadAgenda(w.store, u(w.frank), { now: NOW, sugerencias: false });
    expect(data.atrasadas).toEqual([]);
  });
});
