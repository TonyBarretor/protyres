/**
 * Corrida P — config/sondeo.json validado con zod: preguntas que se siembran (solo la primera vez, por juego y clave),
 * reglas del tipo de cliente sugerido, reglas del argumento de la oportunidad y avisos al cotizar.
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { JUEGOS_SONDEO, TIPOS_CLIENTE, TIPOS_PREGUNTA, type SondeoPreguntaInput } from "../store/types";

const Pregunta = z.object({
  juego: z.enum(JUEGOS_SONDEO),
  clave: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/),
  texto: z.string().min(1).max(200),
  ayuda: z.string().max(300).optional(),
  tipo: z.enum(TIPOS_PREGUNTA),
  opciones: z.array(z.string().min(1).max(80)).optional(),
  unidad: z.string().max(40).optional(),
  detalle: z.string().max(200).optional(),
  esClave: z.boolean().optional(),
});

const Argumento = z.object({
  id: z.string().min(1),
  clave: z.string().min(1),
  si: z.boolean().optional(),
  opcion: z.array(z.string().min(1)).optional(),
  proveedorGanado: z.boolean().optional(),
  texto: z.string().min(1),
});

const SondeoConfigSchema = z.object({
  preguntas: z.array(Pregunta).min(1),
  tipoCliente: z.object({
    revendedorPalabras: z.array(z.string().min(2)).min(1),
    ocasionalMaxLineas: z.number().int().min(0).max(50),
    porDefecto: z.array(z.enum(TIPOS_CLIENTE)).min(1),
  }),
  argumentos: z.array(Argumento),
  avisos: z.object({ cotizarSinDecisor: z.boolean(), cotizarSinClaves: z.boolean() }),
});

export type SondeoConfig = z.infer<typeof SondeoConfigSchema>;
export type ArgumentoRegla = SondeoConfig["argumentos"][number];

export function sondeoConfigPath(): string {
  return process.env.SONDEO_CONFIG || path.join(process.cwd(), "config", "sondeo.json");
}

export function parseSondeoConfig(raw: unknown, source = "config/sondeo.json"): SondeoConfig {
  const parsed = SondeoConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`${source} inválido: ${parsed.error.message}`);
  const c = parsed.data;
  const keys = c.preguntas.map((p) => `${p.juego}/${p.clave}`);
  const dup = keys.find((k, i) => keys.indexOf(k) !== i);
  if (dup) throw new Error(`${source} inválido: pregunta repetida ${dup}`);
  for (const p of c.preguntas) {
    if ((p.tipo === "opcion" || p.tipo === "opciones") && !(p.opciones && p.opciones.length >= 2)) throw new Error(`${source} inválido: ${p.juego}/${p.clave} necesita al menos dos opciones`);
  }
  return c;
}

let cached: SondeoConfig | null = null;

export function loadSondeoConfig(opts: { file?: string; force?: boolean } = {}): SondeoConfig {
  if (cached && !opts.force && !opts.file) return cached;
  const file = opts.file ?? sondeoConfigPath();
  const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")) as unknown;
  const c = parseSondeoConfig(raw, path.basename(file));
  if (!opts.file) cached = c;
  return c;
}

/** Las semillas para seedSondeoPreguntas (el orden del archivo es el orden inicial de cada juego). */
export function sondeoSeeds(cfg: SondeoConfig = loadSondeoConfig()): SondeoPreguntaInput[] {
  const orden = new Map<string, number>();
  return cfg.preguntas.map((p) => {
    const n = (orden.get(p.juego) ?? 0) + 1;
    orden.set(p.juego, n);
    return {
      juego: p.juego,
      clave: p.clave,
      texto: p.texto,
      ayuda: p.ayuda ?? null,
      tipo: p.tipo,
      opciones: p.opciones ?? [],
      unidad: p.unidad ?? null,
      detalle: p.detalle ?? null,
      esClave: !!p.esClave,
      orden: n,
    };
  });
}
