/**
 * Corrida M (sección 12, puntos 6 y 8) — resumen de los modelos para el Tablero y /portal/modelos: flotas con modelo
 * conocido, "Modelos sin medida" (para que el área técnica complete la tabla) y cuánto acierta la medida inferida frente a
 * la que resulta del modelo. Puro (store.modelStatsData trae lo agrupado).
 */
import type { ModelStatsData } from "../store/types";

export interface ModeloSinMedida {
  marca: string | null;
  marcaKey: string | null;
  modelo: string;
  modeloKey: string;
  vehiculos: number;
  empresas: number;
}

export interface FlotaConModelo {
  companyId: number;
  razonSocial: string;
  vehiculos: number;
  conModelo: number;
}

export interface ParMedidas {
  inferida: string;
  porModelo: string;
  vehiculos: number;
}

export interface ModelStats {
  totalVehiculos: number;
  vehiculosConModelo: number;
  flotas: FlotaConModelo[];
  sinMedida: ModeloSinMedida[];
  /** Vehículos con medida inferida y medida por modelo (la comparación). */
  comparados: number;
  /** Inferida = la de equipo original. */
  aciertos: number;
  /** Inferida = una de las alternativas del modelo. */
  alternativas: number;
  /** Las diferencias más frecuentes. */
  diferencias: ParMedidas[];
}

/** Con menos de esto la comparación se muestra como "muestra pequeña" (sin porcentaje). */
export const MUESTRA_MINIMA = 20;

export function modelStats(d: ModelStatsData): ModelStats {
  const conModelo = new Map<number, number>();
  const sin = new Map<string, ModeloSinMedida & { ids: Set<number>; forms: Map<string, number> }>();
  const pares = new Map<string, ParMedidas>();
  let comparados = 0;
  let aciertos = 0;
  let alternativas = 0;
  for (const r of d.rows) {
    conModelo.set(r.companyId, (conModelo.get(r.companyId) ?? 0) + r.vehiculos);
    if (!r.medidaOe) {
      const k = `${r.marcaKey ?? ""}|${r.modeloKey}`;
      const e = sin.get(k) ?? { marca: r.marca, marcaKey: r.marcaKey, modelo: r.modelo, modeloKey: r.modeloKey, vehiculos: 0, empresas: 0, ids: new Set<number>(), forms: new Map<string, number>() };
      e.vehiculos += r.vehiculos;
      e.ids.add(r.companyId);
      e.forms.set(r.modelo, (e.forms.get(r.modelo) ?? 0) + r.vehiculos);
      sin.set(k, e);
      continue;
    }
    if (!r.medidaInferida) continue;
    comparados += r.vehiculos;
    if (r.medidaInferida === r.medidaOe) aciertos += r.vehiculos;
    else {
      if (r.alternativas.includes(r.medidaInferida)) alternativas += r.vehiculos;
      const k = `${r.medidaInferida}|${r.medidaOe}`;
      const p = pares.get(k) ?? { inferida: r.medidaInferida, porModelo: r.medidaOe, vehiculos: 0 };
      p.vehiculos += r.vehiculos;
      pares.set(k, p);
    }
  }
  return {
    totalVehiculos: d.totalVehiculos,
    vehiculosConModelo: [...conModelo.values()].reduce((a, b) => a + b, 0),
    flotas: d.flotas
      .map((f) => ({ ...f, conModelo: conModelo.get(f.companyId) ?? 0 }))
      .sort((a, b) => b.conModelo - a.conModelo || a.razonSocial.localeCompare(b.razonSocial)),
    sinMedida: [...sin.values()]
      .map(({ ids, forms, ...e }) => ({ ...e, modelo: [...forms].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0], empresas: ids.size }))
      .sort((a, b) => b.vehiculos - a.vehiculos || (a.marca ?? "").localeCompare(b.marca ?? "") || a.modelo.localeCompare(b.modelo)),
    comparados,
    aciertos,
    alternativas,
    diferencias: [...pares.values()].sort((a, b) => b.vehiculos - a.vehiculos || a.inferida.localeCompare(b.inferida) || a.porModelo.localeCompare(b.porModelo)).slice(0, 8),
  };
}
