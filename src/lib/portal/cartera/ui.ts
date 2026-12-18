/**
 * Corrida U — lo que comparten las pantallas de Reparto de cartera y la selección múltiple (puro): rutas, vuelta segura,
 * las empresas marcadas (de Prospectos `c=<id>` o de Match Venta `v=<id>:<código>`) y los criterios de la propuesta en
 * la dirección (?vendedor=&n=&dep=&sector=&flota=&tc=).
 */
import { TIPOS_CLIENTE, type TipoCliente } from "../store/types";
import { criteriosDesde, type CriteriosReparto } from "./proponer";

export const REPARTO_PATH = "/portal/reparto";
export const BLOQUE_PATH = "/portal/reparto/bloque";

type FormLike = { getAll(name: string): unknown[] };
type SP = Record<string, string | string[] | undefined>;

const all = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : []);
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** Ids de empresa de una lista de valores: "123" o "123:P0433" (Match Venta), sin repetir, en orden. */
export function idsDe(values: unknown[]): number[] {
  const out: number[] = [];
  for (const v of values) {
    if (typeof v !== "string") continue;
    const m = /^(\d{1,12})(?::[A-Za-z0-9._-]{1,30})?$/.exec(v.trim());
    if (!m) continue;
    const n = Number(m[1]);
    if (Number.isSafeInteger(n) && n > 0 && !out.includes(n)) out.push(n);
  }
  return out;
}

export function idsDeForm(f: FormLike, name: string): number[] {
  return idsDe(f.getAll(name));
}

/** Las marcadas en la dirección de la confirmación (c= de Prospectos y v= de Match Venta). */
export function idsDeSP(sp: SP): number[] {
  return idsDe([...all(sp.c), ...all(sp.v)]);
}

/** Solo rutas internas del portal como vuelta (evita redirecciones abiertas). */
export function safeRepartoBack(v: string | null | undefined, fallback = REPARTO_PATH): string {
  const s = (v ?? "").trim();
  return s.startsWith("/portal") && !s.startsWith("//") && !s.includes("\\") && s.length <= 800 ? s : fallback;
}

export interface PropuestaParams {
  vendedorId: number | null;
  criterios: CriteriosReparto;
  /** Empresas que el supervisor agregó a mano (buscador). */
  extra: number[];
  q: string;
}

export function parsePropuestaSP(sp: SP, defecto: number): PropuestaParams {
  const vendedor = Number.parseInt(one(sp.vendedor), 10);
  const n = Number.parseInt(one(sp.n), 10);
  const flota = Number.parseInt(one(sp.flota), 10);
  const tc = all(sp.tc).filter((t): t is TipoCliente => (TIPOS_CLIENTE as readonly string[]).includes(t));
  return {
    vendedorId: Number.isSafeInteger(vendedor) && vendedor > 0 ? vendedor : null,
    criterios: criteriosDesde({ cantidad: Number.isFinite(n) ? n : defecto, departamentos: all(sp.dep), sectores: all(sp.sector), flotaMin: Number.isFinite(flota) ? flota : null, tiposCliente: tc }),
    extra: idsDe(all(sp.mas)),
    q: one(sp.q).trim().slice(0, 80),
  };
}

/** La dirección de una propuesta (mismo orden de parámetros siempre). */
export function propuestaQuery(p: { vendedorId: number | null; criterios: CriteriosReparto; extra?: number[]; q?: string }): string {
  const u = new URLSearchParams();
  if (p.vendedorId) u.set("vendedor", String(p.vendedorId));
  u.set("n", String(p.criterios.cantidad));
  for (const d of p.criterios.departamentos) u.append("dep", d);
  for (const s of p.criterios.sectores) u.append("sector", s);
  if (p.criterios.flotaMin) u.set("flota", String(p.criterios.flotaMin));
  for (const t of p.criterios.tiposCliente) u.append("tc", t);
  for (const id of p.extra ?? []) u.append("mas", String(id));
  if (p.q) u.set("q", p.q);
  return `?${u.toString()}`;
}

/** "Lima · flota ≥ 20 · Flota" para el historial de repartos. */
export function criteriosTexto(c: Record<string, unknown> | null | undefined, labels: { tipo?: (t: string) => string; sector?: (s: string) => string } = {}): string {
  if (!c) return "";
  const parts: string[] = [];
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const deps = arr(c.departamentos);
  if (deps.length) parts.push(deps.map((d) => d.charAt(0) + d.slice(1).toLowerCase()).join(", "));
  const sec = arr(c.sectores);
  if (sec.length) parts.push(sec.map((s) => labels.sector?.(s) ?? s).join(", "));
  if (typeof c.flotaMin === "number" && c.flotaMin > 0) parts.push(`flota ≥ ${c.flotaMin}`);
  const tc = arr(c.tiposCliente);
  if (tc.length) parts.push(tc.map((t) => labels.tipo?.(t) ?? t).join(", "));
  return parts.join(" · ");
}
