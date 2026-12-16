/**
 * Corrida R, punto 3 — presupuesto de consultas por sección, contra Postgres (`npm run test:pg`).
 *
 * Cada sección del portal se "pinta" (layout + página, recorridos como el render del servidor: render-server.ts) con la
 * sesión de un usuario real de la base de prueba y se cuentan las consultas que salen (request-perf.ts). Lo de fuera de un
 * <Suspense> es el contenido principal: no puede pasar de su presupuesto de consultas ni de PRESUPUESTO_SERIE consultas
 * en serie (cada una paga un viaje de ida y vuelta a la base). Lo de dentro de un Suspense llega después y tiene su tope
 * aparte (`total`).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { newPerfRecorder, runWithPerf, serialChain, type PerfRecorder } from "../lib/perf/request-perf";
import { sessionTtlMs } from "../lib/portal/auth/access";
import { sha256 } from "../lib/portal/auth/tokens";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { PortalUser } from "../lib/portal/store/types";
import { __setPortalStoreForTests } from "../lib/portal/store";
import { __setStoreForTests } from "../lib/store";
import { PgStore } from "../lib/store/pg-store";
import { resolveTree } from "./render-server";
import { seedPresupuesto } from "./seed-presupuesto";
import { testDbUrl, truncateAll } from "./harness";

// ── lo que Next pone por petición: cookies/cabeceras, y la memoria de React `cache` (una por petición) ──
const request = new AsyncLocalStorage<{ cookie: string; memo: Map<unknown, Map<string, unknown>> }>();

vi.mock("react", async (orig) => {
  const real = await orig<typeof import("react")>();
  return {
    ...real,
    cache: <A extends unknown[], R>(fn: (...a: A) => R) =>
      (...args: A): R => {
        const req = request.getStore();
        if (!req) return fn(...args);
        let m = req.memo.get(fn);
        if (!m) req.memo.set(fn, (m = new Map()));
        const key = JSON.stringify(args);
        if (!m.has(key)) m.set(key, fn(...args));
        return m.get(key) as R;
      },
  };
});
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (n === "portal_session" ? { name: n, value: request.getStore()?.cookie } : undefined), getAll: () => [] }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  usePathname: () => "/portal",
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined, prefetch: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/font/google", () => ({ Inter: () => ({ variable: "f-inter" }), Space_Grotesk: () => ({ variable: "f-space" }) }));
vi.mock("next/server", async (orig) => ({ ...(await orig<object>()), after: () => undefined }));

/** Tope de consultas en serie para pintar el contenido principal (la meta de la corrida R). */
export const PRESUPUESTO_SERIE = 6;

interface Medicion {
  principal: number;
  principalSerie: number;
  total: number;
  serie: number;
  errores: unknown[];
  rec: PerfRecorder;
}

let store: PgPortalStore;
let prices: PgStore;
let vendedor: PortalUser;
let admin: PortalUser;
let empresaId: number;
const cookies = new Map<number, string>();

async function pintar(user: PortalUser, page: (p: { params: Promise<Record<string, string>>; searchParams: Promise<Record<string, string>> }) => unknown, params: Record<string, string> = {}, searchParams: Record<string, string> = {}): Promise<Medicion> {
  const { default: Layout } = await import("../app/portal/layout");
  const rec = newPerfRecorder("prueba");
  const out = await request.run({ cookie: cookies.get(user.id)!, memo: new Map() }, () =>
    runWithPerf(rec, async () => {
      const props = { params: Promise.resolve(params), searchParams: Promise.resolve(searchParams) };
      // como Next: el layout y la página se pintan a la vez
      return resolveTree(createElement(Layout as (p: { children: ReactNode }) => ReactNode, null, createElement(page as unknown as (p: object) => ReactNode, props)));
    }),
  );
  const principal = rec.queries.filter((q) => !q.bloque);
  return { principal: principal.length, principalSerie: serialChain(principal), total: rec.queries.length, serie: serialChain(rec.queries), errores: out.errors, rec };
}

function detalle(m: Medicion): string {
  return m.rec.queries.map((q) => `  +${Math.round(q.start - m.rec.t0)}ms ${q.bloque ? `[${q.bloque}] ` : ""}${q.sql}`).join("\n");
}

beforeAll(async () => {
  await truncateAll(testDbUrl());
  store = PgPortalStore.connect(testDbUrl());
  __setPortalStoreForTests(store);
  // el store del bot (consumo del tablero, resumen de precios de Datos) también contra la base de prueba
  prices = await PgStore.connect(testDbUrl());
  __setStoreForTests(prices);
  const s = await seedPresupuesto(store);
  vendedor = s.vendedor;
  admin = s.admin;
  empresaId = s.empresaId;
  for (const u of [vendedor, admin]) {
    const cookie = `cookie-${u.id}-${"x".repeat(20)}`;
    // vigente por el plazo completo: la renovación (a lo más una vez por hora) no entra en la medición
    await store.createSession({ id: sha256(cookie), userId: u.id, expiresAt: new Date(Date.now() + sessionTtlMs()) });
    cookies.set(u.id, cookie);
  }
});
afterAll(async () => {
  __setPortalStoreForTests(null);
  __setStoreForTests(null);
  await store?.close();
  await prices?.close();
});

/** Sección, a quién se le pinta y su presupuesto (contenido principal: consultas; todo: consultas). */
const SECCIONES: { nombre: string; ruta: () => Promise<{ default: unknown }>; quien: "vendedor" | "admin"; principal: number; total: number; params?: () => Record<string, string>; searchParams?: Record<string, string> }[] = [
  // corrida R (secciones del vendedor): lo medido + un margen chico
  { nombre: "Prospectos", ruta: () => import("../app/portal/page"), quien: "vendedor", principal: 9, total: 11 },
  // corrida M: Hoy pasó a ser la Agenda (/portal/hoy redirige)
  { nombre: "Agenda", ruta: () => import("../app/portal/agenda/page"), quien: "vendedor", principal: 14, total: 22 },
  { nombre: "Agenda sugerencias", ruta: () => import("../app/portal/agenda/page"), quien: "vendedor", principal: 12, total: 22, searchParams: { tab: "sugerencias" } },
  { nombre: "Pipeline", ruta: () => import("../app/portal/pipeline/page"), quien: "vendedor", principal: 7, total: 8 },
  { nombre: "Match Venta", ruta: () => import("../app/portal/match/page"), quien: "vendedor", principal: 10, total: 11 },
  { nombre: "Match Venta por empresa", ruta: () => import("../app/portal/match/page"), quien: "vendedor", principal: 11, total: 12, searchParams: { vista: "empresas" } },
  { nombre: "Match Venta producto", ruta: () => import("../app/portal/match/page"), quien: "vendedor", principal: 11, total: 12, searchParams: { p: "P9001" } },
  // gestión (corrida R): medido con seedGestion (30 clientes con ventas reales, 3 contactos cada uno, encuesta de valor),
  // primera vista (caché con versión vacía); presupuesto = lo medido + 2 (principal) / + 3 (total)
  // corrida M: +7 en bloques (Suspense), no en el contenido principal: "Contactos y visitas" lee tareas, citas, actividades,
  // oportunidades, empresas con dueño y órdenes en UNA tanda (1 en serie); el avance de Match lee los contactos de Match
  // junto con productos y visitas (sin vuelta nueva)
  // corrida M (integración): +1 más al juntar los tres bloques nuevos del Tablero (contactos, atención del vendedor y
  // modelos de vehículo, cada uno en su Suspense): 31 medido; el contenido principal no cambia
  // corrida S: +1 del bloque "Recordatorios" (en su Suspense): lee los envíos y, si nunca hubo uno, nada más; 32 medido
  { nombre: "Tablero", ruta: () => import("../app/portal/tablero/page"), quien: "admin", principal: 9, total: 32 },
  { nombre: "Tablero centro", ruta: () => import("../app/portal/tablero/centro/page"), quien: "admin", principal: 14, total: 15 },
  { nombre: "Ventas", ruta: () => import("../app/portal/ventas/lista/page"), quien: "admin", principal: 9, total: 10 },
  { nombre: "Encuestas", ruta: () => import("../app/portal/encuestas/page"), quien: "admin", principal: 10, total: 11 },
  { nombre: "Datos", ruta: () => import("../app/portal/datos/page"), quien: "admin", principal: 16, total: 17 },
  { nombre: "Ventas por cliente", ruta: () => import("../app/portal/ventas/lista/page"), quien: "admin", principal: 8, total: 9, searchParams: { vista: "clientes" } },
  { nombre: "Subir ventas", ruta: () => import("../app/portal/ventas/page"), quien: "admin", principal: 8, total: 9 },
  { nombre: "Encuestas resultados", ruta: () => import("../app/portal/encuestas/page"), quien: "admin", principal: 9, total: 10, searchParams: { tab: "resultados" } },
  { nombre: "Encuestas entrega", ruta: () => import("../app/portal/encuestas/page"), quien: "admin", principal: 5, total: 6, searchParams: { tab: "entrega" } },
  { nombre: "Encuestas (vendedor)", ruta: () => import("../app/portal/encuestas/page"), quien: "vendedor", principal: 10, total: 11 },
  { nombre: "Resumen de encuestas", ruta: () => import("../app/portal/encuestas/resumen/page"), quien: "admin", principal: 9, total: 10 },
  // corrida M: +6 del bloque "Contactos y visitas" (una tanda, en un Suspense)
  { nombre: "Tablero (vendedor)", ruta: () => import("../app/portal/tablero/page"), quien: "vendedor", principal: 9, total: 17 },
  { nombre: "Sondeo: preguntas", ruta: () => import("../app/portal/sondeo/preguntas/page"), quien: "admin", principal: 5, total: 6 },
  { nombre: "Validar ranking", ruta: () => import("../app/portal/validar-ranking/page"), quien: "vendedor", principal: 11, total: 12 },
  // corrida M: 37 medido al juntar todo, sin consultas nuevas en serie (≤ 6): "Próximo paso" lee las tareas y citas
  // pendientes de la empresa (2, en paralelo), el bloque de encuestas su firma vigente y las de valor completas (2, en su
  // Suspense) y el padrón con modelos va en la primera ronda (+1)
  { nombre: "Ficha de empresa", ruta: () => import("../app/portal/empresas/[id]/page"), quien: "vendedor", principal: 20, total: 37, params: () => ({ id: String(empresaId) }) },
];

describe("corrida R — presupuesto de consultas por sección", () => {
  for (const s of SECCIONES) {
    it(`${s.nombre}: contenido principal en ≤ ${PRESUPUESTO_SERIE} consultas en serie y ≤ ${s.principal} consultas`, async () => {
      const page = (await s.ruta()).default as Parameters<typeof pintar>[1];
      const m = await pintar(s.quien === "admin" ? admin : vendedor, page, s.params?.() ?? {}, s.searchParams ?? {});
      console.log(`[presupuesto] ${s.nombre}: principal ${m.principal} (${m.principalSerie} en serie) · total ${m.total} (${m.serie} en serie)`);
      expect(m.errores.map((e) => (e instanceof Error ? e.message : String(e)))).toEqual([]);
      expect(m.principalSerie, `${s.nombre}: consultas en serie del contenido principal\n${detalle(m)}`).toBeLessThanOrEqual(PRESUPUESTO_SERIE);
      expect(m.principal, `${s.nombre}: consultas del contenido principal\n${detalle(m)}`).toBeLessThanOrEqual(s.principal);
      expect(m.total, `${s.nombre}: consultas en total\n${detalle(m)}`).toBeLessThanOrEqual(s.total);
    });
  }

  // corrida M: la carga de la Agenda (agenda/load.ts), sin la página (la pinta otra parte de la corrida): sus consultas,
  // más la sesión y el usuario que pagará la página (2 en serie), caben en PRESUPUESTO_SERIE
  it(`Agenda (loadAgenda): ≤ ${PRESUPUESTO_SERIE - 2} consultas en serie y ≤ 12 consultas, con datos`, async () => {
    const { loadAgenda } = await import("../lib/portal/agenda/load");
    const rec = newPerfRecorder("prueba");
    const data = await runWithPerf(rec, () => loadAgenda(store, vendedor));
    const serie = serialChain(rec.queries);
    console.log(`[presupuesto] Agenda (carga): ${rec.queries.length} consultas (${serie} en serie)`);
    const det = rec.queries.map((q) => `  +${Math.round(q.start - rec.t0)}ms ${q.sql}`).join("\n");
    expect(serie, `Agenda: consultas en serie\n${det}`).toBeLessThanOrEqual(PRESUPUESTO_SERIE - 2);
    expect(rec.queries.length, `Agenda: consultas\n${det}`).toBeLessThanOrEqual(12);
    // recorre sus caminos con datos: pasos de hoy, atrasados, de la semana, hechos y próximas acciones de antes
    expect(data.counts.hoy).toBeGreaterThan(0);
    expect(data.counts.atrasadas).toBeGreaterThan(0);
    expect(data.counts.semana).toBeGreaterThan(0);
    expect(data.counts.hechas).toBe(1);
    expect(data.hoy.grupos.length).toBeGreaterThan(0);
  });

  it("Datos: la segunda vista no vuelve a contar el padrón, SUNAT ni la tabla de precios (caché con versión)", async () => {
    const { default: page } = await import("../app/portal/datos/page");
    await pintar(admin, page as Parameters<typeof pintar>[1]);
    const m = await pintar(admin, page as Parameters<typeof pintar>[1]);
    expect(m.errores).toEqual([]);
    const pesadas = m.rec.queries.filter((q) => /from sunat_locales|from prices group by|count\(\*\) from fleet_vehicles/.test(q.sql));
    expect(pesadas.map((q) => q.sql)).toEqual([]);
    expect(m.rec.queries.filter((q) => /^select current_database\(\)/.test(q.sql)).length).toBe(2);
  });

  it("Tablero: la lista de usuarios se lee una sola vez por vista", async () => {
    const { default: page } = await import("../app/portal/tablero/page");
    const m = await pintar(admin, page as Parameters<typeof pintar>[1]);
    expect(m.rec.queries.filter((q) => /^select \* from users order by id/.test(q.sql)).length).toBe(1);
  });

  it("la sesión cuesta una sola consulta y no se repite entre el layout y la página", async () => {
    const { default: page } = await import("../app/portal/pipeline/page");
    const m = await pintar(vendedor, page as Parameters<typeof pintar>[1]);
    const sesion = m.rec.queries.filter((q) => /s\.id as s_id|from portal_sessions/.test(q.sql));
    expect(sesion.length).toBe(1);
    expect(m.rec.queries.filter((q) => /^select \* from users where id/.test(q.sql)).length).toBe(0);
  });
});
