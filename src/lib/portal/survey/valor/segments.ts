/**
 * Corrida N — segmentos de los resultados de la encuesta de valor. Puro.
 *
 * Dimensiones (parámetro de la URL -> valores):
 *   cargo    -> id del cargo (config) o "sin_dato"
 *   flota    -> "menos10", "10-29", "30-99", "100+" (companies.unidades) o "sin_empresa"
 *   sector   -> carga / pasajeros / mixto, "sin_dato" o "sin_empresa"
 *   dpto     -> departamento de la empresa, "sin_dato" o "sin_empresa"
 *   vendedor -> id del vendedor dueño, "sin_dueno" o "sin_empresa"
 *   parte    -> parte de la compra (pregunta 7) o "sin_dato"
 *   tipo     -> tipo de cliente (corrida P: el confirmado o el sugerido, calculado una vez en loadValorDataset) o "sin_empresa"
 * Las respuestas del enlace general sin empresa cuentan en el total y salen como "sin empresa" en las dimensiones de empresa.
 * Muestra mínima: con menos de `resultados.minSegmento` respuestas completas no se muestran porcentajes ni puntajes.
 */
import { sectorLabel } from "../../ui/labels";
import { TIPOS_CLIENTE, type PortalUser, type Sector, type TipoCliente } from "../../store/types";
import { TIPO_CLIENTE_LABEL } from "../../centro/tipo-cliente";
import { opcionLabel, type ValorConfig } from "./config";
import type { ValorItem } from "./dataset";

export type SegmentDim = "cargo" | "flota" | "sector" | "dpto" | "vendedor" | "parte" | "tipo";
export const SEGMENT_DIMS: SegmentDim[] = ["cargo", "flota", "sector", "dpto", "vendedor", "parte", "tipo"];
export const SEGMENT_DIM_LABEL: Record<SegmentDim, string> = {
  cargo: "Cargo",
  flota: "Tamaño de flota",
  sector: "Sector",
  dpto: "Departamento",
  vendedor: "Vendedor",
  parte: "Parte de la compra",
  tipo: "Tipo de cliente",
};

export type Segment = Partial<Record<SegmentDim, string>>;

export const SIN_EMPRESA = "sin_empresa";
export const SIN_DATO = "sin_dato";

const FLOTA_ORDER = ["menos10", "10-29", "30-99", "100+", SIN_EMPRESA];
const FLOTA_LABEL: Record<string, string> = { menos10: "Menos de 10", "10-29": "10 a 29", "30-99": "30 a 99", "100+": "100 o más" };

export function flotaBucket(unidades: number): string {
  return unidades >= 100 ? "100+" : unidades >= 30 ? "30-99" : unidades >= 10 ? "10-29" : "menos10";
}

/** Valor de una respuesta en una dimensión. */
export function segmentValue(item: ValorItem, dim: SegmentDim): string {
  const { r, company } = item;
  switch (dim) {
    case "cargo":
      return r.answers.cargo || SIN_DATO;
    case "parte":
      return r.answers.participacion || SIN_DATO;
    case "flota":
      return company ? flotaBucket(company.unidades) : SIN_EMPRESA;
    case "sector":
      return company ? (company.sector ?? SIN_DATO) : SIN_EMPRESA;
    case "dpto":
      return company ? (company.departamento?.trim().toUpperCase() || SIN_DATO) : SIN_EMPRESA;
    case "vendedor":
      return company ? (company.ownerUserId === null ? "sin_dueno" : String(company.ownerUserId)) : SIN_EMPRESA;
    case "tipo":
      return company ? (item.tipo ?? company.tipoCliente ?? "sin_clasificar") : SIN_EMPRESA;
  }
}

export function segmentValueLabel(dim: SegmentDim, value: string, ctx: { cfg: ValorConfig; users: Pick<PortalUser, "id" | "nombre">[] }): string {
  if (value === SIN_EMPRESA) return "Sin empresa (enlace general)";
  if (value === SIN_DATO) return "Sin dato";
  switch (dim) {
    case "cargo":
      return opcionLabel("cargo", value, ctx.cfg);
    case "parte":
      return opcionLabel("participacion", value, ctx.cfg);
    case "flota":
      return FLOTA_LABEL[value] ?? value;
    case "sector":
      return sectorLabel(value as Sector);
    case "dpto":
      return value.charAt(0) + value.slice(1).toLowerCase();
    case "vendedor":
      return value === "sin_dueno" ? "Sin vendedor" : (ctx.users.find((u) => String(u.id) === value)?.nombre ?? `#${value}`);
    case "tipo":
      return TIPO_CLIENTE_LABEL[value as TipoCliente] ?? value;
  }
}

type Sp = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Segmento de los parámetros de la URL (valores vacíos o demasiado largos se ignoran). */
export function parseSegment(sp: Sp): Segment {
  const out: Segment = {};
  for (const d of SEGMENT_DIMS) {
    const v = first(sp[d])?.trim();
    if (v && v.length <= 60) out[d] = v;
  }
  return out;
}

export function segmentActive(seg: Segment): boolean {
  return SEGMENT_DIMS.some((d) => !!seg[d]);
}

export function applySegment(items: ValorItem[], seg: Segment): ValorItem[] {
  const dims = SEGMENT_DIMS.filter((d) => seg[d]);
  if (!dims.length) return items;
  return items.filter((it) => dims.every((d) => segmentValue(it, d) === seg[d]));
}

/** Query string del segmento (para enlaces a la exportación y al resumen). */
export function segmentQuery(seg: Segment, extra: Record<string, string> = {}): string {
  const p = new URLSearchParams();
  for (const d of SEGMENT_DIMS) if (seg[d]) p.set(d, seg[d]!);
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
}

export interface SegmentOption {
  value: string;
  label: string;
  /** Respuestas completas con ese valor. */
  n: number;
}

/** Valores presentes de una dimensión (con las completas de cada uno), en un orden estable. */
export function segmentOptions(items: ValorItem[], dim: SegmentDim, ctx: { cfg: ValorConfig; users: Pick<PortalUser, "id" | "nombre">[] }): SegmentOption[] {
  const counts = new Map<string, number>();
  for (const it of items) {
    const v = segmentValue(it, dim);
    counts.set(v, (counts.get(v) ?? 0) + (it.r.estado === "completa" ? 1 : 0));
  }
  const configOrder =
    dim === "cargo"
      ? ctx.cfg.preguntas.cargo.opciones.map((o) => o.id)
      : dim === "parte"
        ? ctx.cfg.preguntas.participacion.opciones.map((o) => o.id)
        : dim === "flota"
          ? FLOTA_ORDER
          : dim === "tipo"
            ? [...TIPOS_CLIENTE]
            : null;
  const rank = (v: string) => {
    if (v === SIN_DATO) return 1e6;
    if (v === SIN_EMPRESA) return 1e6 + 1;
    return configOrder ? (configOrder.indexOf(v) === -1 ? 1e5 : configOrder.indexOf(v)) : 0;
  };
  return [...counts.entries()]
    .map(([value, n]) => ({ value, n, label: segmentValueLabel(dim, value, ctx) }))
    .sort((a, b) => rank(a.value) - rank(b.value) || a.label.localeCompare(b.label, "es"));
}

/** ¿Alcanza la muestra para mostrar porcentajes y puntajes? */
export function sampleOk(n: number, cfg: ValorConfig): boolean {
  return n >= cfg.resultados.minSegmento;
}

export function insufficientText(n: number): string {
  return `muestra insuficiente (${n})`;
}
