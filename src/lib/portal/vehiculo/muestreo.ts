/**
 * Corrida M (sección 12, puntos 2, 3 y 7) — muestreo de la flota para conocer sus modelos sin consultar placa por placa.
 * Puro.
 *
 *  - Grupos: marca + clase + año de fabricación + ejes. Una placa representativa por grupo basta: lo que se encuentre se
 *    aplica a todo el grupo como "modelo probable del grupo".
 *  - Plan: de los grupos sin consultar, del más grande al más chico, hasta cubrir la meta (80 %) de la flota contando lo que
 *    ya tiene modelo: "con 9 consultas cubres el 87% de la flota de ZBUSS".
 *  - Resumen por (marca, clase) para la tabla "Flota por marca": el modelo del grupo o "varios", y el indicador
 *    "Modelos conocidos: 62% de la flota".
 */
import { groupFleet, type FleetAggRow } from "../store/shared";
import type { FleetGroup, FleetModelVehicle } from "../store/types";
import { medidaEfectiva, modeloKey } from "./keys";

export const META_COBERTURA = 0.8;

export interface GrupoFlota {
  /** marca|clase|año|ejes (para el formulario: identifica el grupo sin depender del orden). */
  key: string;
  marca: string | null;
  clase: string | null;
  anio: number | null;
  ejes: number | null;
  unidades: number;
  placas: string[];
  /** Vehículos con algún modelo (confirmado o probable). */
  conModelo: number;
  /** Vehículos con el modelo confirmado (consultado, de la lista del cliente o dictado de esa placa). */
  confirmados: number;
  /** El modelo del grupo: el confirmado más frecuente; si no hay, el probable más frecuente. */
  modelo: string | null;
  /** Cuántos modelos distintos hay en el grupo. */
  modelosDistintos: number;
  /** Placa a consultar: la primera (por placa) sin modelo confirmado; null si ya hay uno confirmado. */
  placaSugerida: string | null;
  /** Medida inferida más frecuente y la que da la tabla de modelos (si el modelo del grupo la tiene). */
  medidaInferida: string | null;
  medidaModelo: string | null;
}

export const grupoKey = (v: Pick<FleetModelVehicle, "marca" | "clase" | "anio" | "ejes">): string => [v.marca ?? "", v.clase ?? "", v.anio ?? "", v.ejes ?? ""].join("|");

function masFrecuente(values: (string | null)[]): string | null {
  const n = new Map<string, number>();
  for (const v of values) if (v) n.set(v, (n.get(v) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}

/** Grupos de la flota, del más grande al más chico (luego marca, clase, año y ejes). */
export function agruparFlota(vehicles: FleetModelVehicle[]): GrupoFlota[] {
  const by = new Map<string, FleetModelVehicle[]>();
  for (const v of vehicles) {
    const k = grupoKey(v);
    const list = by.get(k);
    if (list) list.push(v);
    else by.set(k, [v]);
  }
  const out: GrupoFlota[] = [];
  for (const [key, list] of by) {
    const sorted = [...list].sort((a, b) => a.placa.localeCompare(b.placa));
    const confirmed = sorted.filter((v) => v.modelo && !v.modelo.probable);
    const withModel = sorted.filter((v) => v.modelo);
    const modelo = masFrecuente(confirmed.map((v) => v.modelo!.modelo)) ?? masFrecuente(withModel.map((v) => v.modelo!.modelo));
    const conMismoModelo = modelo ? withModel.find((v) => modeloKey(v.modelo!.modelo) === modeloKey(modelo)) : undefined;
    const f = sorted[0];
    out.push({
      key,
      marca: f.marca,
      clase: f.clase,
      anio: f.anio,
      ejes: f.ejes,
      unidades: sorted.length,
      placas: sorted.map((v) => v.placa),
      conModelo: withModel.length,
      confirmados: confirmed.length,
      modelo,
      modelosDistintos: new Set(withModel.map((v) => modeloKey(v.modelo!.modelo))).size,
      placaSugerida: confirmed.length ? null : (sorted.find((v) => !v.modelo)?.placa ?? sorted[0].placa),
      medidaInferida: masFrecuente(sorted.map((v) => v.medidaInferida)),
      medidaModelo: conMismoModelo?.medidaModelo ?? null,
    });
  }
  return out.sort(
    (a, b) =>
      b.unidades - a.unidades ||
      (a.marca ?? "").localeCompare(b.marca ?? "") ||
      (a.clase ?? "").localeCompare(b.clase ?? "") ||
      (a.anio ?? 0) - (b.anio ?? 0) ||
      (a.ejes ?? 0) - (b.ejes ?? 0),
  );
}

export interface PlanMuestreo {
  total: number;
  /** Vehículos con algún modelo hoy. */
  conocidos: number;
  /** 0..1 */
  coberturaActual: number;
  /** Grupos a consultar (del más grande al más chico) para llegar a la meta. */
  consultas: GrupoFlota[];
  /** 0..1 tras esas consultas. */
  coberturaPlan: number;
  /** Todos los grupos sin consultar (sin modelo confirmado), del más grande al más chico. */
  pendientes: GrupoFlota[];
}

export function planMuestreo(grupos: GrupoFlota[], meta = META_COBERTURA): PlanMuestreo {
  const total = grupos.reduce((n, g) => n + g.unidades, 0);
  const conocidos = grupos.reduce((n, g) => n + g.conModelo, 0);
  const pendientes = grupos.filter((g) => g.confirmados === 0);
  const consultas: GrupoFlota[] = [];
  let cubiertos = conocidos;
  for (const g of pendientes) {
    if (total && cubiertos / total >= meta) break;
    const suma = g.unidades - g.conModelo;
    if (suma <= 0) continue;
    consultas.push(g);
    cubiertos += suma;
  }
  return { total, conocidos, coberturaActual: total ? conocidos / total : 0, consultas, coberturaPlan: total ? cubiertos / total : 0, pendientes };
}

export const pct = (x: number): string => `${Math.round(x * 100)}%`;

/** "Con 9 consultas cubres el 87% de la flota de ZBUSS." (o lo que ya se sabe si no hace falta ninguna). */
export function planTexto(p: PlanMuestreo, nombre: string): string {
  const empresa = nombre.replace(/\.+$/, "");
  if (!p.total) return `${empresa} no tiene vehículos en el padrón.`;
  if (!p.consultas.length) return `Ya conoces el modelo del ${pct(p.coberturaActual)} de la flota de ${empresa}.`;
  const n = p.consultas.length;
  return `Con ${n} consulta${n === 1 ? "" : "s"} cubres el ${pct(p.coberturaPlan)} de la flota de ${empresa}.`;
}

/**
 * Modelo de un conjunto de vehículos para la tabla: el único ("B12R"; si no todos lo tienen, "B12R (9 de 27)"), "varios" o
 * null (ninguno conocido).
 */
export function modeloDeConjunto(vehicles: Pick<FleetModelVehicle, "modelo">[]): string | null {
  const forms = new Map<string, string>();
  let con = 0;
  for (const v of vehicles) {
    if (!v.modelo) continue;
    con++;
    forms.set(modeloKey(v.modelo.modelo), forms.get(modeloKey(v.modelo.modelo)) ?? v.modelo.modelo);
  }
  if (!forms.size) return null;
  if (forms.size > 1) return "varios";
  const m = [...forms.values()][0];
  return con < vehicles.length ? `${m} (${con} de ${vehicles.length})` : m;
}

/** Columna Modelo por (marca, clase) y por marca: clave `marca|clase` y `marca`. */
export function modelosPorFila(vehicles: FleetModelVehicle[]): Map<string, string | null> {
  const by = new Map<string, FleetModelVehicle[]>();
  const push = (k: string, v: FleetModelVehicle) => {
    const list = by.get(k);
    if (list) list.push(v);
    else by.set(k, [v]);
  };
  for (const v of vehicles) {
    const marca = v.marca ?? "Sin marca";
    push(marca, v);
    push(`${marca}|${v.clase ?? ""}`, v);
  }
  return new Map([...by].map(([k, list]) => [k, modeloDeConjunto(list)]));
}

/**
 * Corrida M: los grupos (marca, clase) de "Flota por marca" a partir del padrón con modelos, con la medida que vale
 * (medidaEfectiva). Da lo mismo que store.fleetByBrand (la prueba de paridad lo verifica): así la ficha lee la flota una vez.
 */
export function fleetGroupsFromView(vehicles: FleetModelVehicle[]): FleetGroup[] {
  const agg = new Map<string, FleetAggRow>();
  for (const v of vehicles) {
    const { medida, confianza } = medidaEfectiva({ medidaInferida: v.medidaInferida, confianzaInferida: v.confianzaInferida, medidaDeclarada: v.modelo?.medida ?? null, medidaModelo: v.medidaModelo, probable: v.modelo?.probable });
    const k = [v.marca, v.clase, medida, confianza].join("\u0000");
    let r = agg.get(k);
    if (!r) agg.set(k, (r = { marca: v.marca, clase: v.clase, medida, confianza, unidades: 0, anioMin: null, anioMax: null, llantas: 0, unidadesConLlantas: 0 }));
    r.unidades++;
    if (v.anio !== null) {
      r.anioMin = r.anioMin === null ? v.anio : Math.min(r.anioMin, v.anio);
      r.anioMax = r.anioMax === null ? v.anio : Math.max(r.anioMax, v.anio);
    }
    if (v.llantas !== null) {
      r.llantas += v.llantas;
      r.unidadesConLlantas++;
    }
  }
  return groupFleet([...agg.values()]);
}
