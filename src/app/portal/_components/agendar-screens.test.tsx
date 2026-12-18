/**
 * Corrida U (agendar) — el formulario único de agendar/reprogramar en el teléfono y la tarjeta de la tarea:
 *  - Orden fijo: (tipo) → Cuándo → Hora (siempre visible, "hora de Lima") → Nota (siempre visible, con ejemplo) → botones.
 *  - Sin "Mañana" duplicado (también con la fecha de mañana elegida en el calendario o en "No fui → nueva fecha").
 *  - Campos nativos de fecha y hora a ancho completo, 48 px y 16 px (clase pt-agf-input; la regla está en agenda-ui.css).
 *  - Tarjeta: la hora en negrita junto al día y la nota en la línea siguiente; con el teléfono en otra zona, la equivalencia.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { cuandoHoraInicial, cuandoHoraReducer, hojaInicial, hojaReducer } from "@/lib/portal/agenda/hoja";

vi.mock("../agenda/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }), usePathname: () => "/portal/agenda" }));

const { AgendarCampos } = await import("./AgendarCampos");
const { AgendarFormulario } = await import("./Agendar");
const { HoraLima, HoraLimaNota } = await import("./HoraLima");
const { TaskCard } = await import("../agenda/TaskCard");

// miércoles 17/12/2026, 15:25 de Lima
const NOW = new Date("2026-12-17T20:25:00Z");
const noop = () => undefined;
const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;
const at = (html: string, s: string) => {
  const i = html.indexOf(s);
  expect(i, `falta «${s}»`).toBeGreaterThanOrEqual(0);
  return i;
};

describe("AgendarCampos: Cuándo, Hora y Nota", () => {
  it("los chips en orden, una sola vez cada uno; Hora y Nota a la vista", () => {
    const html = renderToStaticMarkup(<AgendarCampos s={cuandoHoraInicial()} onEvent={noop} now={NOW} nota={{ value: "", onChange: noop }} />);
    expect(count(html, />Mañana</g)).toBe(1);
    expect(count(html, />Hoy</g)).toBe(1);
    const orden = ["Cuándo", ">Hoy<", ">Mañana<", ">En 3 días<", ">Próxima semana<", ">Otra fecha<", "Hora", "hora de Lima", ">En 1 hora<", ">9:00<", ">11:00<", ">15:00<", ">17:00<", ">Sin hora<", ">Otra hora<", "Nota"];
    const pos = orden.map((s) => at(html, s));
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
    expect(html).toContain('placeholder="p. ej. preguntar por el jefe de flota"');
    // "Sin hora" marcado por defecto; nada marcado en Cuándo
    expect(html).toMatch(/aria-pressed="true"[^>]*>Sin hora</);
    expect(count(html, /aria-pressed="true"/g)).toBe(1);
    // sin "Otra fecha" ni "Otra hora", no hay campos nativos de fecha u hora
    expect(html).not.toContain('type="date"');
    expect(html).not.toContain('type="time"');
  });

  it("Otra fecha con el día de mañana: marca «Mañana» y no aparece un segundo «Mañana»", () => {
    let s = cuandoHoraReducer(cuandoHoraInicial(), { type: "cuando", cuando: "fecha" });
    s = cuandoHoraReducer(s, { type: "fecha", value: "2026-12-18" });
    const html = renderToStaticMarkup(<AgendarCampos s={s} onEvent={noop} now={NOW} />);
    expect(count(html, />Mañana</g)).toBe(1);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Mañana</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>Otra fecha</);
    // el selector nativo sigue abierto, a ancho completo (clase común), con texto de 16 px (regla en el CSS)
    expect(html).toMatch(/<input[^>]*type="date"[^>]*class="pt-agf-input"|<input[^>]*class="pt-agf-input"[^>]*type="date"/);
  });

  it("hoy: las horas fijas que ya pasaron quedan deshabilitadas; Otra hora abre el selector nativo", () => {
    let s = cuandoHoraReducer(cuandoHoraInicial(), { type: "cuando", cuando: "hoy" });
    s = cuandoHoraReducer(s, { type: "horaChip", chip: "otra", now: NOW });
    const html = renderToStaticMarkup(<AgendarCampos s={s} onEvent={noop} now={NOW} />);
    expect(html).toMatch(/disabled=""[^>]*>9:00</);
    expect(html).toMatch(/disabled=""[^>]*>15:00</);
    expect(html).not.toMatch(/disabled=""[^>]*>17:00</);
    expect(html).toMatch(/<input[^>]*type="time"/);
  });

  it("con el teléfono en California: la hora elegida dice «15:00 Lima · 12:00 tu hora»", () => {
    let s = cuandoHoraReducer(cuandoHoraInicial(), { type: "cuando", cuando: "manana" });
    s = cuandoHoraReducer(s, { type: "horaChip", chip: "15:00", now: NOW });
    const html = renderToStaticMarkup(<AgendarCampos s={s} onEvent={noop} now={NOW} zona="America/Los_Angeles" />);
    expect(html).toContain("15:00 Lima · 12:00 tu hora");
    // en Lima (o antes de saber la zona, en el servidor) solo "hora de Lima"
    const lima = renderToStaticMarkup(<AgendarCampos s={s} onEvent={noop} now={NOW} zona="America/Lima" />);
    expect(lima).toContain("hora de Lima");
    expect(lima).not.toContain("tu hora");
    expect(renderToStaticMarkup(<AgendarCampos s={s} onEvent={noop} now={NOW} />)).not.toContain("tu hora");
  });

  it("«Sin nueva fecha»: un chip más, marcado, y sin la Hora", () => {
    const html = renderToStaticMarkup(<AgendarCampos s={cuandoHoraInicial(null, { ninguna: true })} onEvent={noop} now={NOW} sinFecha="Sin nueva fecha" />);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Sin nueva fecha</);
    expect(count(html, />Mañana</g)).toBe(1);
    expect(html).not.toContain("En 1 hora");
  });
});

describe("hoja Agendar (Agenda, ficha, Prospectos): un solo formulario", () => {
  it("tipo → Cuándo → Hora → Nota → botones; sin «Hora y nota (opcional)» escondido", () => {
    const s = hojaReducer(hojaInicial("llamar"), { type: "cuando", cuando: "manana" });
    const html = renderToStaticMarkup(
      <AgendarFormulario destino={{ companyId: 1, razonSocial: "ZBUSS S.A.C.", origen: "prospectos" }} s={s} dispatch={noop} now={NOW} pending={false} error={null} onEnviar={noop} onCerrar={noop} />,
    );
    expect(html).not.toContain("<details");
    expect(html).not.toContain("(opcional)");
    const pos = ["¿Qué vas a hacer?", ">Llamar", "Cuándo", "Hora", "Nota", ">Agendar<", ">Cancelar<"].map((x) => at(html, x));
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
    expect(count(html, />Mañana</g)).toBe(1);
  });

  it("visita: lugar y técnico antes de los botones", () => {
    const html = renderToStaticMarkup(
      <AgendarFormulario destino={{ companyId: 1, razonSocial: "ZBUSS S.A.C.", origen: "ficha" }} s={hojaInicial("visita")} dispatch={noop} now={NOW} pending={false} error={null} onEnviar={noop} onCerrar={noop} />,
    );
    expect(at(html, "Lugar")).toBeLessThan(at(html, ">Agendar<"));
    expect(at(html, "Nota")).toBeLessThan(at(html, "Lugar"));
  });
});

describe("CSS: campos, chips y botones del formulario con la misma altura, radio y letra", () => {
  it("48 px, 16 px y ancho completo en los campos nativos", () => {
    const css = readFileSync(path.join(__dirname, "agenda-ui.css"), "utf8");
    const rule = /\.pt-shell \.pt-agf \.pt-chip,\s*\.pt-shell \.pt-agf \.pt-agf-input,\s*\.pt-shell \.pt-agf-acts \.pt-btn\s*\{([^}]*)\}/.exec(css);
    expect(rule, "falta la regla común").not.toBeNull();
    expect(rule![1]).toMatch(/min-height:\s*48px/);
    expect(rule![1]).toMatch(/font-size:\s*16px/);
    expect(rule![1]).toMatch(/border-radius:\s*12px/);
    expect(/\.pt-shell \.pt-agf \.pt-agf-input\s*\{[^}]*width:\s*100%/.test(css)).toBe(true);
  });
});

describe("HoraLima (tarjetas)", () => {
  it("la hora en negrita; con otra zona, la equivalencia al lado", () => {
    expect(renderToStaticMarkup(<HoraLima fecha="2026-12-17" hora="15:35" />)).toBe("<b>15:35</b>");
    const html = renderToStaticMarkup(<HoraLima fecha="2026-12-17" hora="15:35" zona="America/Los_Angeles" />);
    expect(html).toContain("<b>15:35</b>");
    expect(html).toContain("Lima · 12:35 tu hora");
  });
  it("HoraLimaNota sin hora elegida y con otra zona: avisa que las horas son de Lima", () => {
    expect(renderToStaticMarkup(<HoraLimaNota fecha="2026-12-17" hora="" zona="America/Los_Angeles" />)).toContain("Tu teléfono está en otra zona");
  });
});

const task = {
  key: "na:1",
  tipo: "llamar",
  titulo: "Llamar",
  icono: "📞",
  razonSocial: "ZBUSS S.A.C.",
  companyId: 1,
  href: "/portal/empresas/1",
  nota: "Preguntar por el jefe de flota",
  hora: "15:35",
  fecha: "2026-12-18",
  dia: "Mañana",
  estado: { clase: "proxima" as const, texto: "Próxima" },
  intento: null,
  accion: { kind: "ejecutar" as const, href: "tel:+51987654321", label: "Llamar", destino: null, externo: false },
  pideResultado: true,
  fuiste: false,
  cerrada: false,
  resultado: null,
};

describe("tarjeta de la tarea: hora y nota de un vistazo", () => {
  it("«Mañana <b>15:35</b>» en la misma línea y la nota debajo", () => {
    const html = renderToStaticMarkup(<TaskCard t={task} como={null} motivosNoFui={[]} today="2026-12-17" nowIso={NOW.toISOString()} />);
    expect(html).toMatch(/<span class="pt-task-cuando">Mañana <b>15:35<\/b><\/span>/);
    expect(at(html, "pt-task-cuando")).toBeLessThan(at(html, "pt-task-nota"));
    expect(html).toContain("Preguntar por el jefe de flota");
  });

  it("si el estado ya dice el día («Hoy»), la hora va en negrita junto a él", () => {
    const html = renderToStaticMarkup(<TaskCard t={{ ...task, dia: "Hoy", fecha: "2026-12-17", estado: { clase: "hoy", texto: "Hoy" } }} como={null} motivosNoFui={[]} today="2026-12-17" nowIso={NOW.toISOString()} />);
    expect(html).toMatch(/>Hoy<\/span><span class="pt-task-cuando"><b>15:35<\/b><\/span>/);
  });

  it("Otra fecha (reprogramar): el mismo formulario, con la nota de la tarea para editarla", () => {
    const html = renderToStaticMarkup(<TaskCard t={task} como={null} motivosNoFui={[]} today="2026-12-17" nowIso={NOW.toISOString()} abierto="fecha" />);
    expect(html).toContain("pt-agf");
    expect(count(html, />Mañana</g)).toBe(1);
    expect(html).toContain('value="Preguntar por el jefe de flota"');
    const pos = ["Cuándo", "Hora", "Nota", ">Mover<", ">Cancelar<"].map((x) => at(html, x));
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
  });

  it("visita → No fui: «¿Nueva fecha?» con un solo «Mañana» y «Sin nueva fecha» marcado", () => {
    const html = renderToStaticMarkup(
      <TaskCard t={{ ...task, tipo: "visita", titulo: "Visita", accion: { kind: "visita", label: "Registrar visita" } }} como={null} motivosNoFui={[{ id: "cliente_cancelo", etiqueta: "El cliente canceló" }]} today="2026-12-17" nowIso={NOW.toISOString()} abierto="nofui" />,
    );
    expect(html).toContain("¿Nueva fecha?");
    expect(count(html, />Mañana</g)).toBe(1);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Sin nueva fecha</);
  });
});
