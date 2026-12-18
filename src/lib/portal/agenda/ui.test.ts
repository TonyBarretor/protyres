/**
 * Corrida M (interfaz) — la hoja "Agendar" (dos toques), "¿Cómo te fue?" con el siguiente paso ya elegido, la acción
 * principal de cada tarjeta y la validación de lo que manda el navegador. Puro (sin navegador ni store).
 */
import { describe, expect, it } from "vitest";
import { defaultProximaAccionConfig } from "./config";
import { atLimaHour } from "./fechas";
import { comoInicial, comoPayload, comoReducer, hojaEnviar, hojaInicial, hojaReducer, intentoCorto, type ComoState, type HojaState } from "./hoja";
import { accionPrincipal, actionIdOfKey, comoTeFue, estadoTarea, parseAgendar, parseCompletar, parseNoFui, resolverCuando } from "./ui";
import type { AgendaTask } from "./select";

const cfg = defaultProximaAccionConfig();
// miércoles 11/11/2026, 10:00 de Lima
const NOW = new Date("2026-11-11T15:00:00Z");

// Corrida U: el toque en el día ya no envía (la hora y la nota quedaban escondidas): el día se elige en su chip y se envía
// con el botón "Agendar" al final del formulario. Por eso estas pruebas eligen el día con un evento antes de hojaEnviar.
describe("hoja Agendar: tipo, día y Agendar", () => {
  it("tipo + atajo de fecha ya dan el payload de la server action (sin hora ni nota)", () => {
    let s: HojaState = hojaInicial();
    s = hojaReducer(s, { type: "tipo", tipo: "llamar" });
    s = hojaReducer(s, { type: "cuando", cuando: "manana" });
    const p = hojaEnviar(s, { companyId: 7, origen: "match", productCode: null });
    expect(p).toEqual({ companyId: 7, tipo: "llamar", cuando: "manana", origen: "match" });
    expect(parseAgendar(p)).toEqual(p);
  });

  it("sin tipo no envía: lo pide", () => {
    expect(hojaEnviar(hojaReducer(hojaInicial(), { type: "cuando", cuando: "hoy" }), { companyId: 7, origen: "ficha" })).toEqual({ error: expect.stringContaining("Elige primero") });
  });

  it("hora, nota y (en visita) lugar y técnico van si se escribieron; el producto de Match también", () => {
    let s = hojaInicial("visita");
    for (const e of [
      { type: "cuando", cuando: "en3" },
      { type: "hora", value: "10:30" },
      { type: "nota", value: "  llevar catálogo " },
      { type: "lugar", value: "Base Ate" },
      { type: "tecnico", value: true },
    ] as const)
      s = hojaReducer(s, e);
    expect(hojaEnviar(s, { companyId: 3, origen: "match", productCode: "P9001" })).toEqual({
      companyId: 3,
      tipo: "visita",
      cuando: "en3",
      hora: "10:30",
      nota: "llevar catálogo",
      lugar: "Base Ate",
      conTecnico: true,
      productCode: "P9001",
      origen: "match",
    });
  });

  it("Otra fecha: pide la fecha y la manda", () => {
    let s = hojaReducer(hojaInicial("correo"), { type: "cuando", cuando: "fecha" });
    expect(hojaEnviar(s, { companyId: 1, origen: "pipeline" })).toEqual({ error: "Elige la fecha." });
    s = hojaReducer(s, { type: "fecha", value: "2026-11-20" });
    expect(hojaEnviar(s, { companyId: 1, origen: "pipeline" })).toEqual({ companyId: 1, tipo: "correo", cuando: "fecha", fecha: "2026-11-20", origen: "pipeline" });
  });

  it("el servidor rechaza lo que no cuadra", () => {
    expect(parseAgendar({ companyId: 1, tipo: "fax", cuando: "hoy", origen: "ficha" })).toBeNull();
    expect(parseAgendar({ companyId: -1, tipo: "llamar", cuando: "hoy", origen: "ficha" })).toBeNull();
    expect(parseAgendar({ companyId: 1, tipo: "llamar", cuando: "ayer", origen: "ficha" })).toBeNull();
    expect(parseAgendar({ companyId: 1, tipo: "llamar", cuando: "hoy", origen: "ficha", hora: "25:00" })).toBeNull();
  });
});

describe("resolverCuando (hora de Lima)", () => {
  it("atajos sin hora: 09:00 de ese día, conHora false; con hora: esa hora", () => {
    expect(resolverCuando({ cuando: "manana" }, NOW)).toEqual({ dueAt: atLimaHour("2026-11-12", "09:00"), conHora: false });
    expect(resolverCuando({ cuando: "hoy", hora: "16:00" }, NOW)).toEqual({ dueAt: atLimaHour("2026-11-11", "16:00"), conHora: true });
    // próxima semana = el lunes siguiente
    expect(resolverCuando({ cuando: "proxima_semana" }, NOW)).toEqual({ dueAt: atLimaHour("2026-11-16", "09:00"), conHora: false });
  });
  it("fecha pasada u hora ya pasada: error", () => {
    expect(resolverCuando({ cuando: "fecha", fecha: "2026-11-10" }, NOW)).toEqual({ error: "Esa fecha ya pasó." });
    expect(resolverCuando({ cuando: "hoy", hora: "08:00" }, NOW)).toEqual({ error: "Esa hora ya pasó: elige otra." });
  });
});

const task = (over: Partial<AgendaTask>): AgendaTask => ({
  key: "na:1",
  actionId: 1,
  derivada: null,
  tipo: "llamar",
  grupo: "llamadas",
  companyId: 5,
  razonSocial: "PRISMA SAC",
  opportunityId: null,
  appointmentId: null,
  contactId: null,
  titulo: "Llamar",
  nota: null,
  dueAt: atLimaHour("2026-11-11", "09:00")!,
  conHora: false,
  atrasada: false,
  diasAtraso: 0,
  fuiste: false,
  intento: 1,
  estado: "pendiente",
  resultado: null,
  motivo: null,
  doneAt: null,
  origen: "ficha",
  origenRef: null,
  href: "/portal/empresas/5",
  link: null,
  ...over,
});

describe("tarjeta: una acción principal", () => {
  it("llamar con teléfono: tel:; WhatsApp: wa.me en otra pestaña; correo: mailto:", () => {
    expect(accionPrincipal(task({ link: { href: "tel:+51987654321", falta: null, contacto: null, destino: "+51 987 654 321" } }))).toEqual({
      kind: "ejecutar",
      href: "tel:+51987654321",
      label: "Llamar",
      destino: "+51 987 654 321",
      externo: false,
    });
    expect(accionPrincipal(task({ tipo: "whatsapp", link: { href: "https://wa.me/51987654321", falta: null, contacto: null, destino: "+51 987 654 321" } }))).toMatchObject({
      kind: "ejecutar",
      label: "Abrir WhatsApp",
      externo: true,
    });
    expect(accionPrincipal(task({ tipo: "correo", link: { href: "mailto:a@b.pe", falta: null, contacto: null, destino: "a@b.pe" } }))).toMatchObject({ kind: "ejecutar", label: "Escribir correo" });
  });
  it("sin el dato: Agregar contacto (no un botón muerto)", () => {
    expect(accionPrincipal(task({ link: { href: null, falta: "telefono", contacto: null, destino: null } }))).toEqual({
      kind: "agregar_contacto",
      href: "/portal/empresas/5#personas",
      label: "Agregar contacto",
      falta: "teléfono",
    });
  });
  it("visita: Registrar visita; con la hora pasada: ¿Fuiste?", () => {
    expect(accionPrincipal(task({ tipo: "visita" }))).toEqual({ kind: "visita", label: "Registrar visita" });
    expect(accionPrincipal(task({ tipo: "visita", fuiste: true }))).toEqual({ kind: "visita", label: "¿Fuiste?" });
  });
  it("tareas: sondeo abre lo que falta; cotización, pedido y libre se marcan", () => {
    expect(accionPrincipal(task({ tipo: "sondeo", href: "/portal/empresas/5#lugares" }))).toEqual({ kind: "abrir", href: "/portal/empresas/5#lugares", label: "Completar" });
    expect(accionPrincipal(task({ tipo: "cotizacion" }))).toEqual({ kind: "hecho", label: "Ya la envié" });
    expect(accionPrincipal(task({ tipo: "pedido" }))).toEqual({ kind: "hecho", label: "Ya lo registré" });
    expect(accionPrincipal(task({ tipo: "libre", companyId: null }))).toEqual({ kind: "hecho", label: "Hecho" });
  });
  it("estado con palabra y el intento", () => {
    expect(estadoTarea(task({ atrasada: true, diasAtraso: 3 }), NOW)).toEqual({ clase: "atrasada", texto: "Atrasada · 3 días" });
    expect(estadoTarea(task({}), NOW)).toEqual({ clase: "hoy", texto: "Hoy" });
    expect(estadoTarea(task({ estado: "hecha" }), NOW)).toEqual({ clase: "hecha", texto: "Hecha" });
    expect(intentoCorto(1)).toBeNull();
    expect(intentoCorto(2)).toBe("2.º intento");
    expect(intentoCorto(3)).toBe("3.er intento");
  });
});

describe("¿Cómo te fue?: un toque y el siguiente paso ya elegido", () => {
  it("llamar · No contestó → volver a llamar mañana; Guardar manda resultado y siguiente (dos toques)", () => {
    const como = comoTeFue(cfg, task({ intento: 2 }), NOW);
    expect(como.resultados.map((r) => r.etiqueta)).toEqual(["Contestó", "No contestó", "Número equivocado", "Pidió que llame después"]);
    const nc = como.resultados.find((r) => r.id === "no_contesto")!;
    expect(nc.intentoTexto).toBe("2.do intento de llamada sin respuesta");
    expect(nc.propuesta).toEqual({ kind: "paso", siguiente: { tipo: "llamar", fecha: "2026-11-12" }, texto: "Volver a llamar mañana" });
    const s = comoReducer(comoInicial(), { type: "resultado", r: nc });
    expect(comoPayload("na:1", s)).toEqual({ key: "na:1", resultado: "no_contesto", siguiente: { tipo: "llamar", cuando: "fecha", fecha: "2026-11-12" } });
  });

  it("el siguiente se cambia con un toque (tipo y fecha) o se deja sin agendar", () => {
    const nc = comoTeFue(cfg, task({}), NOW).resultados.find((r) => r.id === "no_contesto")!;
    let s: ComoState = comoReducer(comoInicial(), { type: "resultado", r: nc });
    s = comoReducer(s, { type: "tipo", tipo: "whatsapp" });
    s = comoReducer(s, { type: "cuando", cuando: "en3" });
    expect(comoPayload("na:1", s)?.siguiente).toEqual({ tipo: "whatsapp", cuando: "en3", fecha: null });
    s = comoReducer(s, { type: "sinSiguiente" });
    expect(comoPayload("na:1", s)?.siguiente).toBeNull();
  });

  it("Contestó: ¿Qué sigue? con visita ya elegida; Sin interés pide el motivo de un toque", () => {
    const c = comoTeFue(cfg, task({}), NOW).resultados.find((r) => r.id === "contesto")!;
    expect(c.efectivo).toBe(true);
    let s = comoReducer(comoInicial(), { type: "resultado", r: c });
    expect(s.siguiente).toEqual({ tipo: "visita", cuando: "fecha", fecha: "2026-11-13" });
    s = comoReducer(s, { type: "opcion", r: c, id: "sin_interes" });
    expect(comoPayload("na:1", s)).toBeNull();
    s = comoReducer(s, { type: "motivo", id: "precio" });
    expect(comoPayload("na:1", s)).toEqual({ key: "na:1", resultado: "contesto", sinInteres: true, motivo: "precio", siguiente: null });
    expect(parseCompletar(comoPayload("na:1", s))).not.toBeNull();
  });

  it("tras maxIntentos sin respuesta: la sugerencia (cambiar de canal o soltar), nunca automática", () => {
    const nc = comoTeFue(cfg, task({ intento: 4 }), NOW).resultados.find((r) => r.id === "no_contesto")!;
    expect(nc.sugerencia).toContain("Van 4 intentos sin respuesta");
    const ok = comoTeFue(cfg, task({ intento: 3 }), NOW).resultados.find((r) => r.id === "no_contesto")!;
    expect(ok.sugerencia).toBeNull();
  });

  it("claves y No fui: validación", () => {
    expect(actionIdOfKey("na:12")).toBe(12);
    expect(actionIdOfKey("cita:3")).toBeNull();
    expect(parseNoFui({ key: "cita:3", motivo: "cliente_cancelo", nueva: { cuando: "manana", hora: "10:00" } })).toEqual({ key: "cita:3", motivo: "cliente_cancelo", nueva: { cuando: "manana", hora: "10:00" } });
    expect(parseNoFui({ key: "<script>", motivo: "x" })).toBeNull();
  });
});
