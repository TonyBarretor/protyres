/**
 * Corrida P — el sondeo de una empresa: qué preguntas aplican (juego según el tipo de cliente), cuáles están respondidas,
 * el indicador "Sondeo 6 de 11 · faltan 2 clave", el texto de cada respuesta y lo que Match Venta y la oportunidad usan
 * (medidas confirmadas y llantas al año declaradas). Puro: sin store (ver `cargarSondeo` en ./service.ts).
 */
import { canonicalMedida } from "../sales/history";
import type { SondeoJuego, SondeoPregunta, SondeoRespuesta, SondeoValor, TipoCliente } from "../store/types";
import { loadSondeoConfig, sondeoSeeds, type SondeoConfig } from "./config";

/** Claves que usan Match Venta, la oportunidad y el tablero (las sembradas). */
export const CLAVES = {
  medidas: "medidas",
  marcas: "marcas",
  proveedor: "proveedor",
  costoKm: "costo_km",
  volumen: "volumen",
  operacion: "operacion",
  servicio: "servicio",
  reencauche: "reencauche",
  comoCompran: "como_compran",
  pago: "pago",
  proximaCompra: "proxima_compra",
  marcasMueve: "marcas_mueve",
  volumenMes: "volumen_mes",
  zona: "zona",
} as const;

/** El juego de preguntas que aplica a un tipo de cliente (revendedor: el suyo; los demás: el principal). */
export function juegoDe(tipo: TipoCliente | null | undefined): Exclude<SondeoJuego, "oficina"> {
  return tipo === "revendedor" ? "revendedor" : "principal";
}

export interface SondeoItem {
  pregunta: SondeoPregunta;
  respuesta: SondeoRespuesta | null;
}

export interface SondeoEstado {
  juego: SondeoJuego;
  items: SondeoItem[];
  total: number;
  respondidas: number;
  claves: number;
  clavesRespondidas: number;
  /** Las preguntas clave sin responder. */
  faltanClave: SondeoPregunta[];
  /** Las que faltan (clave primero, en su orden). */
  faltan: SondeoPregunta[];
  /** Todas las clave respondidas. */
  clavesCompletas: boolean;
  completo: boolean;
  /** "Sondeo 6 de 11 · faltan 2 clave" / "Sondeo completo". */
  indicador: string;
}

/**
 * Estado del sondeo con las preguntas ACTIVAS del juego. Una respuesta a una pregunta desactivada no cuenta (pero no se
 * borra: la ficha la muestra aparte, ver `respuestasInactivas`).
 */
export function sondeoEstado(preguntas: SondeoPregunta[], respuestas: SondeoRespuesta[], juego: SondeoJuego): SondeoEstado {
  const byPregunta = new Map(respuestas.map((r) => [r.preguntaId, r]));
  const activas = preguntas.filter((p) => p.juego === juego && p.activa).sort((a, b) => a.orden - b.orden || a.id - b.id);
  const items = activas.map((p) => ({ pregunta: p, respuesta: byPregunta.get(p.id) ?? null }));
  const respondidas = items.filter((i) => i.respuesta).length;
  const clave = items.filter((i) => i.pregunta.esClave);
  const faltanClave = clave.filter((i) => !i.respuesta).map((i) => i.pregunta);
  const faltan = [...faltanClave, ...items.filter((i) => !i.respuesta && !i.pregunta.esClave).map((i) => i.pregunta)];
  const completo = items.length > 0 && respondidas === items.length;
  const indicador = completo
    ? "Sondeo completo"
    : `Sondeo ${respondidas} de ${items.length}${faltanClave.length ? ` · ${faltanClave.length === 1 ? "falta 1 clave" : `faltan ${faltanClave.length} clave`}` : clave.length ? " · claves completas" : ""}`;
  return {
    juego,
    items,
    total: items.length,
    respondidas,
    claves: clave.length,
    clavesRespondidas: clave.length - faltanClave.length,
    faltanClave,
    faltan,
    clavesCompletas: faltanClave.length === 0,
    completo,
    indicador,
  };
}

/** Respuestas guardadas cuya pregunta está desactivada (o es de otro juego): se muestran aparte, nunca se pierden. */
export function respuestasInactivas(preguntas: SondeoPregunta[], respuestas: SondeoRespuesta[], juego: SondeoJuego): SondeoItem[] {
  const byId = new Map(preguntas.map((p) => [p.id, p]));
  return respuestas
    .map((r) => ({ pregunta: byId.get(r.preguntaId)!, respuesta: r }))
    .filter((i) => i.pregunta && !(i.pregunta.juego === juego && i.pregunta.activa));
}

const fmtInt = (n: number) => Math.round(n).toLocaleString("es-PE");

/** La respuesta en una línea, en lenguaje del vendedor. */
export function valorTexto(v: SondeoValor, p?: Pick<SondeoPregunta, "unidad"> | null): string {
  const det = (d: string | null | undefined) => (d?.trim() ? ` (${d.trim()})` : "");
  switch (v.tipo) {
    case "texto":
      return v.texto;
    case "numero": {
      const unidad = v.periodo === "mes" ? "al mes" : v.periodo === "anio" ? "al año" : (p?.unidad ?? "");
      return `${fmtInt(v.numero)}${unidad ? ` ${unidad}` : ""}${det(v.detalle)}`;
    }
    case "si_no":
      return `${v.si ? "Sí" : "No"}${det(v.detalle)}`;
    case "opcion":
      return `${v.opcion}${det(v.detalle)}`;
    case "opciones":
      return `${v.opciones.join(", ") || "—"}${det(v.detalle)}`;
    case "medida":
      return v.medidas.map((m) => (m.unidades ? `${m.medida} (${fmtInt(m.unidades)} unid.)` : m.medida)).join(", ") || "—";
    case "marca":
      return v.marcas.join(", ") || "—";
  }
}

/** ¿El valor tiene algo? (una medida sin medidas, un texto vacío: no cuenta como respuesta). */
export function valorVacio(v: SondeoValor): boolean {
  switch (v.tipo) {
    case "texto":
      return !v.texto.trim();
    case "numero":
      return !Number.isFinite(v.numero) || v.numero < 0;
    case "si_no":
      return false;
    case "opcion":
      return !v.opcion.trim();
    case "opciones":
      return !v.opciones.length;
    case "medida":
      return !v.medidas.length;
    case "marca":
      return !v.marcas.length;
  }
}

/** Llantas al año de una respuesta numérica (al mes × 12). null si no es número. */
export function llantasAlAnio(v: SondeoValor | null | undefined, p?: Pick<SondeoPregunta, "unidad"> | null): number | null {
  if (!v || v.tipo !== "numero" || !Number.isFinite(v.numero)) return null;
  const porMes = v.periodo === "mes" || (!v.periodo && /\bmes\b/i.test(p?.unidad ?? ""));
  return Math.round(porMes ? v.numero * 12 : v.numero);
}

/** Lo que el sondeo confirma para Match Venta y la oportunidad. */
export interface SondeoConfirmado {
  /** Medidas confirmadas (canónicas, como las del padrón: "12R22.5"), con unidades si se dijeron. Vacío: no hay. */
  medidas: { medida: string; unidades: number | null }[];
  /** Llantas al año declaradas (volumen; o volumen_mes × 12 en revendedores). */
  llantasAnio: number | null;
  proveedor: string | null;
  marcas: string[];
  /** Fecha de la respuesta de medidas (para comparar con la inferencia). */
  medidasAt: Date | null;
}

/** Medidas, volumen, proveedor y marcas confirmados de una empresa (respuestas vigentes). */
export function sondeoConfirmado(preguntas: SondeoPregunta[], respuestas: SondeoRespuesta[]): SondeoConfirmado {
  const byId = new Map(preguntas.map((p) => [p.id, p]));
  const out: SondeoConfirmado = { medidas: [], llantasAnio: null, proveedor: null, marcas: [], medidasAt: null };
  for (const r of respuestas) {
    const p = byId.get(r.preguntaId);
    if (!p) continue;
    const v = r.valor;
    if (p.clave === CLAVES.medidas && v.tipo === "medida") {
      const seen = new Set<string>();
      for (const m of v.medidas) {
        const medida = canonicalMedida(m.medida) ?? m.medida.trim().toUpperCase();
        if (!medida || seen.has(medida)) continue;
        seen.add(medida);
        out.medidas.push({ medida, unidades: m.unidades && m.unidades > 0 ? Math.round(m.unidades) : null });
      }
      out.medidasAt = r.createdAt;
    } else if ((p.clave === CLAVES.volumen || p.clave === CLAVES.volumenMes) && out.llantasAnio === null) out.llantasAnio = llantasAlAnio(v, p);
    else if (p.clave === CLAVES.proveedor && v.tipo === "texto" && v.texto.trim()) out.proveedor = v.texto.trim();
    else if ((p.clave === CLAVES.marcas || p.clave === CLAVES.marcasMueve) && v.tipo === "marca") out.marcas = [...new Set([...out.marcas, ...v.marcas])];
  }
  return out;
}

/** Siembra las preguntas de config/sondeo.json que falten (idempotente; nunca toca las editadas). */
export async function ensureSondeoPreguntas(store: { listSondeoPreguntas(o?: { incluirInactivas?: boolean }): Promise<SondeoPregunta[]>; seedSondeoPreguntas(s: ReturnType<typeof sondeoSeeds>): Promise<number> }, cfg: SondeoConfig = loadSondeoConfig()): Promise<SondeoPregunta[]> {
  const all = await store.listSondeoPreguntas({ incluirInactivas: true });
  const have = new Set(all.map((p) => `${p.juego}/${p.clave}`));
  const seeds = sondeoSeeds(cfg).filter((s) => !have.has(`${s.juego}/${s.clave}`));
  if (!seeds.length) return all;
  await store.seedSondeoPreguntas(seeds);
  return store.listSondeoPreguntas({ incluirInactivas: true });
}
