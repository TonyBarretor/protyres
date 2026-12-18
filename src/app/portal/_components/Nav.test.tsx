/**
 * Corrida R: el menú marca la sección tocada en el mismo toque (antes de que responda el servidor), aria-current sigue en
 * la página abierta hasta que cambia la dirección, y cada enlace lleva su barrita de "cargando".
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

let pathname = "/portal/agenda";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));

const { Nav, navLinks, navMarks, esClicPropio } = await import("./Nav");

const L = [
  { href: "/portal", label: "Prospectos", match: (p: string) => p === "/portal" || p.startsWith("/portal/empresas") },
  { href: "/portal/hoy", label: "Hoy", match: (p: string) => p.startsWith("/portal/hoy") },
  { href: "/portal/tablero", label: "Tablero", match: (p: string) => p.startsWith("/portal/tablero") },
];
const marcado = (m: ReturnType<typeof navMarks>) => m.filter((x) => x.marcado).map((x) => x.href);
const actual = (m: ReturnType<typeof navMarks>) => m.filter((x) => x.actual).map((x) => x.href);

describe("navMarks", () => {
  it("sin toque: la marca es la página abierta", () => {
    const m = navMarks(L, "/portal/empresas/7", null);
    expect(marcado(m)).toEqual(["/portal"]);
    expect(actual(m)).toEqual(["/portal"]);
  });

  it("al tocar otra sección: se marca la elegida y solo ella; aria-current sigue en la abierta", () => {
    const m = navMarks(L, "/portal/hoy", { href: "/portal/tablero", desde: "/portal/hoy" });
    expect(marcado(m)).toEqual(["/portal/tablero"]);
    expect(actual(m)).toEqual(["/portal/hoy"]);
  });

  it("cuando la dirección cambia (llegó, o atrás del navegador) el toque deja de contar", () => {
    expect(marcado(navMarks(L, "/portal/tablero", { href: "/portal/tablero", desde: "/portal/hoy" }))).toEqual(["/portal/tablero"]);
    expect(marcado(navMarks(L, "/portal", { href: "/portal/tablero", desde: "/portal/hoy" }))).toEqual(["/portal"]);
  });
});

describe("esClicPropio", () => {
  const base = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
  it("un toque normal sí; abrir en otra pestaña o ventana no", () => {
    expect(esClicPropio(base)).toBe(true);
    expect(esClicPropio({ ...base, metaKey: true })).toBe(false);
    expect(esClicPropio({ ...base, ctrlKey: true })).toBe(false);
    expect(esClicPropio({ ...base, shiftKey: true })).toBe(false);
    expect(esClicPropio({ ...base, button: 1 })).toBe(false);
    expect(esClicPropio({ ...base, defaultPrevented: true })).toBe(false);
  });
});

describe("Nav", () => {
  // corrida M: "Hoy" pasó a ser "Agenda" (/portal/agenda); el resto de la prueba no cambia
  it("marca la página abierta (aria-current y data-marcado) y cada enlace lleva su barrita (apagada)", () => {
    pathname = "/portal/agenda";
    const html = renderToStaticMarkup(<Nav match ventas encuestas datos validar />);
    const hoy = html.match(/<a [^>]*href="\/portal\/agenda"[^>]*>/)?.[0] ?? "";
    expect(hoy).toContain('aria-current="page"');
    expect(hoy).toContain("data-marcado");
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html.match(/data-marcado/g)).toHaveLength(1);
    // corrida S: 11 enlaces (se sumó "Avisos", para todos)
    expect(html.match(/class="pt-nav-wait"/g)?.length).toBe(11);
    expect(html).not.toContain("is-pending");
  });
});

describe("corrida M: orden del menú por rol, barra inferior y globo de encuestas", () => {
  const labels = (p: Parameters<typeof navLinks>[0]) => navLinks(p).map((l) => l.label);
  // corrida S: "Avisos" (preferencias de cada usuario) va después de Encuestas, para todos los roles
  // corrida U: el comportamiento pedido cambia: "Reparto" (reparto de cartera) va después del Tablero, solo para admin y
  // supervisor (layout: reparto = canSeeAll); el vendedor y el técnico no lo ven, su menú no cambia
  it("Agenda primero; luego Prospectos, Match Venta, Pipeline, Ventas, Tablero, Reparto, Encuestas, Avisos y al final lo de administración", () => {
    // admin y supervisor (ven todo)
    expect(labels({ match: true, ventas: true, encuestas: true, validar: true, datos: true, reparto: true })).toEqual([
      "Agenda",
      "Prospectos",
      "Match Venta",
      "Pipeline",
      "Ventas",
      "Tablero",
      "Reparto",
      "Encuestas",
      "Avisos",
      "Subir ventas",
      "Validar",
      "Datos",
    ]);
    // vendedor (sin Datos)
    expect(labels({ match: true, ventas: true, encuestas: true, validar: true })).toEqual(["Agenda", "Prospectos", "Match Venta", "Pipeline", "Ventas", "Tablero", "Encuestas", "Avisos", "Subir ventas", "Validar"]);
    // técnico (sin Match, Ventas ni Encuestas)
    expect(labels({})).toEqual(["Agenda", "Prospectos", "Pipeline", "Tablero", "Avisos", "Subir ventas"]);
  });

  it("barra inferior del teléfono: Agenda, Prospectos, Match Venta y Pipeline; el resto en Más", () => {
    expect(navLinks({ match: true, ventas: true, encuestas: true, datos: true }).filter((l) => l.principal).map((l) => l.label)).toEqual(["Agenda", "Prospectos", "Match Venta", "Pipeline"]);
    pathname = "/portal/agenda";
    const html = renderToStaticMarkup(<Nav match ventas encuestas datos validar />);
    expect(html.match(/class="pt-nav-principal"/g)).toHaveLength(4);
    // corrida S: 7 en "Más" (se sumó "Avisos")
    expect(html.match(/class="pt-nav-extra"/g)).toHaveLength(7);
    expect(html).toMatch(/<button[^>]*class="pt-nav-mas"[^>]*>.*Más/);
  });

  it("corrida U: con Reparto (admin y supervisor), 12 enlaces y 8 en Más; en /portal/reparto el botón Más dice Reparto", () => {
    pathname = "/portal/reparto";
    const html = renderToStaticMarkup(<Nav match ventas encuestas datos validar reparto />);
    expect(html.match(/class="pt-nav-wait"/g)?.length).toBe(12);
    expect(html.match(/class="pt-nav-extra"/g)).toHaveLength(8);
    expect(html.match(/<a [^>]*href="\/portal\/reparto"[^>]*>/)?.[0] ?? "").toContain('aria-current="page"');
    const mas = html.match(/<button[^>]*class="pt-nav-mas"[^>]*>.*?<\/button>/)?.[0] ?? "";
    expect(mas).toContain(">Reparto<");
  });

  it("con la sección abierta en Más, el botón lleva su nombre y queda marcado (la sección activa siempre se ve)", () => {
    pathname = "/portal/tablero";
    const html = renderToStaticMarkup(<Nav match ventas encuestas datos validar />);
    const mas = html.match(/<button[^>]*class="pt-nav-mas"[^>]*>.*?<\/button>/)?.[0] ?? "";
    expect(mas).toContain("data-marcado");
    expect(mas).toContain(">Tablero<");
  });

  it("/portal/hoy (redirige) marca Agenda; la ficha marca Prospectos", () => {
    expect(navMarks(navLinks({}), "/portal/hoy", null).filter((m) => m.actual).map((m) => m.href)).toEqual(["/portal/agenda"]);
    expect(navMarks(navLinks({}), "/portal/empresas/9", null).filter((m) => m.actual).map((m) => m.href)).toEqual(["/portal"]);
  });

  it("globo con las respuestas de encuesta sin ver junto a Encuestas (sin respuestas: sin globo)", () => {
    pathname = "/portal/agenda";
    const con = renderToStaticMarkup(<Nav encuestas encuestasSinVer={3} />);
    expect(con).toMatch(/href="\/portal\/encuestas"[^>]*>.*?<span class="pt-nav-globo" aria-label="3 respuestas nuevas">3<\/span>/);
    expect(renderToStaticMarkup(<Nav encuestas />)).not.toContain("pt-nav-globo");
  });
});
