/**
 * Corrida R (arranque en frío): ninguna pantalla del portal (page.tsx, layout.tsx y todo lo que importan de forma
 * estática, incluidas sus server actions) carga al arrancar los paquetes pesados de leer o generar archivos ni los
 * clientes de servicios externos. Se cargan en el punto de uso (src/lib/lazy-modules.ts o `import()`); las rutas que
 * generan un archivo (exportar, pdf) sí pueden importarlos.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chain, importGraph, packageName, staticImports } from "./import-graph";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");
const PESADOS = ["exceljs", "@react-pdf/renderer", "unpdf", "google-auth-library", "@anthropic-ai/sdk", "sharp"];

function pantallas(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...pantallas(p));
    else if (e.name === "page.tsx" || e.name === "layout.tsx") out.push(p);
  }
  return out;
}

describe("import-graph", () => {
  it("cuenta solo lo que se ejecuta al cargar el módulo", () => {
    const src = [
      'import a from "a";',
      'import type { B } from "b";',
      'import { type C } from "c";',
      'import { type D, d } from "d";',
      'import "e.css";',
      'export * from "f";',
      'export type { G } from "g";',
      'export { h } from "h";',
      'const x = () => import("i");',
      "type J = typeof import(\"j\");",
    ].join("\n");
    expect(staticImports("x.ts", src)).toEqual(["a", "d", "e.css", "f", "h"]);
    expect(packageName("@react-pdf/renderer/lib/x")).toBe("@react-pdf/renderer");
    expect(packageName("exceljs/dist/es5")).toBe("exceljs");
  });

  it("encuentra un paquete a través de @/ y rutas relativas, con la cadena", () => {
    const g = importGraph([path.join(SRC, "lib/ingest/tabular.ts")], SRC);
    expect(g.packages.has("papaparse")).toBe(true);
    expect(chain(g, g.packages.get("papaparse")!, ROOT)).toEqual(["src/lib/ingest/tabular.ts"]);
  });
});

describe("pantallas del portal sin paquetes pesados al arrancar", () => {
  const files = pantallas(path.join(SRC, "app/portal"));
  it("hay pantallas que revisar", () => {
    expect(files.length).toBeGreaterThan(15);
  });
  for (const file of files) {
    it(path.relative(ROOT, file), () => {
      const g = importGraph([file], SRC);
      const encontrados = PESADOS.filter((p) => g.packages.has(p)).map((p) => `${p}: ${chain(g, g.packages.get(p)!, ROOT).join(" > ")}`);
      expect(encontrados).toEqual([]);
    });
  }
});
