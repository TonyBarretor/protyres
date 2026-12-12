/**
 * Corrida R — `npm run perf:portal -- --url <dirección> [--vueltas 5] [--empresa <id>] [--secciones /portal,/portal/hoy]
 * [--salida archivo.json]`. Mide cada sección del portal contra una dirección dada (vista previa, local o producción): solo
 * peticiones GET, nada se escribe.
 *
 * La sesión: la cookie `portal_session` sale de PERF_COOKIE (el valor de la cookie de una sesión de prueba) o, si no está,
 * de PORTAL_PERF_TOKEN (la sesión de medición de solo lectura, ver src/lib/portal/auth/perf-session.ts). Si la vista
 * previa está protegida por Vercel: VERCEL_OIDC_TOKEN (el de `vercel env pull --environment development`, alcanza para las
 * vistas previas del mismo proyecto) o PERF_BYPASS (el secreto de "Protection Bypass for Automation").
 *
 * Por sección y por vuelta, dos mediciones:
 *  - carga completa del documento (lo que pasa al abrir el enlace): primer byte (la estructura o el esqueleto ya puede
 *    pintarse) y fin (el contenido completo),
 *  - navegación dentro del portal (petición RSC, lo que hace un toque en el menú): primer byte y fin.
 * La primera vuelta va aparte ("frío": la primera visita de cada sección tras desplegar o tras un rato sin uso); el resto
 * son "caliente": mediana y percentil 95. La región de la función sale de la cabecera x-vercel-id.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";

const DEFAULT_SECCIONES = ["/portal", "/portal/match", "/portal/pipeline", "/portal/agenda", "/portal/tablero", "/portal/tablero/centro", "/portal/ventas/lista", "/portal/encuestas", "/portal/datos"];

interface Medida {
  ttfb: number;
  total: number;
  bytes: number;
  status: number;
  region: string | null;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

export function percentil(xs: number[], p: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[i];
}

async function medir(url: string, headers: Record<string, string>): Promise<Medida> {
  const t0 = performance.now();
  const res = await fetch(url, { headers, redirect: "manual" });
  let ttfb = NaN;
  let bytes = 0;
  const reader = res.body?.getReader();
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (Number.isNaN(ttfb)) ttfb = performance.now() - t0;
      if (done) break;
      bytes += value.byteLength;
    }
  }
  const total = performance.now() - t0;
  const id = res.headers.get("x-vercel-id");
  return { ttfb: Number.isNaN(ttfb) ? total : ttfb, total, bytes, status: res.status, region: id ? (id.split("::").at(-2) ?? null) : null };
}

/** Árbol de la página de origen (Prospectos) y el `_rsc` que Next exige para esas cabeceras (si no, redirige). */
const STATE_TREE = encodeURIComponent(JSON.stringify(["", { children: ["portal", { children: ["__PAGE__", {}] }] }, null, null]));
export function rscParam(stateTree: string): string {
  return createHash("sha256").update(["0", "0", stateTree, "0"].join(",")).digest().subarray(0, 12).toString("base64url");
}

const ms = (n: number) => (Number.isFinite(n) ? `${Math.round(n)}` : "—");

async function main() {
  const base = (arg("url") ?? process.env.PERF_URL ?? "").replace(/\/$/, "");
  if (!base) throw new Error("falta --url (p. ej. https://protyres-xxxx.vercel.app o http://localhost:3000)");
  const cookie = process.env.PERF_COOKIE ?? process.env.PORTAL_PERF_TOKEN;
  if (!cookie) throw new Error("falta la sesión: PERF_COOKIE (cookie de una sesión de prueba) o PORTAL_PERF_TOKEN (sesión de medición)");
  const vueltas = Math.max(2, Number(arg("vueltas") ?? 6));
  const secciones = (arg("secciones")?.split(",") ?? DEFAULT_SECCIONES).concat(arg("empresa") ? [`/portal/empresas/${arg("empresa")}`] : []);
  const comunes: Record<string, string> = { cookie: `portal_session=${cookie}`, "user-agent": "protyres-perf/1" };
  if (process.env.PERF_BYPASS) comunes["x-vercel-protection-bypass"] = process.env.PERF_BYPASS;
  // vista previa protegida: el token OIDC de desarrollo del proyecto enlazado (`vercel env pull`), nunca impreso
  if (process.env.VERCEL_OIDC_TOKEN) comunes["x-vercel-trusted-oidc-idp-token"] = process.env.VERCEL_OIDC_TOKEN;

  const filas: { seccion: string; frioDoc: Medida; frioNav: Medida; doc: Medida[]; nav: Medida[] }[] = [];
  for (const s of secciones) filas.push({ seccion: s, frioDoc: null as unknown as Medida, frioNav: null as unknown as Medida, doc: [], nav: [] });
  // vuelta a vuelta por todas las secciones (como un usuario que navega), no 6 seguidas de la misma
  for (let v = 0; v < vueltas; v++) {
    for (const f of filas) {
      const doc = await medir(`${base}${f.seccion}`, { ...comunes, accept: "text/html" });
      const nav = await medir(`${base}${f.seccion}${f.seccion.includes("?") ? "&" : "?"}_rsc=${rscParam(STATE_TREE)}`, { ...comunes, rsc: "1", accept: "*/*", "next-router-state-tree": STATE_TREE });
      if (nav.status >= 300) console.error(`${f.seccion}: navegación HTTP ${nav.status}`);
      if (doc.status >= 300) console.error(`${f.seccion}: HTTP ${doc.status} (¿sesión inválida o protección de Vercel?)`);
      if (v === 0) {
        f.frioDoc = doc;
        f.frioNav = nav;
      } else {
        f.doc.push(doc);
        f.nav.push(nav);
      }
    }
  }
  const region = filas.find((f) => f.frioDoc.region)?.frioDoc.region ?? "local";
  console.log(`\nperf:portal ${base} · función en ${region} · ${vueltas - 1} vueltas en caliente (ms)\n`);
  const head = ["sección", "frío doc 1er byte", "frío doc fin", "frío nav fin", "doc 1er byte p50", "doc fin p50", "doc fin p95", "nav 1er byte p50", "nav fin p50", "nav fin p95", "KB doc", "KB nav"];
  const rows = filas.map((f) => [
    f.seccion,
    ms(f.frioDoc.ttfb),
    ms(f.frioDoc.total),
    ms(f.frioNav.total),
    ms(percentil(f.doc.map((m) => m.ttfb), 50)),
    ms(percentil(f.doc.map((m) => m.total), 50)),
    ms(percentil(f.doc.map((m) => m.total), 95)),
    ms(percentil(f.nav.map((m) => m.ttfb), 50)),
    ms(percentil(f.nav.map((m) => m.total), 50)),
    ms(percentil(f.nav.map((m) => m.total), 95)),
    (percentil(f.doc.map((m) => m.bytes), 50) / 1024).toFixed(0),
    (percentil(f.nav.map((m) => m.bytes), 50) / 1024).toFixed(0),
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (r: string[]) => r.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join("  ");
  console.log(line(head));
  for (const r of rows) console.log(line(r));
  const out = arg("salida");
  if (out) fs.writeFileSync(out, JSON.stringify({ base, region, vueltas, filas }, null, 1));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
