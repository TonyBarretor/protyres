/**
 * Corrida N — las páginas públicas de la encuesta de valor (/encuesta/v/<token>, /encuesta/valor) y su server action no
 * pueden llamar al modelo ni a Deepgram (misma regla que src/lib/portal/auth/public-entries.test.ts para la de entrega):
 * se recorren los imports desde cada entrada.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "..", "..", "..", "..");

const ENTRIES = ["app/encuesta/v/[token]/page.tsx", "app/encuesta/valor/page.tsx", "app/encuesta/valor/_ui/actions.ts", "lib/portal/survey/valor/gate.ts"];

const FORBIDDEN: { what: string; test: (mod: string) => boolean }[] = [
  { what: "cliente del modelo (src/lib/llm)", test: (m) => m.startsWith(path.join(SRC, "lib/llm") + path.sep) },
  { what: "medidor de uso (src/lib/guard/usage.ts)", test: (m) => m === path.join(SRC, "lib/guard/usage.ts") },
  { what: "voz / Deepgram (src/lib/portal/voice)", test: (m) => m.startsWith(path.join(SRC, "lib/portal/voice") + path.sep) },
  { what: "lectura de reportes con el modelo (src/lib/portal/report)", test: (m) => m.startsWith(path.join(SRC, "lib/portal/report") + path.sep) },
  { what: "SDK de Anthropic", test: (m) => m === "@anthropic-ai/sdk" || m.startsWith("@anthropic-ai/") },
];

function resolve(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return spec.startsWith("node:") ? null : spec;
  for (const cand of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
  }
  return null;
}

const IMPORT_RE = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\sfrom\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;

function reachable(entry: string): Map<string, string> {
  const seen = new Map<string, string>([[entry, "(entrada)"]]);
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift()!;
    const src = fs.readFileSync(file, "utf8");
    for (const m of src.matchAll(IMPORT_RE)) {
      if (/^(?:import|export)\s+type\s/.test(m[0])) continue;
      const mod = resolve(file, m[1] ?? m[2]!);
      if (!mod || seen.has(mod)) continue;
      seen.set(mod, file);
      if (mod.startsWith(SRC)) queue.push(mod);
    }
  }
  return seen;
}

describe("encuesta de valor: entradas públicas sin modelo ni Deepgram", () => {
  for (const e of ENTRIES) {
    it(`${e} no alcanza el modelo, la voz ni el medidor`, () => {
      const entry = path.join(SRC, e);
      expect(fs.existsSync(entry), e).toBe(true);
      const mods = reachable(entry);
      const bad = [...mods].flatMap(([mod, by]) => FORBIDDEN.filter((f) => f.test(mod)).map((f) => `${f.what}: ${path.relative(SRC, mod)} (importado por ${path.relative(SRC, by)})`));
      expect(bad).toEqual([]);
    });
  }

  it("la mejora con JavaScript no es un <script> en línea: tras el redirect de la server action la navegación es del lado del cliente y React no lo ejecuta", () => {
    const src = fs.readFileSync(path.join(SRC, "app/encuesta/valor/_ui/Screens.tsx"), "utf8");
    expect(src).not.toMatch(/<script\b/);
    const client = fs.readFileSync(path.join(SRC, "app/encuesta/valor/_ui/CheckLimit.tsx"), "utf8");
    expect(client).toMatch(/^"use client";/);
    expect(src).toMatch(/<CheckLimit\b/);
  });

  it("las páginas no muestran datos de otras empresas: no importan la búsqueda de empresas fuera del servicio", () => {
    for (const e of ["app/encuesta/v/[token]/page.tsx", "app/encuesta/valor/page.tsx", "app/encuesta/valor/_ui/Screens.tsx"]) {
      const src = fs.readFileSync(path.join(SRC, e), "utf8");
      expect(src, e).not.toMatch(/searchCompanies|getCompanyByRuc|companyId/);
    }
  });
});
