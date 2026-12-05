/**
 * Corrida P — lo que el sistema ya sabe de una empresa, propuesto como respuesta del sondeo con su origen: el vendedor
 * solo confirma (se guarda con origen "sistema") o corrige. Nunca se guarda solo. Puro: recibe lo que la ficha ya leyó.
 *
 *  - Tipo de servicio: según el sector del padrón del MTC (pasajeros / carga).
 *  - Condición de pago: la condición de venta más frecuente de sus facturas en Odoo.
 *  - Medidas: las inferidas de la flota del padrón (medida probable, con sus unidades) y las que ya nos compró.
 *  - Marcas: las que ya nos compró.
 * Solo se propone para preguntas activas del juego que aún no tienen respuesta, y solo valores que la pregunta acepta.
 */
import { canonicalMedida } from "../sales/history";
import { saleActive, saleCountRuc } from "../store/shared";
import type { Company, FleetGroup, Sale, SondeoPregunta, SondeoRespuesta, SondeoValor } from "../store/types";
import { normMarca } from "./valor";
import { CLAVES } from "./estado";

export interface Propuesta {
  valor: SondeoValor;
  /** De dónde sale, en lenguaje del vendedor ("según el padrón del MTC (sector pasajeros)"). */
  origen: string;
}

const fmt = (n: number) => Math.round(n).toLocaleString("es-PE");

/** Líneas de venta que cuentan para la empresa (RUC al que cuentan, reales, no anuladas). */
function lineasDe(ruc: string, ventas: Sale[]): Sale[] {
  return ventas.filter((s) => !s.isDemo && saleActive(s) && saleCountRuc(s) === ruc);
}

function servicio(c: Pick<Company, "sector">, p: SondeoPregunta): Propuesta | null {
  const label = c.sector === "pasajeros" ? "Pasajeros" : c.sector === "carga" ? "Carga" : null;
  if (!label) return null;
  const opcion = p.opciones.find((o) => o.toLowerCase() === label.toLowerCase());
  if (!opcion || p.tipo !== "opcion") return null;
  return { valor: { tipo: "opcion", opcion, detalle: null }, origen: `Según el padrón del MTC (sector ${label.toLowerCase()})` };
}

function pago(lineas: Sale[], p: SondeoPregunta): Propuesta | null {
  if (p.tipo !== "texto") return null;
  const by = new Map<string, { texto: string; n: number }>();
  let total = 0;
  for (const s of lineas) {
    const c = (s.detalle?.condVenta ?? "").replace(/\s+/g, " ").trim();
    if (!c) continue;
    total++;
    const k = c.toLowerCase();
    const e = by.get(k) ?? { texto: c, n: 0 };
    e.n++;
    by.set(k, e);
  }
  const top = [...by.values()].sort((a, b) => b.n - a.n || a.texto.localeCompare(b.texto))[0];
  if (!top) return null;
  return { valor: { tipo: "texto", texto: top.texto }, origen: `Según la condición de venta de sus facturas en Odoo (${fmt(top.n)} de ${fmt(total)} líneas)` };
}

function medidasFlota(flota: FleetGroup[], p: SondeoPregunta): Propuesta | null {
  if (p.tipo !== "medida") return null;
  const by = new Map<string, number>();
  for (const g of flota) {
    const m = canonicalMedida(g.medidaProbable);
    if (!m) continue;
    by.set(m, (by.get(m) ?? 0) + g.unidades);
  }
  const medidas = [...by.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6);
  if (!medidas.length) return null;
  return {
    valor: { tipo: "medida", medidas: medidas.map(([medida, unidades]) => ({ medida, unidades: unidades > 0 ? unidades : null })) },
    origen: "Inferidas de la flota del padrón (medida probable por clase y ejes; las unidades son vehículos)",
  };
}

function medidasCompradas(lineas: Sale[], p: SondeoPregunta): Propuesta | null {
  if (p.tipo !== "medida") return null;
  const by = new Map<string, number>();
  for (const s of lineas) {
    if ((s.detalle?.tipoLinea ?? "neumatico") !== "neumatico") continue;
    const m = canonicalMedida(s.medida);
    if (!m) continue;
    by.set(m, (by.get(m) ?? 0) + Math.max(0, s.cantidad));
  }
  const medidas = [...by.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6);
  if (!medidas.length) return null;
  return {
    valor: { tipo: "medida", medidas: medidas.map(([medida]) => ({ medida, unidades: null })) },
    origen: `Ya nos compró esas medidas (${medidas.map(([m, n]) => `${m}: ${fmt(n)} llantas`).join(" · ")})`,
  };
}

function marcasCompradas(lineas: Sale[], p: SondeoPregunta): Propuesta | null {
  if (p.tipo !== "marca") return null;
  const by = new Map<string, number>();
  for (const s of lineas) {
    if ((s.detalle?.tipoLinea ?? "neumatico") !== "neumatico" || !s.marca?.trim()) continue;
    const m = normMarca(s.marca);
    by.set(m, (by.get(m) ?? 0) + Math.max(0, s.cantidad));
  }
  const marcas = [...by.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([m]) => m).slice(0, 6);
  if (!marcas.length) return null;
  return { valor: { tipo: "marca", marcas }, origen: "Marcas que ya nos compró (ventas de Odoo)" };
}

/**
 * Propuestas por pregunta (id) para las preguntas activas sin respuesta. `ventas`: las líneas de la empresa (salesByRuc o
 * querySales por su RUC); `flota`: fleetByBrand.
 */
export function propuestasSondeo(
  c: Pick<Company, "ruc" | "sector">,
  preguntas: SondeoPregunta[],
  respuestas: SondeoRespuesta[],
  juego: SondeoPregunta["juego"],
  data: { flota: FleetGroup[]; ventas: Sale[] },
): Map<number, Propuesta[]> {
  const respondidas = new Set(respuestas.map((r) => r.preguntaId));
  const lineas = lineasDe(c.ruc, data.ventas);
  const out = new Map<number, Propuesta[]>();
  for (const p of preguntas) {
    if (p.juego !== juego || !p.activa || respondidas.has(p.id)) continue;
    const list: (Propuesta | null)[] = [];
    if (p.clave === CLAVES.servicio) list.push(servicio(c, p));
    else if (p.clave === CLAVES.pago) list.push(pago(lineas, p));
    else if (p.clave === CLAVES.medidas) list.push(medidasFlota(data.flota, p), medidasCompradas(lineas, p));
    else if (p.clave === CLAVES.marcas || p.clave === CLAVES.marcasMueve) list.push(marcasCompradas(lineas, p));
    const ok = list.filter((x): x is Propuesta => !!x);
    if (ok.length) out.set(p.id, ok);
  }
  return out;
}
