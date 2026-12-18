import { describe, expect, it } from "vitest";
import { canalDeReporte, fechaPasada, motivoNoFuiDe, motivoPerdidaDe, parseAgendar, parseCambioVisita, parseFechaAgenda, resultadoDeReporte, sinInteresDe } from "./agenda-text";
import { normalizeSpoken } from "../voice/dictation";
import { defaultProximaAccionConfig } from "../agenda/config";
import { parsePortalCommand } from "./router";

// miércoles 11/11/2026 09:00 en Lima
const NOW = new Date("2026-11-11T14:00:00Z");
const iso = (d: Date | undefined) => d?.toISOString();
const cfg = defaultProximaAccionConfig();

describe("parseAgendar", () => {
  it("los cuatro tipos del pedido, con fecha y hora", () => {
    const a = parseAgendar("llamar a Ancro mañana a las 10", NOW)!;
    expect(a).toMatchObject({ tipo: "llamar", resto: "Ancro", recordatorio: false });
    expect(a.fecha).toMatchObject({ allDay: false });
    expect(iso(a.fecha?.date)).toBe("2026-11-12T15:00:00.000Z");

    const w = parseAgendar("escribirle por WhatsApp a Movil Bus el viernes", NOW)!;
    expect(w).toMatchObject({ tipo: "whatsapp", resto: "Movil Bus" });
    expect(w.fecha).toMatchObject({ allDay: true });
    expect(iso(w.fecha?.date)).toBe("2026-11-13T05:00:00.000Z");

    const c = parseAgendar("correo a Prisma en 3 días", NOW)!;
    expect(c).toMatchObject({ tipo: "correo", resto: "Prisma" });
    expect(iso(c.fecha?.date)).toBe("2026-11-14T05:00:00.000Z");

    const r = parseAgendar("recuérdame llamar a Civa el lunes", NOW)!;
    expect(r).toMatchObject({ tipo: "llamar", resto: "Civa", recordatorio: true });
    expect(iso(r.fecha?.date)).toBe("2026-11-16T05:00:00.000Z");
  });

  it("tarea libre, nota, canal al final y sin fecha", () => {
    expect(parseAgendar("recuérdame llevar muestras a Prisma el lunes", NOW)).toMatchObject({ tipo: "libre", resto: "llevar muestras a Prisma", recordatorio: true });
    expect(parseAgendar("llamar a Ancro mañana para ofrecerle la Flama 66", NOW)).toMatchObject({ tipo: "llamar", resto: "Ancro para ofrecerle la Flama 66" });
    expect(parseAgendar("escribirle a Movil Bus por correo el viernes", NOW)).toMatchObject({ tipo: "correo", resto: "Movil Bus" });
    expect(parseAgendar("mandarle un whatsapp a ZBUSS", NOW)).toMatchObject({ tipo: "whatsapp", resto: "ZBUSS", fecha: null });
    expect(parseAgendar("agenda una llamada con Ancro la próxima semana", NOW)).toMatchObject({ tipo: "llamar", resto: "Ancro" });
    expect(parseAgendar("visitar a Prisma el viernes 10am", NOW)).toMatchObject({ tipo: "visita", resto: "Prisma" });
    expect(parseAgendar("llamar mañana", NOW)).toMatchObject({ tipo: "llamar", resto: "" });
  });

  it("por voz: la transcripción normalizada (números dictados)", () => {
    const a = parseAgendar(normalizeSpoken("Llamar a Ancro mañana a las diez."), NOW)!;
    expect(a).toMatchObject({ tipo: "llamar", resto: "Ancro" });
    expect(iso(a.fecha?.date)).toBe("2026-11-12T15:00:00.000Z");
    expect(parseAgendar(normalizeSpoken("Correo a Prisma en tres días."), NOW)?.fecha?.allDay).toBe(true);
  });

  it("no es: reportes, la visita sin prefijo, el correo del cotizador", () => {
    expect(parseAgendar("llamé a Ancro, no contestó", NOW)).toBeNull();
    expect(parseAgendar("visita a ZBUSS, hablé con el gerente", NOW)).toBeNull();
    expect(parseAgendar("llamada a Ancro, no contestó", NOW)).toBeNull();
    expect(parseAgendar("hola", NOW)).toBeNull();
  });
});

describe("router: comandos de la agenda", () => {
  it("agendar, agenda, pendientes, sin paso y no fui", () => {
    for (const t of ["llamar a Ancro mañana a las 10", "escribirle por WhatsApp a Movil Bus el viernes", "correo a Prisma en 3 días", "recuérdame llamar a Civa el lunes", "recuérdame llevar muestras a Prisma el lunes", "agenda una llamada con Ancro"]) {
      expect(parsePortalCommand(t)?.name, t).toBe("agendar");
      expect(parsePortalCommand(t)?.args, t).toBe(t);
    }
    expect(parsePortalCommand("agenda")?.name).toBe("hoy");
    expect(parsePortalCommand("mi agenda")?.name).toBe("hoy");
    for (const t of ["pendientes", "mis pendientes", "atrasadas", "¿qué tengo pendiente?"]) expect(parsePortalCommand(t)?.name, t).toBe("pendientes");
    for (const t of ["sin paso", "sin próximo paso", "empresas sin paso"]) expect(parsePortalCommand(t)?.name, t).toBe("sin_paso");
    for (const t of ["no fui a Prisma, reprográmala para el viernes a las 10", "reprogramar visita de Prisma al lunes", "la visita de Prisma no se hizo, el cliente canceló"]) {
      expect(parsePortalCommand(t)?.name, t).toBe("cita_cambio");
    }
    // siguen igual
    expect(parsePortalCommand("agendar")).toBeNull();
    expect(parsePortalCommand("agendar visita")).toBeNull();
    expect(parsePortalCommand("correo juan@abc.com")).toBeNull();
    expect(parsePortalCommand("correo a juan@abc.com")).toBeNull();
    expect(parsePortalCommand("llamé a Ancro")).toBeNull();
    expect(parsePortalCommand("llamar")).toBeNull();
  });
});

describe("parseFechaAgenda", () => {
  it("solo la fecha (con relleno corto)", () => {
    expect(iso(parseFechaAgenda("mañana", NOW)?.date)).toBe("2026-11-12T05:00:00.000Z");
    expect(iso(parseFechaAgenda("el viernes a las 10", NOW)?.date)).toBe("2026-11-13T15:00:00.000Z");
    expect(iso(parseFechaAgenda("en 3 días", NOW)?.date)).toBe("2026-11-14T05:00:00.000Z");
    expect(iso(parseFechaAgenda("la próxima semana", NOW)?.date)).toBe("2026-11-16T05:00:00.000Z");
    expect(parseFechaAgenda("hoy", NOW)?.allDay).toBe(true);
    expect(parseFechaAgenda("quedamos en mandarle la cotización el jueves", NOW)).toBeNull();
    expect(fechaPasada({ date: new Date("2026-11-10T05:00:00Z"), allDay: true }, NOW)).toBe(true);
    expect(fechaPasada({ date: new Date("2026-11-11T05:00:00Z"), allDay: true }, NOW)).toBe(false);
  });

  // Corrida U (agendar): agendar a pocos minutos (dentro de la ventana del aviso previo), escrito o dictado
  it("en N minutos / en media hora / en una hora: hoy, con hora (al minuto)", () => {
    const at = (s: string) => parseAgendar(s, NOW);
    expect(at("llamar a Ancro en 10 minutos")).toMatchObject({ tipo: "llamar", resto: "Ancro", fecha: { allDay: false } });
    expect(iso(at("llamar a Ancro en 10 minutos")?.fecha?.date)).toBe("2026-11-11T14:10:00.000Z");
    expect(iso(at("whatsapp a Civa dentro de 5 minutos")?.fecha?.date)).toBe("2026-11-11T14:05:00.000Z");
    expect(iso(at("correo a Prisma en media hora")?.fecha?.date)).toBe("2026-11-11T14:30:00.000Z");
    expect(iso(at("llamar a Ancro en una hora")?.fecha?.date)).toBe("2026-11-11T15:00:00.000Z");
    expect(iso(at("llamar a Ancro en 2 horas")?.fecha?.date)).toBe("2026-11-11T16:00:00.000Z");
    expect(iso(parseFechaAgenda("en 15 minutos", NOW)?.date)).toBe("2026-11-11T14:15:00.000Z");
    // dictado: "en diez minutos" (normalizeSpoken lo deja en cifras o queda en palabras: ambos sirven)
    expect(iso(at(normalizeSpoken("llamar a Ancro en diez minutos"))?.fecha?.date)).toBe("2026-11-11T14:10:00.000Z");
    // con segundos del reloj: al minuto (la hora queda HH:mm)
    expect(iso(parseAgendar("llamar a Ancro en 10 minutos", new Date("2026-11-11T14:00:42Z"))?.fecha?.date)).toBe("2026-11-11T14:10:00.000Z");
  });
});

describe("resultado de un reporte", () => {
  it("canal y resultado", () => {
    expect(canalDeReporte("llamé a Ancro, no contestó", "llamada")).toBe("llamar");
    expect(resultadoDeReporte("llamé a Ancro, no contestó", "llamar")).toBe("no_contesto");
    expect(resultadoDeReporte("llamé a Ancro, hablé con el jefe de flota", "llamar")).toBe("contesto");
    expect(resultadoDeReporte("llamé a Ancro, número equivocado", "llamar")).toBe("numero_equivocado");
    expect(resultadoDeReporte("llamé a Ancro, que lo llame más tarde", "llamar")).toBe("llamar_despues");
    expect(canalDeReporte("le escribí a Civa y respondió que la próxima semana", "nota")).toBe("whatsapp");
    expect(resultadoDeReporte("le escribí a Civa y respondió que la próxima semana", "whatsapp")).toBe("respondio");
    expect(resultadoDeReporte("le mandé un whatsapp a Civa, no responde", "whatsapp")).toBe("sin_respuesta");
    expect(canalDeReporte("le mandé un correo a Prisma con la ficha", "nota")).toBe("correo");
    expect(resultadoDeReporte("le mandé un correo a Prisma con la ficha", "correo")).toBe("enviado");
    expect(canalDeReporte("visité ZBUSS", "visita")).toBe("visita");
    expect(canalDeReporte("ZBUSS usa Goodyear", "nota")).toBeNull();
  });

  it("sin interés y motivos de un toque", () => {
    expect(sinInteresDe("llamé a Ancro, no le interesa, ya tiene proveedor")).toBe(true);
    expect(motivoPerdidaDe("ya tiene proveedor", cfg.motivosPerdida)).toBe("ya_tiene_proveedor");
    expect(motivoPerdidaDe("por el precio", cfg.motivosPerdida)).toBe("precio");
    expect(motivoPerdidaDe("3", cfg.motivosPerdida)).toBe("marca");
    expect(motivoPerdidaDe("Crédito", cfg.motivosPerdida)).toBe("credito");
    expect(motivoPerdidaDe("no sé", cfg.motivosPerdida)).toBeNull();
    expect(motivoNoFuiDe("el cliente canceló", cfg.motivosNoFui)).toBe("cliente_cancelo");
    expect(motivoNoFuiDe("no me recibieron", cfg.motivosNoFui)).toBe("no_me_recibieron");
    expect(motivoNoFuiDe("había mucho tráfico", cfg.motivosNoFui)).toBe("no_llegue");
    expect(motivoNoFuiDe("otro", cfg.motivosNoFui)).toBe("otro");
  });
});

describe("parseCambioVisita", () => {
  it("no fui, reprogramar y la visita que no se hizo", () => {
    const a = parseCambioVisita("no fui a Prisma, reprográmala para el viernes a las 10", NOW)!;
    expect(a).toMatchObject({ modo: "nofui", resto: "Prisma", motivoTexto: null });
    expect(iso(a.fecha?.date)).toBe("2026-11-13T15:00:00.000Z");
    const b = parseCambioVisita("reprogramar visita de Prisma al lunes", NOW)!;
    expect(b).toMatchObject({ modo: "reprogramar", resto: "Prisma" });
    expect(b.fecha).toMatchObject({ allDay: true });
    expect(parseCambioVisita("la visita de Prisma no se hizo, el cliente canceló", NOW)).toMatchObject({ modo: "nofui", resto: "Prisma", fecha: null, motivoTexto: "el cliente canceló" });
    expect(parseCambioVisita("no me recibieron en ZBUSS", NOW)).toMatchObject({ modo: "nofui", resto: "ZBUSS", motivoTexto: "no me recibieron" });
    expect(parseCambioVisita("no fui a ZBUSS porque el cliente canceló", NOW)).toMatchObject({ modo: "nofui", resto: "ZBUSS", motivoTexto: "el cliente canceló" });
    expect(parseCambioVisita("visité ZBUSS", NOW)).toBeNull();
  });
});
