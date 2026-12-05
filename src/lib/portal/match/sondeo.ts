/**
 * Corrida P — lo confirmado reemplaza lo estimado. Cuando el sondeo de una empresa confirma medidas, el cruce de Match
 * Venta usa esas medidas en lugar de las inferidas por tipo de vehículo, y el volumen anual declarado en lugar del estimado:
 *
 *  - Unidades por medida: las que dijo el vendedor. Las medidas confirmadas sin cantidad se reparten por igual las unidades
 *    del padrón que no cubren las dichas ("30 unidades del padrón entre 2 medidas"). Sin flota en el padrón ni cantidades,
 *    cada medida confirmada pesa lo mismo (partes iguales). Encaje = unidades de la medida / total de la flota.
 *  - Llantas de referencia (factor Volumen): con llantas al año declaradas, las de esa medida según su parte de la flota
 *    (÷ match.recambioAnual); sin ellas, las unidades de la medida × las llantas por vehículo de su flota en el padrón.
 *  - Solo volumen declarado (sin medidas): las medidas inferidas con el volumen declarado repartido según su parte.
 *  - Lo inferido (medidas del padrón y llantas al año estimadas = llantas en piso × recambioAnual) se guarda junto a lo
 *    confirmado en el detalle del resultado, para comparar (`npm run portal:sondeo-vs-inferencia`).
 * Las empresas sin sondeo no pasan por aquí: su cálculo es exactamente el de antes. Puro salvo `sondeoParaMatch`.
 */
import { sondeoConfirmado } from "../sondeo/estado";
import type { MatchCompanyInput, MatchDetail, MatchSondeoInput, PortalStore } from "../store/types";
import type { MatchConfig } from "./config";

type Cfg = Pick<MatchConfig, "llantasPorEjes" | "recambioAnual">;

/** Llantas en piso de una medida del padrón (como llantasDe de compute.ts; aquí para no importar en círculo). */
function pisoDe(f: MatchCompanyInput["medidas"][string] | undefined, cfg: Pick<MatchConfig, "llantasPorEjes">): number {
  if (!f) return 0;
  let n = f.llantas;
  for (const [ejes, count] of Object.entries(f.sinLlantas)) n += count * (cfg.llantasPorEjes[ejes] ?? cfg.llantasPorEjes.default ?? 6);
  return n;
}

/** Lo inferido del padrón: medidas con sus unidades (de más a menos) y llantas al año estimadas. */
export function inferidoDe(c: Pick<MatchCompanyInput, "medidas">, cfg: Cfg): NonNullable<MatchDetail["inferido"]> {
  const medidas = Object.entries(c.medidas)
    .map(([medida, f]) => ({ medida, unidades: f.unidades }))
    .filter((m) => m.unidades > 0)
    .sort((a, b) => b.unidades - a.unidades || a.medida.localeCompare(b.medida));
  const piso = Object.values(c.medidas).reduce((n, f) => n + pisoDe(f, cfg), 0);
  return { medidas, llantasAnio: Math.round(piso * (cfg.recambioAnual ?? 1)) };
}

/** La flota que usa el cruce para una empresa. */
export interface FlotaEfectiva {
  /** Medida -> unidades (enteras, para mostrar y guardar). */
  unidades: Record<string, number>;
  /** Denominador del encaje (unidades de la flota). */
  total: number;
  /** Parte de la flota en esa medida (0–1; sin total, partes iguales entre las confirmadas). */
  parte(medida: string): number;
  /** Llantas de referencia de esa medida para el factor Volumen. */
  llantas(medida: string): number;
  /** El sondeo confirmó medidas (la tarjeta dice CONFIRMADO). */
  confirmado: boolean;
  /** Lo que va al detalle del resultado (solo empresas con sondeo). */
  detalle: Pick<MatchDetail, "fuente" | "inferido" | "confirmado"> | null;
}

/**
 * La flota del cruce: con sondeo, la confirmada (o la inferida con el volumen declarado); sin sondeo, null (el cruce sigue
 * exactamente como antes).
 */
export function flotaConSondeo(c: MatchCompanyInput, s: MatchSondeoInput | null | undefined, cfg: Cfg): FlotaEfectiva | null {
  if (!s || (!s.medidas.length && s.llantasAnio === null)) return null;
  const recambio = cfg.recambioAnual ?? 1;
  const inferido = inferidoDe(c, cfg);
  const pisoTotal = Object.values(c.medidas).reduce((n, f) => n + pisoDe(f, cfg), 0);
  const fleetUnits = Object.values(c.medidas).reduce((n, f) => n + f.unidades, 0);
  // llantas por vehículo de su flota en el padrón (sin flota con medida: la de config por defecto)
  const porVehiculo = fleetUnits > 0 ? pisoTotal / fleetUnits : (cfg.llantasPorEjes.default ?? 6);
  const at = s.at ? s.at.toISOString() : null;

  if (!s.medidas.length) {
    // solo volumen declarado: medidas inferidas, volumen del sondeo repartido según la parte de la flota
    const total = c.unidades;
    const unidades = Object.fromEntries(Object.entries(c.medidas).map(([m, f]) => [m, f.unidades]));
    const parte = (m: string) => (total > 0 ? Math.min(1, (unidades[m] ?? 0) / total) : 0);
    return {
      unidades,
      total,
      parte,
      llantas: (m) => (unidades[m] ? Math.round((s.llantasAnio! * parte(m)) / recambio) : 0),
      confirmado: false,
      detalle: { fuente: "estimado", inferido, confirmado: { medidas: [], llantasAnio: s.llantasAnio, reparto: null, at } },
    };
  }

  const dichas = s.medidas.filter((m) => m.unidades !== null && m.unidades > 0);
  const sinCantidad = s.medidas.filter((m) => !(m.unidades !== null && m.unidades > 0));
  const sumDichas = dichas.reduce((n, m) => n + m.unidades!, 0);
  const total = Math.max(c.unidades, sumDichas);
  const resto = Math.max(0, total - sumDichas);
  const cadaUna = sinCantidad.length ? resto / sinCantidad.length : 0;
  const exacta = new Map<string, number>();
  for (const m of dichas) exacta.set(m.medida, m.unidades!);
  for (const m of sinCantidad) exacta.set(m.medida, cadaUna);
  const iguales = total <= 0;
  const parte = (m: string) => (!exacta.has(m) ? 0 : iguales ? 1 / s.medidas.length : Math.min(1, exacta.get(m)! / total));
  const unidades = Object.fromEntries([...exacta].map(([m, u]) => [m, Math.round(u)]));
  let reparto: string | null = null;
  if (sinCantidad.length) {
    const n = sinCantidad.length;
    if (iguales) reparto = `sin flota en el padrón ni cantidades: ${n === 1 ? "toda la estimación va a esa medida" : `partes iguales entre ${s.medidas.length} medidas`}`;
    else if (resto <= 0) reparto = `las cantidades dichas ya cubren sus ${total} unidades: ${n === 1 ? "la medida sin cantidad no suma unidades" : `las ${n} medidas sin cantidad no suman unidades`}`;
    else reparto = `${n === 1 ? "la medida sin cantidad lleva" : `las ${n} medidas sin cantidad se reparten por igual`} ${dichas.length ? "las " : "sus "}${Math.round(resto)} unidades del padrón${dichas.length ? " que no cubren las dichas" : ""}${n > 1 ? ` (~${Math.round(cadaUna)} c/u)` : ""}`;
  }
  const llantas = (m: string): number => {
    if (!exacta.has(m)) return 0;
    if (s.llantasAnio !== null) return Math.round((s.llantasAnio * parte(m)) / recambio);
    return Math.round((iguales ? 0 : exacta.get(m)!) * porVehiculo);
  };
  return {
    unidades,
    total,
    parte,
    llantas,
    confirmado: true,
    detalle: {
      fuente: "confirmado",
      inferido,
      confirmado: { medidas: s.medidas.map((m) => ({ medida: m.medida, unidades: m.unidades, unidadesUsadas: unidades[m.medida] ?? 0 })), llantasAnio: s.llantasAnio, reparto, at },
    },
  };
}

/**
 * Lo que el sondeo confirma de cada empresa para el cruce (medidas canónicas con unidades y llantas al año), de las
 * respuestas vigentes. Sin `companyIds`: todas las que tienen respuestas. Incluye preguntas desactivadas: lo que se
 * confirmó sigue siendo cierto aunque la pregunta ya no se haga. Solo lee.
 */
export async function sondeoParaMatch(store: PortalStore, companyIds?: number[]): Promise<Map<number, MatchSondeoInput>> {
  const out = new Map<number, MatchSondeoInput>();
  if (companyIds && !companyIds.length) return out;
  const respuestas = await store.listSondeoRespuestasFor(companyIds);
  if (!respuestas.length) return out;
  // hay respuestas: sus preguntas ya existen (no se siembra nada; sirve en solo lectura)
  const preguntas = await store.listSondeoPreguntas({ incluirInactivas: true });
  const by = new Map<number, typeof respuestas>();
  for (const r of respuestas) {
    const list = by.get(r.companyId);
    if (list) list.push(r);
    else by.set(r.companyId, [r]);
  }
  for (const [companyId, list] of by) {
    const conf = sondeoConfirmado(preguntas, list);
    if (!conf.medidas.length && conf.llantasAnio === null) continue;
    out.set(companyId, { medidas: conf.medidas, llantasAnio: conf.llantasAnio, at: conf.medidasAt });
  }
  return out;
}
