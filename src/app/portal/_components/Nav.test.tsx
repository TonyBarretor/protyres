/**
 * Corrida R: el menú marca la sección tocada en el mismo toque (antes de que responda el servidor), aria-current sigue en
 * la página abierta hasta que cambia la dirección, y cada enlace lleva su barrita de "cargando".
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

let pathname = "/portal/hoy";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));

const { Nav, navMarks, esClicPropio } = await import("./Nav");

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
  it("marca la página abierta (aria-current y data-marcado) y cada enlace lleva su barrita (apagada)", () => {
    pathname = "/portal/hoy";
    const html = renderToStaticMarkup(<Nav match ventas encuestas datos validar />);
    const hoy = html.match(/<a [^>]*href="\/portal\/hoy"[^>]*>/)?.[0] ?? "";
    expect(hoy).toContain('aria-current="page"');
    expect(hoy).toContain("data-marcado");
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html.match(/data-marcado/g)).toHaveLength(1);
    expect(html.match(/class="pt-nav-wait"/g)?.length).toBe(10);
    expect(html).not.toContain("is-pending");
  });
});
