/**
 * Corrida U (4) — sector del cliente. Mismo patrón que el tipo de cliente de la corrida P (centro/tipo-cliente.ts): el
 * confirmado (companies.sector_confirmado) manda; si nadie lo confirmó se muestra el sugerido (companies.sector_sugerido,
 * que calcula `npm run portal:sector-sugerir` con las reglas de config/portal.json → sector), marcado "sugerido" con su
 * motivo; sin evidencia, "Sin clasificar". Puro (sin store): sugerirSector recibe lo que hace falta de la empresa.
 */
import { fold } from "../../tyre/brands";
import { jaroWinkler, phoneticKey } from "../voice/fuzzy";
import { loadPortalConfig } from "../config";
import type { Company, SondeoPregunta, SondeoRespuesta } from "../store/types";
import { SectorSchema, type SectorConfig, type SectorItem } from "./config";

export const SIN_CLASIFICAR = "sin_clasificar";
export const SIN_CLASIFICAR_LABEL = "Sin clasificar";

export interface SectorInfo {
  /** Id de la lista de config, o "sin_clasificar". */
  id: string;
  label: string;
  /** true: nadie lo confirmó (se muestra "sugerido"). "Sin clasificar" sin confirmar también es sugerido. */
  sugerido: boolean;
  /** Por qué se sugiere ("la razón social dice «MINERA»"); null si está confirmado o sin clasificar. */
  motivo: string | null;
}

export interface Sugerencia {
  sector: string | null;
  motivo: string | null;
  /** De qué regla salió (para el reporte del comando). */
  regla: "sondeo" | "razon_social" | "clases" | "padron" | null;
}

/** Lo que guarda la empresa (opcional: objetos armados a mano y bases sin la migración no lo traen). */
export type SectorCampos = Partial<Pick<Company, "sectorConfirmado" | "sectorSugerido" | "sectorSugeridoMotivo">>;

/** Configuración del sector (la de config/portal.json si no se pasa). */
export function sectorCfg(cfg?: SectorConfig): SectorConfig {
  return cfg ?? loadPortalConfig().sector ?? SectorSchema.parse({});
}

export function sectorItem(id: string | null | undefined, cfg?: SectorConfig): SectorItem | null {
  if (!id) return null;
  return sectorCfg(cfg).lista.find((s) => s.id === id) ?? null;
}

export function sectorLabel(id: string | null | undefined, cfg?: SectorConfig): string {
  return sectorItem(id, cfg)?.label ?? SIN_CLASIFICAR_LABEL;
}

/**
 * El sector que se muestra de una empresa: el confirmado, o el sugerido guardado, o "Sin clasificar". Un id que ya no está
 * en la lista se muestra como "Sin clasificar" (el dato guardado no se toca). Lo usan la ficha, las listas, el bot y el
 * Reparto de cartera (corrida U, parte E).
 */
export function sectorDe(company: SectorCampos | null | undefined, cfg?: SectorConfig): SectorInfo {
  const c = sectorCfg(cfg);
  const conf = sectorItem(company?.sectorConfirmado, c);
  if (conf) return { id: conf.id, label: conf.label, sugerido: false, motivo: null };
  const sug = sectorItem(company?.sectorSugerido, c);
  if (sug) return { id: sug.id, label: sug.label, sugerido: true, motivo: company?.sectorSugeridoMotivo ?? null };
  return { id: SIN_CLASIFICAR, label: SIN_CLASIFICAR_LABEL, sugerido: true, motivo: null };
}

/** El id efectivo (confirmado ?? sugerido ?? "sin_clasificar"): el que usan los filtros, igual que el SQL del store. */
export function sectorIdDe(company: SectorCampos | null | undefined, cfg?: SectorConfig): string {
  return sectorDe(company, cfg).id;
}

/** Opciones para un filtro o un selector (con "Sin clasificar" al final). */
export function sectorOpciones(cfg?: SectorConfig): { id: string; label: string }[] {
  return [...sectorCfg(cfg).lista.map((s) => ({ id: s.id, label: s.label })), { id: SIN_CLASIFICAR, label: SIN_CLASIFICAR_LABEL }];
}

/** ¿Es un id válido para filtrar (de la lista o "sin_clasificar")? */
export function esSectorFiltro(v: string | null | undefined, cfg?: SectorConfig): boolean {
  return !!v && (v === SIN_CLASIFICAR || !!sectorItem(v, cfg));
}

const words = (s: string) => fold(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** La palabra de la lista que aparece en la razón social (empieza la palabra; cortas o frases: palabras enteras). */
export function palabraSector(razonSocial: string, palabras: readonly string[]): string | null {
  const ws = words(razonSocial);
  const joined = ` ${ws.join(" ")} `;
  for (const p of palabras) {
    const k = words(p);
    if (!k.length) continue;
    if (k.length > 1) {
      if (joined.includes(` ${k.join(" ")} `)) return p;
      continue;
    }
    const w = k[0];
    const hit = w.length <= 3 ? ws.find((x) => x === w) : ws.find((x) => x.startsWith(w));
    if (hit) return hit.toUpperCase();
  }
  return null;
}

const pct = (n: number) => `${Math.round(n)} %`;

export interface SugerirInput {
  razonSocial: string;
  /** Sector del padrón: carga / pasajeros / mixto. */
  sector?: string | null;
  /** Clase (o carrocería) de vehículo del padrón -> unidades. */
  clases?: Record<string, number>;
  /** Respuestas vigentes del sondeo de la empresa, con la clave de su pregunta. */
  sondeo?: { clave: string; opciones: string[] }[];
}

/** El sugerido por reglas (ver config.ts); sin evidencia: sector null. */
export function sugerirSector(input: SugerirInput, cfgIn?: SectorConfig): Sugerencia {
  const cfg = sectorCfg(cfgIn);
  const valid = (id: string) => cfg.lista.some((s) => s.id === id);
  const r = cfg.reglas;
  for (const regla of r.sondeo) {
    if (!valid(regla.sector)) continue;
    const resp = (input.sondeo ?? []).find((x) => x.clave === regla.clave && x.opciones.some((o) => fold(o).toLowerCase() === fold(regla.opcion).toLowerCase()));
    if (resp) return { sector: regla.sector, motivo: `en el sondeo dijeron «${regla.opcion}»`, regla: "sondeo" };
  }
  for (const regla of r.razonSocial) {
    if (!valid(regla.sector)) continue;
    const p = palabraSector(input.razonSocial, regla.palabras);
    if (p) return { sector: regla.sector, motivo: `la razón social dice «${p}»`, regla: "razon_social" };
  }
  const clases = Object.entries(input.clases ?? {}).filter(([, n]) => n > 0);
  const total = clases.reduce((a, [, n]) => a + n, 0);
  if (total > 0) {
    for (const regla of r.clases) {
      if (!valid(regla.sector)) continue;
      const pats = regla.patrones.map((p) => fold(p).toLowerCase());
      const hits = clases.filter(([k]) => pats.some((p) => fold(k).toLowerCase().includes(p)));
      const n = hits.reduce((a, [, x]) => a + x, 0);
      if (n >= regla.minUnidades && (n * 100) / total >= regla.minPct) {
        const clase = hits.sort((a, b) => b[1] - a[1])[0][0];
        return { sector: regla.sector, motivo: `${pct((n * 100) / total)} de su flota en el padrón MTC es ${clase.toLowerCase()}`, regla: "clases" };
      }
    }
  }
  const pad = input.sector ? r.padron[input.sector] : undefined;
  if (pad && valid(pad)) return { sector: pad, motivo: `su flota está en el padrón de ${input.sector} del MTC`, regla: "padron" };
  return { sector: null, motivo: null, regla: null };
}

/** Respuestas del sondeo de una empresa en la forma de sugerirSector (solo las de opción / opciones). */
export function sondeoParaSector(respuestas: Pick<SondeoRespuesta, "preguntaId" | "valor">[], preguntas: Map<number, Pick<SondeoPregunta, "clave">>): { clave: string; opciones: string[] }[] {
  const out: { clave: string; opciones: string[] }[] = [];
  for (const r of respuestas) {
    const clave = preguntas.get(r.preguntaId)?.clave;
    if (!clave) continue;
    if (r.valor.tipo === "opcion") out.push({ clave, opciones: [r.valor.opcion] });
    else if (r.valor.tipo === "opciones") out.push({ clave, opciones: r.valor.opciones });
  }
  return out;
}

/**
 * Lo que se escribió o dictó ("minería", "mineria", "mina", "construcción", "carga general", "minerías") -> id de la
 * lista, o "sin_clasificar" ("sin clasificar", "sin sector"). Exacto por id, etiqueta o alias; si no, aproximado por cómo
 * suena (voice/fuzzy.ts: Deepgram oye "minerías" o "construcion"). null si no se parece a ninguno.
 */
export function parseSector(v: string | null | undefined, cfgIn?: SectorConfig): string | null {
  const k = words(v ?? "").join(" ");
  if (!k) return null;
  if (k === "sin clasificar" || k === "sin sector" || k === SIN_CLASIFICAR.replace("_", " ")) return SIN_CLASIFICAR;
  const cfg = sectorCfg(cfgIn);
  const forms = (s: SectorItem) => [s.id.replace(/_/g, " "), s.label, ...s.label.split(/\s*\/\s*|\s+y\s+/), ...s.alias].map((x) => words(x).join(" ")).filter(Boolean);
  for (const s of cfg.lista) if (forms(s).includes(k)) return s.id;
  // aproximado: la mejor por clave fonética, sin empates dudosos; solo palabras de 5 letras o más y muy parecidas ("bus"
  // no es "buses" ni "cargo" es "carga": el nombre de una empresa que termina así no se vuelve un sector)
  // y de una sola palabra (con varias, "bus carga general" se parecería a "carga general")
  const key = phoneticKey(k);
  if (key.length < 5 || k.includes(" ")) return null;
  let best: { id: string; score: number } | null = null;
  let second = 0;
  for (const s of cfg.lista) {
    const score = Math.max(...forms(s).map((f) => jaroWinkler(key, phoneticKey(f))));
    if (!best || score > best.score) {
      second = best?.score ?? 0;
      best = { id: s.id, score };
    } else if (score > second) second = score;
  }
  return best && best.score >= 0.93 && best.score - second >= 0.04 ? best.id : null;
}
