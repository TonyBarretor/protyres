/**
 * Corrida P — avance del paso 1 (centro de compra), calculado (corrida U: etiquetas con su nombre delante):
 *   Centro de compra: por ubicar → oficina visitada → ubicado → decisor identificado.
 * Cada condición se mide por separado (el tablero cuenta cada una); la etiqueta es la más alta que se cumple:
 *  - Oficina visitada: hay una visita registrada en un lugar que NO es centro de compra.
 *  - Centro de compra ubicado: algún lugar marcado como centro de compra.
 *  - Decisor identificado: alguna persona con papel "Decide" (o marcada como decisor principal).
 * `faltan` dice qué le falta para el siguiente paso (lo usan Hoy y la ficha). Puro.
 */
import type { CentroResumen, PapelCompra, PlaceTipo } from "../store/types";

export const AVANCES = ["sin_ubicar", "oficina_visitada", "centro_ubicado", "decisor_identificado"] as const;
export type Avance = (typeof AVANCES)[number];

/**
 * Corrida U: el estado del centro de compra sin su nombre ("por ubicar", "ubicado"…), para donde ya se dice "Centro de
 * compra" al lado (encabezado del bloque de la ficha, el filtro). Antes las listas decían "Sin ubicar" en rojo y se leía
 * como "no tiene dirección"; ahora siempre va con su nombre delante (AVANCE_LABEL) y en color neutro.
 */
export const AVANCE_ESTADO: Record<Avance, string> = {
  sin_ubicar: "por ubicar",
  oficina_visitada: "oficina visitada",
  centro_ubicado: "ubicado",
  decisor_identificado: "decisor identificado",
};

/** "Centro de compra: por ubicar" → "… oficina visitada" → "… ubicado" → "… decisor identificado". */
export const AVANCE_LABEL: Record<Avance, string> = {
  sin_ubicar: `Centro de compra: ${AVANCE_ESTADO.sin_ubicar}`,
  oficina_visitada: `Centro de compra: ${AVANCE_ESTADO.oficina_visitada}`,
  centro_ubicado: `Centro de compra: ${AVANCE_ESTADO.centro_ubicado}`,
  decisor_identificado: `Centro de compra: ${AVANCE_ESTADO.decisor_identificado}`,
};

/** Etiqueta de las listas (390 px). Corrida U: la misma que AVANCE_LABEL (con "Centro de compra:" delante, que cabe). */
export const AVANCE_CORTO: Record<Avance, string> = AVANCE_LABEL;

/** Opción del filtro "Centro de compra" (el nombre ya está en la etiqueta del campo): "Por ubicar", "Ubicado"… */
export function avanceOpcion(a: Avance): string {
  const e = AVANCE_ESTADO[a];
  return e.charAt(0).toUpperCase() + e.slice(1);
}

export const PAPEL_LABEL: Record<PapelCompra, string> = {
  decide: "Decide",
  influye: "Influye",
  usa: "Usa las llantas",
  compra: "Compra",
  paga: "Paga",
};

export const LUGAR_LABEL: Record<PlaceTipo, string> = {
  oficina: "Oficina",
  patio: "Patio",
  taller: "Taller",
  base: "Base en provincia",
  otro: "Otro",
};

export type Falta = "ubicar_centro" | "identificar_decisor";

export interface AvanceInfo {
  avance: Avance;
  label: string;
  oficinaVisitada: boolean;
  centroUbicado: boolean;
  decisorIdentificado: boolean;
  /** Lo que falta, en orden (vacío: completo). */
  faltan: Falta[];
}

type ResumenLike = Pick<CentroResumen, "centros" | "oficinaVisitada" | "decisor">;

export function avanceDe(r: ResumenLike | null | undefined): AvanceInfo {
  const oficinaVisitada = !!r?.oficinaVisitada;
  const centroUbicado = (r?.centros ?? 0) > 0;
  const decisorIdentificado = !!r?.decisor;
  const avance: Avance = decisorIdentificado ? "decisor_identificado" : centroUbicado ? "centro_ubicado" : oficinaVisitada ? "oficina_visitada" : "sin_ubicar";
  const faltan: Falta[] = [];
  if (!centroUbicado) faltan.push("ubicar_centro");
  if (!decisorIdentificado) faltan.push("identificar_decisor");
  return { avance, label: AVANCE_LABEL[avance], oficinaVisitada, centroUbicado, decisorIdentificado, faltan };
}

/** Avance de muchas empresas (las que no están en `resumen`: Sin ubicar). */
export function avancesPorEmpresa(companyIds: number[], resumen: CentroResumen[]): Map<number, AvanceInfo> {
  const by = new Map(resumen.map((r) => [r.companyId, r]));
  return new Map(companyIds.map((id) => [id, avanceDe(by.get(id))]));
}

/** ¿La empresa pasa el filtro de avance? (lista vacía: todas). */
export function pasaFiltroAvance(info: AvanceInfo, filtro: readonly Avance[] | null | undefined): boolean {
  return !filtro?.length || filtro.includes(info.avance);
}

export function parseAvance(v: string | null | undefined): Avance | null {
  return (AVANCES as readonly string[]).includes(v ?? "") ? (v as Avance) : null;
}
