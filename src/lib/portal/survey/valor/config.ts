/**
 * Corrida N — encuesta de valor: preguntas, opciones, textos y límites (config/encuesta-valor.json), validados con zod.
 * Los id son lo que se guarda en value_survey_responses.answers; las etiquetas se pueden cambiar sin tocar respuestas.
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

const Opcion = z.object({ id: z.string().regex(/^[a-z_]{1,30}$/), label: z.string().min(1) });
const Opciones = z.array(Opcion).min(2);

function idsUnicos(list: { id: string }[]): boolean {
  return new Set(list.map((o) => o.id)).size === list.length;
}

const ValorConfigSchema = z.object({
  encabezado: z.string().min(1),
  pieDatos: z.string().min(1),
  mensajeFinal: z.string().min(1),
  preguntas: z.object({
    cargo: z.object({ texto: z.string().min(1), opciones: Opciones.refine(idsUnicos) }),
    mas: z.object({ texto: z.string().min(1), elegir: z.number().int().min(1).max(5) }),
    menos: z.object({ texto: z.string().min(1), elegir: z.number().int().min(1).max(5) }),
    notas: z.object({ texto: z.string().min(1), escala: z.record(z.string(), z.string()) }),
    primeraVez: z.object({ texto: z.string().min(1), opciones: Opciones.refine(idsUnicos) }),
    competencia: z.object({ texto: z.string().min(1), comparacionTexto: z.string().min(1), filas: Opciones, valores: Opciones }),
    participacion: z.object({ texto: z.string().min(1), opciones: Opciones.refine(idsUnicos) }),
    masCompra: z.object({ texto: z.string().min(1), elegir: z.number().int().min(1).max(5), opciones: Opciones.refine(idsUnicos) }),
    nps: z.object({ texto: z.string().min(1), porque: z.string().min(1), extremos: z.tuple([z.string(), z.string()]) }),
    extranaria: z.object({ texto: z.string().min(1) }),
    mide: z.object({ texto: z.string().min(1), opciones: Opciones.refine(idsUnicos) }),
    inspeccion: z.object({ texto: z.string().min(1), opciones: Opciones }),
  }),
  atributos: z.array(Opcion.extend({ corto: z.string().min(1) })).min(5).refine(idsUnicos, "atributos con id repetido"),
  limites: z.object({ maxTextoCorto: z.number().int().min(20).max(2000), maxEmpresaTexto: z.number().int().min(11).max(300) }),
  invitaciones: z.object({
    grupoCco: z.number().int().min(1).max(500),
    avisoCco: z.number().int().min(1).max(500),
    maxMailto: z.number().int().min(1).max(100),
    recordatorioDias: z.number().int().min(1).max(60),
    envioDirecto: z.boolean(),
    asunto: z.string().min(1),
    asuntoRecordatorio: z.string().min(1),
    /**
     * Firma de la invitación (PortalUser no tiene cargo): `cargoPorUsuario` (WhatsApp del usuario, solo dígitos -> cargo)
     * manda; si no, `cargoPorRol`. Opcionales: sin ellos, "Asesor comercial".
     */
    cargoPorRol: z.record(z.string(), z.string().min(1)).default({}),
    cargoPorUsuario: z.record(z.string(), z.string().min(1)).default({}),
  }),
  resultados: z.object({
    minSegmento: z.number().int().min(1).max(100),
    corteImportancia: z.number().min(-100).max(100),
    corteNota: z.number().min(1).max(5),
  }),
});

export type ValorConfig = z.infer<typeof ValorConfigSchema>;
export type ValorAtributo = ValorConfig["atributos"][number];

export function valorConfigPath(): string {
  return process.env.ENCUESTA_VALOR_CONFIG || path.join(process.cwd(), "config", "encuesta-valor.json");
}

export function parseValorConfig(raw: unknown, source = "config/encuesta-valor.json"): ValorConfig {
  const parsed = ValorConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`${source} inválido: ${parsed.error.message}`);
  const c = parsed.data;
  if (c.preguntas.mas.elegir + c.preguntas.menos.elegir > c.atributos.length) throw new Error(`${source} inválido: hay menos atributos que elecciones (más + menos)`);
  return c;
}

let cached: ValorConfig | null = null;

export function loadValorConfig(opts: { file?: string; force?: boolean } = {}): ValorConfig {
  if (cached && !opts.force && !opts.file) return cached;
  const file = opts.file ?? valorConfigPath();
  const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")) as unknown;
  const c = parseValorConfig(raw, path.basename(file));
  if (!opts.file) cached = c;
  return c;
}

export function atributoLabel(id: string, cfg: ValorConfig = loadValorConfig()): string {
  return cfg.atributos.find((a) => a.id === id)?.label ?? id;
}

export function atributoCorto(id: string, cfg: ValorConfig = loadValorConfig()): string {
  return cfg.atributos.find((a) => a.id === id)?.corto ?? id;
}

/** Etiqueta de una opción de una pregunta con `opciones` (o el id si no está). */
export function opcionLabel(
  pregunta: "cargo" | "primeraVez" | "participacion" | "masCompra" | "mide" | "inspeccion",
  id: string,
  cfg: ValorConfig = loadValorConfig(),
): string {
  return cfg.preguntas[pregunta].opciones.find((o) => o.id === id)?.label ?? id;
}
