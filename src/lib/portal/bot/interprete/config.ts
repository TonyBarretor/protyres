/**
 * Corrida T (parte C) — configuración del intérprete de lo no entendido (config/interprete.json). Sin archivo: los valores
 * por defecto. Las pruebas fijan la suya con __setInterpreteConfigForTests.
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

const Schema = z.looseObject({
  /** false: nunca llama al modelo (solo sugerencias por parecido). */
  activo: z.boolean().default(true),
  /** Si el modelo no responde antes, sugerencias por parecido. */
  tiempoLimiteMs: z.number().int().min(500).max(30_000).default(6000),
  /** Llamadas al modelo por día de Lima con propósito "interprete", además de los topes generales (limits). */
  topeDiario: z.looseObject({ porUsuario: z.number().int().min(0).default(40), global: z.number().int().min(0).default(150) }).prefault({}),
  maxTokens: z.number().int().min(64).max(2000).default(300),
  /** Nombres de empresas asignadas que van como contexto. */
  maxEmpresas: z.number().int().min(0).max(200).default(40),
  /** Caracteres del resumen de lo pendiente (las tres capas) que van como contexto. */
  maxResumen: z.number().int().min(0).max(4000).default(900),
});

export type InterpreteConfig = z.infer<typeof Schema>;

let cached: InterpreteConfig | null = null;
let override: InterpreteConfig | null = null;

export function interpreteConfigPath(): string {
  return process.env.INTERPRETE_CONFIG || path.join(process.cwd(), "config", "interprete.json");
}

export function parseInterpreteConfig(raw: unknown): InterpreteConfig {
  const parsed = Schema.safeParse(raw ?? {});
  if (!parsed.success) throw new Error(`config/interprete.json inválido: ${parsed.error.message}`);
  return parsed.data;
}

export function loadInterpreteConfig(): InterpreteConfig {
  if (override) return override;
  if (cached) return cached;
  const file = interpreteConfigPath();
  const raw = fs.existsSync(/* turbopackIgnore: true */ file) ? (JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")) as unknown) : {};
  cached = parseInterpreteConfig(raw);
  return cached;
}

/** Pruebas: configuración propia (parcial, sobre los valores por defecto); null vuelve al archivo. */
export function __setInterpreteConfigForTests(cfg: Partial<InterpreteConfig> | null): void {
  override = cfg ? parseInterpreteConfig(cfg) : null;
}
