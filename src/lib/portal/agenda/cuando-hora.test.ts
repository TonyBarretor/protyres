/**
 * Corrida U (agendar) — el formulario único de agendar/reprogramar (Agenda, ficha, Prospectos): Cuándo (Hoy, Mañana, En 3
 * días, Próxima semana, Otra fecha: sin duplicados, el elegido se marca en el mismo chip) y Hora siempre visible (En 1
 * hora, 9:00, 11:00, 15:00, 17:00, Sin hora, Otra hora). Estado puro con el reloj inyectado.
 */
import { describe, expect, it } from "vitest";
import { atajoDay } from "./fechas";
import { addDays, limaDateKey } from "../ui/time";
import {
  ATAJOS,
  CUANDO_CHIPS,
  comoInicial,
  comoReducer,
  type ComoState,
  HORA_CHIPS,
  atajoKey,
  cuandoHoraInicial,
  cuandoHoraPayload,
  cuandoHoraReducer,
  cuandoMarcado,
  diaElegido,
  etiquetaOtraFecha,
  hojaEnviar,
  hojaInicial,
  hojaReducer,
  horaChipPasada,
  type CuandoHora,
  type CuandoHoraEvento,
} from "./hoja";

// miércoles 17 de diciembre de 2026, 15:25 de Lima
const NOW = new Date("2026-12-17T20:25:00Z");
const run = (evs: CuandoHoraEvento[], s: CuandoHora = cuandoHoraInicial()) => evs.reduce(cuandoHoraReducer, s);

describe("chips de Cuándo y Hora", () => {
  it("una sola vez cada uno, en el orden pedido", () => {
    expect(CUANDO_CHIPS.map((c) => c.etiqueta)).toEqual(["Hoy", "Mañana", "En 3 días", "Próxima semana", "Otra fecha"]);
    expect(HORA_CHIPS.map((c) => c.etiqueta)).toEqual(["En 1 hora", "9:00", "11:00", "15:00", "17:00", "Sin hora", "Otra hora"]);
    expect(new Set(CUANDO_CHIPS.map((c) => c.etiqueta)).size).toBe(CUANDO_CHIPS.length);
  });

  it("atajoKey (navegador) da el mismo día que atajoDay (servidor), toda la semana", () => {
    for (let i = 0; i < 7; i++) {
      const now = addDays(NOW, i);
      for (const a of ATAJOS) expect(atajoKey(a.id, now)).toBe(limaDateKey(atajoDay(a.id, now)));
    }
  });
});

describe("Otra fecha: el elegido se marca en el mismo chip (no aparece un segundo «Mañana»)", () => {
  it("elegir en el calendario el día de mañana marca «Mañana» y «Otra fecha» no cambia de nombre", () => {
    const s = run([{ type: "cuando", cuando: "fecha" }, { type: "fecha", value: "2026-12-18" }]);
    expect(cuandoMarcado(s, NOW)).toBe("manana");
    expect(etiquetaOtraFecha(s, NOW)).toBe("Otra fecha");
    // los chips que se ven: ninguna etiqueta repetida
    const etiquetas = CUANDO_CHIPS.map((c) => (c.id === "fecha" ? etiquetaOtraFecha(s, NOW) : c.etiqueta));
    expect(etiquetas.filter((e) => e === "Mañana")).toHaveLength(1);
    expect(cuandoHoraPayload(s)).toEqual({ cuando: "fecha", fecha: "2026-12-18" });
  });

  it("otro día cualquiera: «Otra fecha» muestra ese día y queda marcada", () => {
    const s = run([{ type: "cuando", cuando: "fecha" }, { type: "fecha", value: "2026-12-23" }]);
    expect(cuandoMarcado(s, NOW)).toBe("fecha");
    expect(etiquetaOtraFecha(s, NOW)).toMatch(/23/);
    expect(diaElegido(s, NOW)).toBe("2026-12-23");
  });

  it("un atajo marcado deja su día; sin elegir nada pide cuándo", () => {
    expect(cuandoHoraPayload(cuandoHoraInicial())).toEqual({ error: "Elige cuándo." });
    const s = run([{ type: "cuando", cuando: "en3" }]);
    expect(cuandoMarcado(s, NOW)).toBe("en3");
    expect(diaElegido(s, NOW)).toBe("2026-12-20");
    expect(cuandoHoraPayload(s)).toEqual({ cuando: "en3" });
    expect(cuandoHoraPayload(run([{ type: "cuando", cuando: "fecha" }]))).toEqual({ error: "Elige la fecha." });
  });
});

describe("Hora", () => {
  it("por defecto «Sin hora»; un chip fijo pone esa hora", () => {
    expect(cuandoHoraInicial().horaChip).toBe("sin");
    const s = run([{ type: "cuando", cuando: "manana" }, { type: "horaChip", chip: "15:00", now: NOW }]);
    expect(cuandoHoraPayload(s)).toEqual({ cuando: "manana", hora: "15:00" });
    expect(cuandoHoraPayload(cuandoHoraReducer(s, { type: "horaChip", chip: "sin", now: NOW }))).toEqual({ cuando: "manana" });
  });

  it("«En 1 hora»: hoy, a la hora de Lima dentro de 60 minutos (redondeada a 5)", () => {
    const s = run([{ type: "horaChip", chip: "en1h", now: new Date("2026-12-17T20:22:00Z") }]);
    expect(cuandoHoraPayload(s)).toEqual({ cuando: "hoy", hora: "16:25" });
    expect(s.horaChip).toBe("en1h");
    // a las 23:30 de Lima, "en 1 hora" es mañana a las 00:30
    const late = run([{ type: "horaChip", chip: "en1h", now: new Date("2026-12-18T04:30:00Z") }]);
    expect(cuandoHoraPayload(late)).toEqual({ cuando: "manana", hora: "00:30" });
  });

  it("«Otra hora» abre el selector; sin hora escrita la pide", () => {
    let s = run([{ type: "cuando", cuando: "hoy" }, { type: "horaChip", chip: "otra", now: NOW }]);
    expect(cuandoHoraPayload(s)).toEqual({ error: "Elige la hora o toca «Sin hora»." });
    s = cuandoHoraReducer(s, { type: "hora", value: "15:35" });
    expect(s.horaChip).toBe("otra");
    expect(cuandoHoraPayload(s)).toEqual({ cuando: "hoy", hora: "15:35" });
  });

  it("hoy, las horas fijas que ya pasaron no se pueden elegir; mañana sí", () => {
    const hoy = run([{ type: "cuando", cuando: "hoy" }]);
    expect(horaChipPasada("09:00", hoy, NOW)).toBe(true);
    expect(horaChipPasada("15:00", hoy, NOW)).toBe(true);
    expect(horaChipPasada("17:00", hoy, NOW)).toBe(false);
    expect(horaChipPasada("en1h", hoy, NOW)).toBe(false);
    const manana = run([{ type: "cuando", cuando: "manana" }]);
    expect(horaChipPasada("09:00", manana, NOW)).toBe(false);
  });

  it("cambiar de día después de «En 1 hora» conserva la hora como «Otra hora»", () => {
    const s = run([{ type: "horaChip", chip: "en1h", now: new Date("2026-12-17T20:22:00Z") }, { type: "cuando", cuando: "manana" }]);
    expect(s.horaChip).toBe("otra");
    expect(cuandoHoraPayload(s)).toEqual({ cuando: "manana", hora: "16:25" });
  });
});

describe("«Sin nueva fecha» / «No agendar nada»", () => {
  it("ninguna: sin payload; un chip de día lo desmarca", () => {
    let s = cuandoHoraInicial(null, { ninguna: true });
    expect(cuandoHoraPayload(s)).toBeNull();
    s = cuandoHoraReducer(s, { type: "cuando", cuando: "manana" });
    expect(s.ninguna).toBe(false);
    expect(cuandoHoraPayload(s)).toEqual({ cuando: "manana" });
    expect(cuandoHoraPayload(cuandoHoraReducer(s, { type: "ninguna" }))).toBeNull();
  });

  it("parte de lo propuesto (el siguiente paso de «¿Cómo te fue?»)", () => {
    const s = cuandoHoraInicial({ cuando: "fecha", fecha: "2026-12-18", hora: "11:00" });
    expect(cuandoMarcado(s, NOW)).toBe("manana");
    expect(s.horaChip).toBe("11:00");
  });
});

describe("«¿Cómo te fue?» → Cambiar: el mismo Cuándo y Hora", () => {
  it("la hora elegida viaja con el siguiente paso; tras «No agendar nada», un día vuelve a agendar", () => {
    let c: ComoState = { ...comoInicial(), resultado: "contesto", siguiente: { tipo: "whatsapp", cuando: "manana" } };
    c = comoReducer(c, { type: "cuando", cuando: "fecha", fecha: "2026-12-22", hora: "11:00" });
    expect(c.siguiente).toEqual({ tipo: "whatsapp", cuando: "fecha", fecha: "2026-12-22", hora: "11:00" });
    c = comoReducer(c, { type: "sinSiguiente" });
    expect(c.siguiente).toBeNull();
    c = comoReducer(c, { type: "cuando", cuando: "manana" });
    expect(c.siguiente).toEqual({ tipo: "llamar", cuando: "manana", fecha: null });
  });
});

describe("hoja Agendar: tipo, Cuándo, Hora, Nota y el botón Agendar", () => {
  it("manda el payload con lo elegido", () => {
    let s = hojaInicial("llamar");
    s = hojaReducer(s, { type: "cuando", cuando: "hoy" });
    s = hojaReducer(s, { type: "horaChip", chip: "otra", now: NOW });
    s = hojaReducer(s, { type: "hora", value: "15:35" });
    s = hojaReducer(s, { type: "nota", value: "  preguntar por el jefe de flota " });
    expect(hojaEnviar(s, { companyId: 9, origen: "prospectos" })).toEqual({ companyId: 9, tipo: "llamar", cuando: "hoy", hora: "15:35", nota: "preguntar por el jefe de flota", origen: "prospectos" });
  });

  it("sin tipo o sin cuándo: lo pide", () => {
    expect(hojaEnviar(hojaReducer(hojaInicial(), { type: "cuando", cuando: "hoy" }), { companyId: 9, origen: "ficha" })).toEqual({ error: expect.stringContaining("Elige primero") });
    expect(hojaEnviar(hojaInicial("correo"), { companyId: 9, origen: "ficha" })).toEqual({ error: "Elige cuándo." });
  });
});
