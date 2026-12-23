/**
 * Corrida T (parte C) — la llamada al modelo del intérprete: structuredCall (medido, propósito "interprete") con una salida
 * CERRADA (una herramienta con enum de tipos y de comandos), con tiempo límite y tope diario propio (config/interprete.json).
 *
 * Contexto que recibe (y nada más): el catálogo de comandos que el rol puede usar, con ejemplos; el paso en curso (qué se
 * preguntó, qué falta); la última empresa mencionada; los nombres de las empresas asignadas al vendedor; y un resumen
 * corto de lo pendiente de ESE vendedor (las tres capas: chat, Agenda, ficha). Nunca precios, costos, márgenes ni stock:
 * el modelo no los ve y no puede redactarlos (la salida no tiene dónde ponerlos; lo que muestra el bot sale de los
 * comandos). El mensaje y los nombres van como DATO (llm/data-block.ts).
 */
import { llmAvailable, structuredCall } from "../../../llm/client";
import { dataBlock, dataName, dataRule } from "../../../llm/data-block";
import { clipForModel, maxTokensFor, purposeCapReached, UsageCapExceeded } from "../../../guard/usage";
import { CANALES, TIPOS_CLIENTE, type CatalogEntry } from "./catalogo";
import type { InterpreteConfig } from "./config";
import type { ComandoModelo } from "./validar";

export const INTERPRETE_PURPOSE = "interprete";
export const INTERPRETE_TOOL = "interpretar_mensaje";

export type TipoSalida = "comando" | "respuesta" | "aclaracion" | "fuera_de_tema" | "no_se";

export interface SalidaModelo {
  tipo: TipoSalida;
  comando?: ComandoModelo | null;
  respuesta?: string | null;
  opciones?: ComandoModelo[] | null;
}

export interface ContextoModelo {
  catalogo: CatalogEntry[];
  /** "pedido de ZBUSS (falta fecha de entrega)" o null. */
  paso: string | null;
  ultimaEmpresa: string | null;
  empresas: string[];
  resumen: string | null;
}

const ARG_LABEL: Record<string, string> = { empresa: "empresa", fecha: "fecha", medida: "medida", texto: "texto", canal: "canal", tipoCliente: "tipo_cliente" };

function catalogoTexto(cat: CatalogEntry[]): string {
  return cat
    .map((c) => {
      const req = c.requiere.map((a) => ARG_LABEL[a]);
      const opt = (c.opcionales ?? []).map((a) => `${ARG_LABEL[a]}?`);
      const args = [...req, ...opt];
      return `- ${c.name}: ${c.descripcion}${args.length ? ` Args: ${args.join(", ")}.` : ""} Ej.: ${c.ejemplos.map((e) => `«${e}»`).join("; ")}`;
    })
    .join("\n");
}

export function systemPrompt(cat: CatalogEntry[]): string {
  return [
    "Eres el intérprete del bot de WhatsApp de 360 Tyres (llantas para flotas, Perú). Las reglas del bot no entendieron el mensaje de un vendedor. Tu única tarea: decir cuál de estas cosas es.",
    "1. comando: uno del catálogo, con sus argumentos tal como los dijo el vendedor (empresa = el nombre que usó, o la última empresa si dice «su», «le», «esa»; fecha = sus palabras: «mañana a las 10», «el viernes»; canal = llamar, whatsapp o correo).",
    "2. respuesta: la respuesta al paso en curso, en pocas palabras y normalizada («sí», «no», la fecha, el nombre). Solo si hay paso en curso y el mensaje lo responde.",
    "3. aclaracion: si dudas entre 2 o 3 comandos, ponlos en opciones (máximo 3).",
    "4. fuera_de_tema: no tiene que ver con el trabajo de ventas.",
    "5. no_se: no hay forma razonable de saberlo.",
    "Nunca inventes datos: ni números, ni nombres, ni fechas, ni precios, ni stock. Si el vendedor no dijo un argumento obligatorio, deja ese campo en null.",
    "Catálogo (nombre: qué hace. Args. Ejemplos):",
    catalogoTexto(cat),
    dataRule(["contexto", "mensaje"]),
  ].join("\n");
}

export function contextoTexto(c: ContextoModelo): string {
  const lines = [
    `Paso en curso: ${c.paso ? dataName(c.paso, 200) : "ninguno"}`,
    `Última empresa mencionada: ${c.ultimaEmpresa ? dataName(c.ultimaEmpresa) : "ninguna"}`,
    `Empresas asignadas al vendedor: ${c.empresas.length ? c.empresas.map((e) => dataName(e, 60)).join("; ") : "ninguna"}`,
  ];
  if (c.resumen) lines.push(`Lo pendiente del vendedor:\n${c.resumen}`);
  return lines.join("\n");
}

export function salidaSchema(cat: CatalogEntry[]): Record<string, unknown> {
  const nullableStr = { type: ["string", "null"] };
  const comando = {
    type: "object",
    properties: {
      nombre: { type: "string", enum: cat.map((c) => c.name) },
      empresa: nullableStr,
      fecha: nullableStr,
      medida: nullableStr,
      texto: nullableStr,
      canal: { type: ["string", "null"], enum: [...CANALES, null] },
      tipo_cliente: { type: ["string", "null"], enum: [...TIPOS_CLIENTE, null] },
    },
    required: ["nombre"],
    additionalProperties: false,
  };
  return {
    type: "object",
    properties: {
      tipo: { type: "string", enum: ["comando", "respuesta", "aclaracion", "fuera_de_tema", "no_se"] },
      comando: { ...comando, description: "solo con tipo comando" },
      respuesta: { type: ["string", "null"], description: "solo con tipo respuesta" },
      opciones: { type: "array", maxItems: 3, items: comando, description: "solo con tipo aclaracion" },
    },
    required: ["tipo"],
    additionalProperties: false,
  };
}

export type Llamada = { ok: true; salida: SalidaModelo } | { ok: false; motivo: "sin_modelo" | "apagado" | "tope" | "tiempo" | "error" | "salida_invalida"; detalle?: string };

const TIPOS = new Set<TipoSalida>(["comando", "respuesta", "aclaracion", "fuera_de_tema", "no_se"]);

function leerSalida(raw: unknown): SalidaModelo | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.tipo !== "string" || !TIPOS.has(r.tipo as TipoSalida)) return null;
  const cmd = (v: unknown): ComandoModelo | null => (v && typeof v === "object" && typeof (v as ComandoModelo).nombre === "string" ? (v as ComandoModelo) : null);
  return {
    tipo: r.tipo as TipoSalida,
    comando: cmd(r.comando),
    respuesta: typeof r.respuesta === "string" ? r.respuesta : null,
    opciones: Array.isArray(r.opciones) ? r.opciones.map(cmd).filter((x): x is ComandoModelo => !!x).slice(0, 3) : [],
  };
}

/** Llama al modelo (o dice por qué no). Nunca lanza. */
export async function llamarModelo(texto: string, ctx: ContextoModelo, cfg: InterpreteConfig): Promise<Llamada> {
  if (!cfg.activo) return { ok: false, motivo: "apagado" };
  if (!llmAvailable()) return { ok: false, motivo: "sin_modelo" };
  try {
    const cap = await purposeCapReached(INTERPRETE_PURPOSE, cfg.topeDiario);
    if (cap) return { ok: false, motivo: "tope", detalle: `${cap.scope} ${cap.used}/${cap.limit}` };
  } catch {
    // sin poder leer el consumo se sigue (el medidor general igual comprueba sus topes)
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tiempo = new Promise<"tiempo">((resolve) => {
    timer = setTimeout(() => resolve("tiempo"), cfg.tiempoLimiteMs);
  });
  try {
    const call = structuredCall<unknown>({
      purpose: INTERPRETE_PURPOSE,
      system: systemPrompt(ctx.catalogo),
      content: [{ type: "text", text: `${dataBlock("contexto", contextoTexto(ctx))}\n${dataBlock("mensaje", clipForModel(texto, 500))}` }],
      toolName: INTERPRETE_TOOL,
      toolDescription: "Clasifica el mensaje del vendedor en una salida cerrada.",
      inputSchema: salidaSchema(ctx.catalogo),
      maxTokens: maxTokensFor(INTERPRETE_PURPOSE, cfg.maxTokens),
    });
    // si vence el tiempo, la llamada sigue sola (queda medida); su error ya no importa
    call.catch(() => undefined);
    const res = await Promise.race([call, tiempo]);
    if (res === "tiempo") return { ok: false, motivo: "tiempo" };
    if (res === null) return { ok: false, motivo: "sin_modelo" };
    const salida = leerSalida(res);
    return salida ? { ok: true, salida } : { ok: false, motivo: "salida_invalida" };
  } catch (err) {
    if (err instanceof UsageCapExceeded) return { ok: false, motivo: "tope", detalle: err.message };
    return { ok: false, motivo: "error", detalle: (err as Error).message };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
