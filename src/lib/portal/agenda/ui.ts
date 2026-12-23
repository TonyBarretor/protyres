/**
 * Corrida M (interfaz del portal) — lo del lado del servidor que necesitan la Agenda, la hoja "Agendar" y "¿Cómo te
 * fue?" (puro; la parte que también corre en el navegador está en hoja.ts):
 *
 *  - parseAgendar / parseCompletar / parsePosponer / parseNoFui / parseCuando: validación (el payload viene del navegador).
 *  - resolverCuando: el atajo o la fecha elegida → { dueAt, conHora } en hora de Lima (sin fecha ni hora pasadas).
 *  - accionPrincipal: la UNA acción grande de cada tarjeta (ejecutar tel:/wa.me/mailto:, "Agregar contacto" si falta,
 *    registrar la visita, abrir lo que hay que completar o marcar hecha).
 *  - comoTeFue: los resultados de un toque con el siguiente paso ya elegido (regla de config), el contador de intentos y la
 *    sugerencia tras N intentos sin respuesta; serializable para el componente cliente.
 *  - estadoTarea: el estado con palabra (además del color).
 */
import { z } from "zod";
import { addDays, limaDateKey, limaStartOfDay } from "../ui/time";
import { resultadosDe, type ProximaAccionConfig } from "./config";
import { intentoTexto, proponerSiguiente, sugerenciaIntentos } from "./complete";
import { atajoDay, dueAtFor } from "./fechas";
import { AGENDAR_TIPOS, type AgendarPayload, type ComoTeFue, type CompletarPayload, type CuandoInput, type NoFuiPayload, type PosponerPayload, type PropuestaUi, type ResultadoUi } from "./hoja";
import type { AgendaTask } from "./select";

export * from "./hoja";

// ── validación (servidor) ──

const HORA = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const FECHA = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const CuandoSchema = z.object({
  cuando: z.enum(["hoy", "manana", "en3", "proxima_semana", "fecha"]),
  fecha: FECHA.nullish(),
  hora: z.union([HORA, z.literal("")]).nullish(),
});
const texto = (max: number) => z.string().trim().max(max).nullish();

const AgendarSchema = CuandoSchema.extend({
  companyId: z.number().int().positive(),
  tipo: z.enum(AGENDAR_TIPOS),
  nota: texto(300),
  origen: z.enum(["ficha", "match", "pipeline", "prospectos", "agenda"]),
  productCode: z.string().trim().regex(/^[A-Za-z0-9._-]{1,30}$/).nullish(),
  lugar: texto(200),
  conTecnico: z.boolean().optional(),
});

const KEY = z.string().regex(/^[a-z_]{2,30}:[0-9:A-Za-z._-]{1,80}$/);
const ID = z.string().regex(/^[a-z_]{1,40}$/);
const SiguienteSchema = CuandoSchema.extend({ tipo: ID });
const CompletarSchema = z.object({ key: KEY, resultado: ID.nullish(), motivo: ID.nullish(), sinInteres: z.boolean().optional(), nota: texto(300), siguiente: SiguienteSchema.nullish() });
const PosponerSchema = CuandoSchema.extend({ key: KEY, nota: texto(300) });
const NoFuiSchema = z.object({ key: KEY, motivo: ID, nueva: CuandoSchema.nullish() });

export function parseAgendar(raw: unknown): AgendarPayload | null {
  const r = AgendarSchema.safeParse(raw);
  return r.success ? (r.data as AgendarPayload) : null;
}

export function parseCuando(raw: unknown): CuandoInput | null {
  const r = CuandoSchema.safeParse(raw);
  return r.success ? (r.data as CuandoInput) : null;
}

export function parseCompletar(raw: unknown): CompletarPayload | null {
  const r = CompletarSchema.safeParse(raw);
  return r.success ? (r.data as CompletarPayload) : null;
}

export function parsePosponer(raw: unknown): PosponerPayload | null {
  const r = PosponerSchema.safeParse(raw);
  return r.success ? (r.data as PosponerPayload) : null;
}

export function parseNoFui(raw: unknown): NoFuiPayload | null {
  const r = NoFuiSchema.safeParse(raw);
  return r.success ? (r.data as NoFuiPayload) : null;
}

/** "na:12" → 12; una derivada → null. */
export function actionIdOfKey(key: string): number | null {
  const m = /^na:(\d{1,12})$/.exec(key);
  return m ? Number(m[1]) : null;
}

/** El atajo o la fecha elegida → instante (Lima). Fecha pasada u hora ya pasada: error. */
export function resolverCuando(c: CuandoInput, now: Date, horaSinHora = "09:00"): { dueAt: Date; conHora: boolean } | { error: string } {
  const today = limaDateKey(now);
  let day: string;
  if (c.cuando === "fecha") {
    if (!c.fecha || !/^\d{4}-\d{2}-\d{2}$/.test(c.fecha)) return { error: "Elige la fecha." };
    if (c.fecha < today) return { error: "Esa fecha ya pasó." };
    if (c.fecha > limaDateKey(addDays(now, 366))) return { error: "Elige una fecha dentro del próximo año." };
    day = c.fecha;
  } else day = limaDateKey(atajoDay(c.cuando, now));
  const r = dueAtFor(day, c.hora || null, horaSinHora);
  if (!r) return { error: "Fecha u hora no válida." };
  if (r.conHora && r.dueAt.getTime() < now.getTime() - 5 * 60_000) return { error: "Esa hora ya pasó: elige otra." };
  return r;
}

// ── la acción principal de la tarjeta ──

export type AccionPrincipal =
  | { kind: "ejecutar"; href: string; label: string; destino: string | null; externo: boolean }
  | { kind: "agregar_contacto"; href: string; label: string; falta: string }
  | { kind: "visita"; label: string }
  | { kind: "abrir"; href: string; label: string }
  | { kind: "hecho"; label: string };

const EJECUTAR: Record<string, string> = { llamar: "Llamar", encuesta: "Llamar", whatsapp: "Abrir WhatsApp", correo: "Escribir correo" };
const FALTA: Record<string, string> = { telefono: "teléfono", celular: "celular", correo: "correo" };

export function accionPrincipal(t: Pick<AgendaTask, "tipo" | "companyId" | "href" | "link" | "fuiste">): AccionPrincipal {
  if (t.tipo === "visita") return { kind: "visita", label: t.fuiste ? "¿Fuiste?" : "Registrar visita" };
  if (t.link) {
    if (t.link.href) return { kind: "ejecutar", href: t.link.href, label: EJECUTAR[t.tipo] ?? "Abrir", destino: t.link.destino, externo: t.link.href.startsWith("https://") };
    if (t.link.falta && t.companyId !== null) return { kind: "agregar_contacto", href: `/portal/empresas/${t.companyId}#personas`, label: "Agregar contacto", falta: FALTA[t.link.falta] ?? t.link.falta };
  }
  if (t.tipo === "sondeo" && t.href) return { kind: "abrir", href: t.href, label: "Completar" };
  if (t.tipo === "pedido") return { kind: "hecho", label: "Ya lo registré" };
  if (t.tipo === "pedir_oc") return { kind: "hecho", label: "Ya la pedí" };
  if (t.tipo === "cotizacion") return { kind: "hecho", label: "Ya la envié" };
  if (t.tipo === "seguimiento_cotizacion") return { kind: "hecho", label: "Ya hice el seguimiento" };
  return { kind: "hecho", label: "Hecho" };
}

/** Las tareas cuyo cierre pide "¿Cómo te fue?" (tienen resultados de un toque). Visita va con Realizada · No fui · Reprogramar. */
export function pideResultado(cfg: ProximaAccionConfig, tipo: string): boolean {
  return tipo !== "visita" && resultadosDe(cfg, tipo).length > 0;
}

/** Los resultados de un toque de la tarea, cada uno con su siguiente paso ya elegido (editable en la tarjeta). */
export function comoTeFue(cfg: ProximaAccionConfig, t: Pick<AgendaTask, "tipo" | "intento">, now: Date): ComoTeFue {
  const resultados = resultadosDe(cfg, t.tipo).map((r): ResultadoUi => {
    const p = proponerSiguiente(cfg, { tipo: t.tipo, intento: t.intento }, r.id, now);
    const sinRespuesta = cfg.sinRespuesta.includes(r.id);
    let propuesta: PropuestaUi;
    if (p.kind === "paso") propuesta = { kind: "paso", siguiente: { tipo: p.tipo, fecha: limaDateKey(p.dueAt) }, texto: p.texto };
    else if (p.kind === "elegir")
      propuesta = {
        kind: "elegir",
        texto: p.texto,
        opciones: p.opciones.map((o) => ({ id: o.id, etiqueta: o.etiqueta, sinInteres: o.sinInteres, siguiente: o.tipo ? { tipo: o.tipo, fecha: limaDateKey(addDays(limaStartOfDay(now), o.enDias)) } : null })),
      };
    else propuesta = { kind: "ninguna" };
    return {
      id: r.id,
      etiqueta: r.etiqueta,
      efectivo: cfg.efectivos.includes(r.id),
      sinRespuesta,
      intentoTexto: sinRespuesta ? intentoTexto(cfg, t.tipo, t.intento) : null,
      propuesta,
      sugerencia: sugerenciaIntentos(cfg, t.tipo, t.intento, r.id)?.texto ?? null,
    };
  });
  return { resultados, motivosPerdida: cfg.motivosPerdida };
}

/** Estado con palabra (además del color): Atrasada · 3 días, Hoy, Mañana, Hecha, No realizada… */
export function estadoTarea(t: Pick<AgendaTask, "estado" | "atrasada" | "diasAtraso" | "dueAt">, now: Date): { clase: "atrasada" | "hoy" | "proxima" | "hecha" | "no"; texto: string } {
  if (t.estado === "hecha") return { clase: "hecha", texto: "Hecha" };
  if (t.estado === "no_realizada") return { clase: "no", texto: "No realizada" };
  if (t.estado !== "pendiente") return { clase: "no", texto: t.estado === "reprogramada" ? "Reprogramada" : t.estado === "reemplazada" ? "Reemplazada" : "Cancelada" };
  if (t.atrasada) return { clase: "atrasada", texto: t.diasAtraso === 0 ? "Atrasada · hoy" : `Atrasada · ${t.diasAtraso} ${t.diasAtraso === 1 ? "día" : "días"}` };
  const k = limaDateKey(t.dueAt);
  if (k === limaDateKey(now)) return { clase: "hoy", texto: "Hoy" };
  if (k === limaDateKey(addDays(now, 1))) return { clase: "proxima", texto: "Mañana" };
  return { clase: "proxima", texto: "Próxima" };
}
