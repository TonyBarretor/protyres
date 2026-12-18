/**
 * Corrida U, sección 5.2 — "Proponer cartera" (puro). Reglas, en este orden:
 *   1. Solo empresas SIN dueño (el reparto nunca le quita una empresa a un vendedor).
 *   2. Fuera las de baja o no habidas en SUNAT (cartera.excluirSunat; sin dato de SUNAT entran).
 *   3. Los criterios elegidos: zona (departamentos), sector, tamaño mínimo de flota y tipo de cliente.
 *   4. Orden de prioridad: porcentaje de Match Venta (las sin match después), luego el tamaño de flota y el nombre.
 *   5. Cuántas: lo pedido, sin pasar la capacidad que le queda al vendedor ni cartera.maxPorReparto.
 *   6. Con varios sectores elegidos se toman por turnos (la mejor de cada sector, luego la segunda…), para repartirlos.
 *   7. La lista sale agrupada por zona (distrito, provincia y departamento) para que las visitas queden cerca: primero la
 *      zona de la mejor empresa, y dentro de cada zona por prioridad.
 * Cada empresa lleva una línea de explicación: "Match 82 % · 166 unidades · Ate · Construcción". Nada se asigna aquí:
 * el supervisor quita, cambia o agrega y confirma (servicio.ts aplicarReparto).
 */
import type { TipoCliente } from "../store/types";
import type { CarteraConfig } from "./config";

export interface Candidata {
  companyId: number;
  razonSocial: string;
  ruc: string;
  ownerUserId: number | null;
  unidades: number;
  /** El mejor porcentaje de Match Venta de la empresa (null: no hace match con el stock prioritario). */
  matchPct: number | null;
  /** Ubicación efectiva (SUNAT si aplica; si no, MTC). */
  departamento: string | null;
  provincia: string | null;
  distrito: string | null;
  /** Sector del cliente (corrida U, parte "sector"); null = sin clasificar. */
  sector: string | null;
  /** Tipo de cliente (confirmado o sugerido). */
  tipoCliente: TipoCliente | null;
  sunat: { estado: string | null; condicion: string | null } | null;
}

export interface CriteriosReparto {
  cantidad: number;
  /** Departamentos en mayúsculas (vacío: todos). */
  departamentos: string[];
  sectores: string[];
  flotaMin: number | null;
  tiposCliente: TipoCliente[];
}

export interface PropuestaItem extends Candidata {
  /** "Ate, Lima" */
  zona: string;
  explicacion: string;
}

export interface Propuesta {
  items: PropuestaItem[];
  /** Las siguientes en prioridad (para agregar o cambiar sin buscar). */
  alternativas: PropuestaItem[];
  pedidas: number;
  /** Cuántas se pueden proponer (pedidas, capacidad y máximo por reparto). */
  tope: number;
  capacidadRestante: number;
  /** Por qué se proponen menos de las pedidas (null si no). */
  motivoTope: string | null;
  /** Cuántas quedaron fuera por cada regla. */
  descartadas: { conDueno: number; sunat: number; criterios: number };
  /** Candidatas que cumplen todo (antes del tope). */
  disponibles: number;
}

export interface ProponerOpts {
  capacidadRestante: number;
  maxPorReparto: number;
  excluirSunat: CarteraConfig["excluirSunat"];
  sectorLabel?: (id: string) => string;
  /** Cuántas alternativas se muestran (por defecto 10). */
  alternativas?: number;
}

const fold = (s: string | null | undefined) =>
  (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();

/** Como ui/match.ts titleCase (sin importar todo ese módulo). */
export function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[\s/(-])([a-záéíóúñü])/g, (_m, a: string, b: string) => a + b.toUpperCase());
}

const empiezaCon = (v: string | null, prefijos: string[]) => {
  const f = fold(v);
  return !!f && prefijos.some((p) => f.startsWith(fold(p)));
};

export function excluidaSunat(s: Candidata["sunat"], cfg: CarteraConfig["excluirSunat"]): boolean {
  return !!s && (empiezaCon(s.estado, cfg.estados) || empiezaCon(s.condicion, cfg.condiciones));
}

/** Del formulario (o de la dirección) a criterios limpios. */
export function criteriosDesde(i: { cantidad?: number; departamentos?: string[]; sectores?: string[]; flotaMin?: number | null; tiposCliente?: TipoCliente[] }): CriteriosReparto {
  const n = Number.isFinite(i.cantidad) ? Math.trunc(i.cantidad!) : 1;
  const flota = i.flotaMin !== null && i.flotaMin !== undefined && Number.isFinite(i.flotaMin) && i.flotaMin > 0 ? Math.trunc(i.flotaMin) : null;
  return {
    cantidad: Math.max(1, n),
    departamentos: [...new Set((i.departamentos ?? []).map(fold).filter(Boolean))],
    sectores: [...new Set((i.sectores ?? []).map((s) => s.trim()).filter(Boolean))],
    flotaMin: flota,
    tiposCliente: [...new Set(i.tiposCliente ?? [])],
  };
}

const zonaKey = (c: Candidata) => [fold(c.departamento), fold(c.provincia), fold(c.distrito)].join("|");

/** "Ate, Lima" (distrito y departamento) o solo el departamento. */
export function zonaLabel(c: Pick<Candidata, "departamento" | "distrito">): string {
  const dep = c.departamento ? titleCase(c.departamento) : "";
  const dist = c.distrito ? titleCase(c.distrito) : "";
  if (dist && dep) return `${dist}, ${dep}`;
  return dist || dep || "Sin zona";
}

const fmt = (n: number) => n.toLocaleString("es-PE");

export function explicacion(c: Candidata, sectorLabel?: (id: string) => string): string {
  const parts = [c.matchPct !== null ? `Match ${Math.round(c.matchPct)} %` : "Sin match con el stock", `${fmt(c.unidades)} ${c.unidades === 1 ? "unidad" : "unidades"}`];
  const lugar = c.distrito ? titleCase(c.distrito) : c.departamento ? titleCase(c.departamento) : null;
  if (lugar) parts.push(lugar);
  if (c.sector) parts.push(sectorLabel ? sectorLabel(c.sector) : c.sector);
  return parts.join(" · ");
}

/** Prioridad: Match (las sin match al final), flota, nombre. */
export function porPrioridad(a: Candidata, b: Candidata): number {
  return (b.matchPct ?? -1) - (a.matchPct ?? -1) || b.unidades - a.unidades || a.razonSocial.localeCompare(b.razonSocial, "es") || a.companyId - b.companyId;
}

function cumple(c: Candidata, k: CriteriosReparto): boolean {
  if (k.departamentos.length && !k.departamentos.includes(fold(c.departamento))) return false;
  if (k.sectores.length && !(c.sector && k.sectores.includes(c.sector))) return false;
  if (k.flotaMin !== null && c.unidades < k.flotaMin) return false;
  if (k.tiposCliente.length && !(c.tipoCliente && k.tiposCliente.includes(c.tipoCliente))) return false;
  return true;
}

/** Por turnos entre sectores: la mejor de cada uno, luego la segunda… (en el orden en que se eligieron). */
function porTurnos(sorted: Candidata[], sectores: string[], n: number): Candidata[] {
  const colas = sectores.map((s) => sorted.filter((c) => c.sector === s));
  const out: Candidata[] = [];
  for (let i = 0; out.length < n && colas.some((q) => i < q.length); i++) for (const q of colas) if (i < q.length && out.length < n) out.push(q[i]);
  return out;
}

/** Agrupa por zona: primero la zona de la mejor, dentro de cada zona por prioridad. */
export function agruparPorZona<T extends Candidata>(list: T[]): T[] {
  const orden: string[] = [];
  const by = new Map<string, T[]>();
  for (const c of [...list].sort(porPrioridad)) {
    const k = zonaKey(c);
    if (!by.has(k)) {
      by.set(k, []);
      orden.push(k);
    }
    by.get(k)!.push(c);
  }
  return orden.flatMap((k) => by.get(k)!);
}

export function proponerCartera(cands: Candidata[], k: CriteriosReparto, o: ProponerOpts): Propuesta {
  const descartadas = { conDueno: 0, sunat: 0, criterios: 0 };
  const ok: Candidata[] = [];
  const seen = new Set<number>();
  for (const c of cands) {
    if (seen.has(c.companyId)) continue;
    seen.add(c.companyId);
    if (c.ownerUserId !== null) descartadas.conDueno++;
    else if (excluidaSunat(c.sunat, o.excluirSunat)) descartadas.sunat++;
    else if (!cumple(c, k)) descartadas.criterios++;
    else ok.push(c);
  }
  ok.sort(porPrioridad);
  const capacidad = Math.max(0, o.capacidadRestante);
  const tope = Math.max(0, Math.min(k.cantidad, capacidad, o.maxPorReparto));
  const elegidas = k.sectores.length > 1 ? porTurnos(ok, k.sectores, tope) : ok.slice(0, tope);
  const elegidasIds = new Set(elegidas.map((c) => c.companyId));
  const item = (c: Candidata): PropuestaItem => ({ ...c, zona: zonaLabel(c), explicacion: explicacion(c, o.sectorLabel) });
  const items = agruparPorZona(elegidas).map(item);
  const alternativas = ok
    .filter((c) => !elegidasIds.has(c.companyId))
    .slice(0, o.alternativas ?? 10)
    .map(item);

  let motivoTope: string | null = null;
  if (capacidad === 0) motivoTope = "No le queda capacidad: sube su tope o libera empresas.";
  else if (items.length < k.cantidad) {
    if (tope === capacidad && capacidad < k.cantidad && capacidad <= o.maxPorReparto) motivoTope = `Le quedan ${capacidad} de capacidad: propongo ${Math.min(capacidad, ok.length)} de las ${k.cantidad} que pediste.`;
    else if (tope === o.maxPorReparto && o.maxPorReparto < k.cantidad) motivoTope = `Se proponen hasta ${o.maxPorReparto} empresas por reparto.`;
    else motivoTope = ok.length ? `Solo hay ${ok.length} ${ok.length === 1 ? "empresa sin dueño" : "empresas sin dueño"} con estos criterios.` : "No hay empresas sin dueño con estos criterios.";
  }
  return { items, alternativas, pedidas: k.cantidad, tope, capacidadRestante: capacidad, motivoTope, descartadas, disponibles: ok.length };
}
