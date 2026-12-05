/**
 * Corrida P — informes de solo lectura (los imprimen los comandos de terminal; puros, sin store):
 *  - compararSondeoInferencia: por empresa con medidas confirmadas en el sondeo, las medidas inferidas del padrón frente a
 *    las confirmadas, si coinciden, y las llantas al año estimadas frente a las declaradas, con un resumen del acierto de
 *    la inferencia (`npm run portal:sondeo-vs-inferencia`).
 *  - contarTipos: cuántas empresas quedan en cada tipo de cliente sugerido y confirmado, con ejemplos
 *    (`npm run portal:tipos-cliente`).
 */
import { tipoSugerido, TIPO_CLIENTE_LABEL } from "../centro/tipo-cliente";
import type { SondeoConfig } from "../sondeo/config";
import { TIPOS_CLIENTE, type MatchCompanyInput, type MatchSondeoInput, type SalesClientRow, type TipoCliente } from "../store/types";
import type { MatchConfig } from "./config";
import { inferidoDe } from "./sondeo";

export type Coincidencia = "si" | "parcial" | "no" | "sin_inferencia";

export interface ComparacionFila {
  companyId: number;
  ruc: string;
  razonSocial: string;
  inferidas: { medida: string; unidades: number }[];
  confirmadas: { medida: string; unidades: number | null }[];
  /** si: la medida principal inferida está entre las confirmadas; parcial: alguna otra coincide; no: ninguna. */
  coincide: Coincidencia;
  llantasEstimadas: number;
  llantasDeclaradas: number | null;
}

export interface ComparacionResumen {
  empresas: number;
  conInferencia: number;
  /** De las que tienen inferencia: la medida principal inferida estaba confirmada. */
  aciertaPrincipal: number;
  /** De las que tienen inferencia: alguna medida inferida estaba confirmada (incluye las de arriba). */
  algunaCoincide: number;
  conVolumen: number;
  /** Mediana de |estimadas − declaradas| / declaradas, en % (empresas con volumen declarado > 0). */
  errorMedianoPct: number | null;
}

export function compararSondeoInferencia(companies: MatchCompanyInput[], sondeo: Map<number, MatchSondeoInput>, cfg: Pick<MatchConfig, "llantasPorEjes" | "recambioAnual">): { filas: ComparacionFila[]; resumen: ComparacionResumen } {
  const filas: ComparacionFila[] = [];
  for (const c of companies) {
    const s = sondeo.get(c.companyId);
    if (!s || !s.medidas.length) continue;
    const inf = inferidoDe(c, cfg);
    const conf = new Set(s.medidas.map((m) => m.medida));
    const coincide: Coincidencia = !inf.medidas.length ? "sin_inferencia" : conf.has(inf.medidas[0].medida) ? "si" : inf.medidas.some((m) => conf.has(m.medida)) ? "parcial" : "no";
    filas.push({ companyId: c.companyId, ruc: c.ruc, razonSocial: c.razonSocial, inferidas: inf.medidas, confirmadas: s.medidas, coincide, llantasEstimadas: inf.llantasAnio, llantasDeclaradas: s.llantasAnio });
  }
  const con = filas.filter((f) => f.coincide !== "sin_inferencia");
  const errores = filas.filter((f) => f.llantasDeclaradas && f.llantasDeclaradas > 0).map((f) => (Math.abs(f.llantasEstimadas - f.llantasDeclaradas!) / f.llantasDeclaradas!) * 100).sort((a, b) => a - b);
  const mediana = errores.length ? (errores.length % 2 ? errores[(errores.length - 1) / 2] : (errores[errores.length / 2 - 1] + errores[errores.length / 2]) / 2) : null;
  return {
    filas,
    resumen: {
      empresas: filas.length,
      conInferencia: con.length,
      aciertaPrincipal: con.filter((f) => f.coincide === "si").length,
      algunaCoincide: con.filter((f) => f.coincide === "si" || f.coincide === "parcial").length,
      conVolumen: errores.length,
      errorMedianoPct: mediana === null ? null : Math.round(mediana),
    },
  };
}

const COINCIDE_TEXTO: Record<Coincidencia, string> = { si: "sí", parcial: "en parte", no: "no", sin_inferencia: "sin inferencia" };
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");
const int = (n: number) => Math.round(n).toLocaleString("es-PE");

export function formatComparacion(r: { filas: ComparacionFila[]; resumen: ComparacionResumen }): string {
  if (!r.filas.length) return "Ninguna empresa tiene medidas confirmadas en el sondeo todavía: no hay con qué comparar la inferencia.";
  const out: string[] = ["Medidas inferidas (padrón) frente a confirmadas (sondeo)", ""];
  for (const f of r.filas) {
    out.push(`${f.razonSocial} (RUC ${f.ruc})`);
    out.push(`  inferidas:   ${f.inferidas.length ? f.inferidas.slice(0, 4).map((m) => `${m.medida} (${int(m.unidades)} u.)`).join(", ") : "ninguna (el padrón no permite inferir)"}`);
    out.push(`  confirmadas: ${f.confirmadas.map((m) => (m.unidades ? `${m.medida} (${int(m.unidades)} u.)` : m.medida)).join(", ")}`);
    out.push(`  coinciden:   ${COINCIDE_TEXTO[f.coincide]}`);
    out.push(`  llantas al año: estimadas ${int(f.llantasEstimadas)} · declaradas ${f.llantasDeclaradas === null ? "—" : int(f.llantasDeclaradas)}`);
  }
  const s = r.resumen;
  out.push("", "Resumen (acierto de la inferencia)");
  out.push(`  Empresas con medidas confirmadas: ${s.empresas} (con inferencia del padrón: ${s.conInferencia})`);
  out.push(`  La medida principal inferida estaba confirmada: ${s.aciertaPrincipal} de ${s.conInferencia} (${pct(s.aciertaPrincipal, s.conInferencia)})`);
  out.push(`  Alguna medida inferida estaba confirmada: ${s.algunaCoincide} de ${s.conInferencia} (${pct(s.algunaCoincide, s.conInferencia)})`);
  out.push(`  Llantas al año: ${s.conVolumen} con volumen declarado${s.errorMedianoPct === null ? "" : `; la estimación se desvía ${s.errorMedianoPct}% (mediana)`}`);
  if (s.empresas < 5) out.push("  Muestra insuficiente (menos de 5 empresas): tómalo como referencia, no como medida.");
  return out.join("\n");
}

export interface TiposConteo {
  /** Por tipo sugerido (lo que propondría el sistema, sin mirar lo confirmado). */
  sugerido: Record<TipoCliente, number>;
  /** Por tipo confirmado (null = sin confirmar). */
  confirmado: Record<TipoCliente | "sin_confirmar", number>;
  /** Lo que se muestra (confirmado, o el sugerido). */
  mostrado: Record<TipoCliente, number>;
  ejemplos: Record<TipoCliente, string[]>;
  empresas: number;
}

const zero = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;

/** Conteo por tipo de cliente de `companies` (con hasta `ejemplos` razones sociales por tipo sugerido, las de más ventas). */
export function contarTipos(
  companies: Pick<MatchCompanyInput, "ruc" | "razonSocial" | "unidades" | "tipoCliente">[],
  ventas: Map<string, Pick<SalesClientRow, "lineas" | "neumaticos">>,
  opts: { leasingRucs: string[]; cfg: SondeoConfig["tipoCliente"]; ejemplos?: number },
): TiposConteo {
  const sugerido = zero(TIPOS_CLIENTE);
  const mostrado = zero(TIPOS_CLIENTE);
  const confirmado = zero([...TIPOS_CLIENTE, "sin_confirmar"] as const);
  const cand = Object.fromEntries(TIPOS_CLIENTE.map((t) => [t, [] as { name: string; lineas: number; motivo: string | null }[]])) as Record<TipoCliente, { name: string; lineas: number; motivo: string | null }[]>;
  for (const c of companies) {
    const v = ventas.get(c.ruc);
    const s = tipoSugerido(c, v, { leasingRucs: opts.leasingRucs, cfg: opts.cfg });
    sugerido[s.tipo]++;
    confirmado[c.tipoCliente ?? "sin_confirmar"]++;
    mostrado[c.tipoCliente ?? s.tipo]++;
    cand[s.tipo].push({ name: c.razonSocial, lineas: v?.lineas ?? 0, motivo: s.motivo });
  }
  const n = opts.ejemplos ?? 5;
  const ejemplos = Object.fromEntries(
    TIPOS_CLIENTE.map((t) => [
      t,
      cand[t]
        .sort((a, b) => b.lineas - a.lineas || a.name.localeCompare(b.name))
        .slice(0, n)
        .map((x) => (x.motivo ? `${x.name} (${x.motivo})` : x.name)),
    ]),
  ) as Record<TipoCliente, string[]>;
  return { sugerido, confirmado, mostrado, ejemplos, empresas: companies.length };
}

export function formatTipos(titulo: string, t: TiposConteo, opts: { conEjemplos?: boolean } = {}): string {
  const out = [`${titulo}: ${int(t.empresas)} empresas`, "  Tipo                 sugerido  confirmado  se muestra"];
  for (const k of TIPOS_CLIENTE) out.push(`  ${TIPO_CLIENTE_LABEL[k].padEnd(20)} ${int(t.sugerido[k]).padStart(8)}  ${int(t.confirmado[k]).padStart(10)}  ${int(t.mostrado[k]).padStart(10)}`);
  out.push(`  ${"Sin confirmar".padEnd(20)} ${"".padStart(8)}  ${int(t.confirmado.sin_confirmar).padStart(10)}`);
  if (opts.conEjemplos) {
    for (const k of TIPOS_CLIENTE) {
      if (!t.ejemplos[k].length) continue;
      out.push(`  Ejemplos ${TIPO_CLIENTE_LABEL[k]}:`);
      for (const e of t.ejemplos[k]) out.push(`    · ${e}`);
    }
  }
  return out.join("\n");
}
