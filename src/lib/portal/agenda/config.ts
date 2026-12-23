/**
 * Corrida M — configuración de la próxima acción (config/portal.json → proximaAccion).
 *
 *  - tipos: etiqueta, ícono y si es un paso (contacto: Llamar, WhatsApp, Correo, Visita, Otro) o una tarea (cotización
 *    pendiente, seguimiento de cotización, pedido por registrar, sondeo, tarea libre, encuesta).
 *  - resultados por tipo de paso (lo que se registra con un toque en "¿Cómo te fue?").
 *  - efectivos: resultados que cuentan como contacto efectivo (cortan la racha de intentos).
 *  - sinRespuesta: resultados que suman un intento a la racha del mismo canal.
 *  - siguiente: resultado → el siguiente paso propuesto ({ tipo, enDias }, tipo "mismo" = el mismo canal) o "elegir"
 *    (se ofrecen las `opcionesElegir`). Un resultado sin regla no propone nada.
 *  - maxIntentos (4): tras esa cantidad de intentos sin respuesta del mismo canal se SUGIERE cambiar de canal o soltar la
 *    empresa; nunca se hace solo.
 *  - topeDiario (15): contactos que no son visita por día al planificar varios a la vez.
 *  - motivosPerdida / motivosNoFui: opciones de un toque.
 *
 * Sin importar ../config (que importa este archivo): la config cargada sale de agendaConfig() en settings.ts.
 */
import { z } from "zod";
import { NEXT_ACTION_PASOS, type NextActionPaso, type NextActionTipo } from "../store/types";

const Opcion = z.object({ id: z.string().min(1), etiqueta: z.string().min(1) });
export type AgendaOpcion = z.infer<typeof Opcion>;

const TipoConfig = z.object({ id: z.string().min(1), etiqueta: z.string().min(1), icono: z.string().default(""), paso: z.boolean().default(false) });
export type AgendaTipoConfig = z.infer<typeof TipoConfig>;

const Siguiente = z.union([z.literal("elegir"), z.object({ tipo: z.string().min(1), enDias: z.number().int().min(0).max(60) })]);
export type SiguienteRegla = z.infer<typeof Siguiente>;

const OpcionElegir = z.object({
  id: z.string().min(1),
  etiqueta: z.string().min(1),
  /** Tipo del siguiente paso; sin tipo = no agenda nada (p. ej. "Sin interés": pide el motivo). */
  tipo: z.string().optional(),
  enDias: z.number().int().min(0).max(60).default(0),
  /** "Sin interés": pide el motivo (motivosPerdida) y lo guarda en la oportunidad. */
  sinInteres: z.boolean().default(false),
});
export type OpcionElegir = z.infer<typeof OpcionElegir>;

const DEFAULT_TIPOS: AgendaTipoConfig[] = [
  { id: "llamar", etiqueta: "Llamar", icono: "📞", paso: true },
  { id: "whatsapp", etiqueta: "WhatsApp", icono: "💬", paso: true },
  { id: "correo", etiqueta: "Correo", icono: "✉️", paso: true },
  { id: "visita", etiqueta: "Visita", icono: "📍", paso: true },
  { id: "otro", etiqueta: "Otro", icono: "📝", paso: true },
  { id: "cotizacion", etiqueta: "Enviar cotización", icono: "🧾", paso: false },
  { id: "seguimiento_cotizacion", etiqueta: "Seguimiento de cotización", icono: "🔁", paso: false },
  { id: "pedido", etiqueta: "Registrar pedido", icono: "📦", paso: false },
  { id: "sondeo", etiqueta: "Completar sondeo", icono: "🧭", paso: false },
  { id: "libre", etiqueta: "Tarea", icono: "✅", paso: false },
  { id: "encuesta", etiqueta: "Llamar por encuesta", icono: "⭐", paso: false },
  // corrida T (A): pedido aprobado por correo; se repite hasta que llega el n° de OC (order/sin-oc.ts)
  { id: "pedir_oc", etiqueta: "Pedir OC", icono: "🧾", paso: false },
];

const DEFAULT_RESULTADOS: Record<string, AgendaOpcion[]> = {
  llamar: [
    { id: "contesto", etiqueta: "Contestó" },
    { id: "no_contesto", etiqueta: "No contestó" },
    { id: "numero_equivocado", etiqueta: "Número equivocado" },
    { id: "llamar_despues", etiqueta: "Pidió que llame después" },
  ],
  whatsapp: [
    { id: "enviado", etiqueta: "Enviado" },
    { id: "respondio", etiqueta: "Respondió" },
    { id: "sin_respuesta", etiqueta: "Sin respuesta" },
  ],
  correo: [
    { id: "enviado", etiqueta: "Enviado" },
    { id: "respondio", etiqueta: "Respondió" },
    { id: "sin_respuesta", etiqueta: "Sin respuesta" },
  ],
  visita: [
    { id: "realizada", etiqueta: "Realizada" },
    { id: "no_me_recibieron", etiqueta: "No me recibieron" },
    { id: "reprogramada", etiqueta: "Reprogramada" },
  ],
  otro: [{ id: "hecha", etiqueta: "Hecho" }],
};

export const ProximaAccionSchema = z.looseObject({
  tipos: z.array(TipoConfig).default(DEFAULT_TIPOS),
  resultados: z.record(z.string(), z.array(Opcion)).default(DEFAULT_RESULTADOS),
  efectivos: z.array(z.string()).default(["contesto", "respondio", "realizada"]),
  sinRespuesta: z.array(z.string()).default(["no_contesto", "sin_respuesta"]),
  siguiente: z.record(z.string(), Siguiente).default({
    no_contesto: { tipo: "mismo", enDias: 1 },
    llamar_despues: { tipo: "llamar", enDias: 1 },
    numero_equivocado: { tipo: "whatsapp", enDias: 0 },
    enviado: { tipo: "mismo", enDias: 2 },
    sin_respuesta: { tipo: "llamar", enDias: 1 },
    contesto: "elegir",
    respondio: "elegir",
    realizada: "elegir",
    no_me_recibieron: { tipo: "visita", enDias: 7 },
    reprogramada: { tipo: "visita", enDias: 1 },
    hecha: "elegir",
  }),
  opcionesElegir: z.array(OpcionElegir).default([
    { id: "visita", etiqueta: "Agendar visita", tipo: "visita", enDias: 2, sinInteres: false },
    { id: "cotizacion", etiqueta: "Enviar cotización", tipo: "cotizacion", enDias: 0, sinInteres: false },
    { id: "llamar_7", etiqueta: "Llamar en 7 días", tipo: "llamar", enDias: 7, sinInteres: false },
    { id: "sin_interes", etiqueta: "Sin interés", enDias: 0, sinInteres: true },
  ]),
  maxIntentos: z.number().int().min(1).max(20).default(4),
  topeDiario: z.number().int().min(1).max(200).default(15),
  /** Hora con la que se guarda una tarea sin hora (Lima). */
  horaSinHora: z.string().regex(/^\d{2}:\d{2}$/).default("09:00"),
  /** Tareas "Para avanzar" (sondeo / centro de compra) que muestra la Agenda a la vez. */
  maxTareasSondeo: z.number().int().min(0).max(50).default(5),
  /** Días que una visita pasada sin registro sigue en Atrasadas con "¿Fuiste?" (las más viejas ya no se preguntan). */
  diasFuiste: z.number().int().min(1).max(365).default(30),
  motivosPerdida: z.array(Opcion).default([
    { id: "precio", etiqueta: "Precio" },
    { id: "ya_tiene_proveedor", etiqueta: "Ya tiene proveedor" },
    { id: "marca", etiqueta: "Marca" },
    { id: "credito", etiqueta: "Crédito" },
    { id: "no_usa_medida", etiqueta: "No usa esa medida" },
    { id: "otro", etiqueta: "Otro" },
  ]),
  motivosNoFui: z.array(Opcion).default([
    { id: "cliente_cancelo", etiqueta: "El cliente canceló" },
    { id: "no_me_recibieron", etiqueta: "No me recibieron" },
    { id: "no_llegue", etiqueta: "No llegué" },
    { id: "otro", etiqueta: "Otro" },
  ]),
});

export type ProximaAccionConfig = z.infer<typeof ProximaAccionSchema>;

export function defaultProximaAccionConfig(over: Record<string, unknown> = {}): ProximaAccionConfig {
  return ProximaAccionSchema.parse(over);
}

export function isPaso(tipo: string): tipo is NextActionPaso {
  return (NEXT_ACTION_PASOS as readonly string[]).includes(tipo);
}

export function tipoConfig(cfg: ProximaAccionConfig, tipo: string): AgendaTipoConfig {
  return cfg.tipos.find((t) => t.id === tipo) ?? { id: tipo, etiqueta: tipo, icono: "", paso: isPaso(tipo) };
}

export function tipoLabel(cfg: ProximaAccionConfig, tipo: string): string {
  return tipoConfig(cfg, tipo).etiqueta;
}

export function isTipo(cfg: ProximaAccionConfig, tipo: unknown): tipo is NextActionTipo {
  return typeof tipo === "string" && cfg.tipos.some((t) => t.id === tipo);
}

/** Resultados de un toque del tipo (vacío en las tareas: se completan sin resultado). */
export function resultadosDe(cfg: ProximaAccionConfig, tipo: string): AgendaOpcion[] {
  return cfg.resultados[tipo] ?? [];
}

export function resultadoLabel(cfg: ProximaAccionConfig, tipo: string, resultado: string): string {
  return resultadosDe(cfg, tipo).find((r) => r.id === resultado)?.etiqueta ?? resultado;
}

export function motivoLabel(list: AgendaOpcion[], id: string | null | undefined): string | null {
  if (!id) return null;
  return list.find((m) => m.id === id)?.etiqueta ?? id;
}
