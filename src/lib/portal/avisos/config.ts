/**
 * Corrida S — recordatorios de la Agenda (correo, notificaciones del teléfono y calendario). Valores por defecto de
 * config/portal.json → `avisos`; el administrador los cambia desde "Avisos" sin desplegar (portal_settings
 * `avisos:defaults`, ver prefs.ts) y cada usuario sus preferencias (`avisos:usuario:<id>`).
 *
 * Sin dependencias del resto del portal (lo importa config.ts).
 */
import { z } from "zod";

const Hora = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** Preferencias de un usuario (lo que puede tocar en "Avisos"). */
export const AvisosPrefsSchema = z.object({
  /** Correo de la mañana "Tu día" (8:00 de Lima, en el cron diario). */
  correoManana: z.boolean().default(true),
  /** Correo de cierre "¿Cómo te fue hoy?" con lo que quedó sin registrar. */
  correoCierre: z.boolean().default(true),
  /** Si registró todo: una línea de cierre con lo hecho (false: no se envía). */
  cierreSiTodoHecho: z.boolean().default(false),
  /**
   * Cómo llega la Agenda a su calendario. Excluyentes: una suscripción y una invitación del mismo evento son dos
   * calendarios distintos y el cliente mostraría el evento dos veces (el UID solo se compara dentro de un calendario).
   *   - "invitaciones": invitación por correo al agendar (lo de siempre: llega al instante).
   *   - "suscripcion": la dirección privada /api/calendario/<token>.ics (se actualiza sola, con retraso del proveedor).
   *   - "no": nada.
   */
  calendario: z.enum(["invitaciones", "suscripcion", "no"]).default("invitaciones"),
  /** Qué entra al calendario (por cualquiera de las dos vías): solo visitas (por defecto) o todo lo que tenga hora. */
  calendarioAlcance: z.enum(["visitas", "todo_con_hora"]).default("visitas"),
  /** Suscripción: tareas sin hora como eventos de día completo (apagado por defecto). */
  feedSinHora: z.boolean().default(false),
  /** Días sin avisos (0 = domingo … 6 = sábado). */
  diasSinAvisos: z.array(z.number().int().min(0).max(6)).default([0]),
  /** Notificaciones del teléfono, por tipo. */
  push: z
    .object({
      tareaConHora: z.boolean().default(true),
      comoTeFue: z.boolean().default(true),
      vencidas: z.boolean().default(true),
      tuDia: z.boolean().default(true),
      encuesta: z.boolean().default(true),
    })
    .prefault({}),
  /** Con el teléfono activo, recibir además por correo lo que ya llegó al teléfono (nunca los dos salvo que lo pida). */
  tambienPorCorreo: z.boolean().default(false),
  /** Si recibe el correo de la mañana, el resumen por WhatsApp de las 8:00 se abrevia a una línea con el enlace. */
  whatsappCorto: z.boolean().default(false),
  /** Corrida U: aviso semanal "Tienes N empresas asignadas sin contactar" (teléfono o correo). */
  sinContactar: z.boolean().default(true),
});
export type AvisosPrefs = z.infer<typeof AvisosPrefsSchema>;

/** Valores generales (los fija el administrador). */
export const AvisosSchema = z.looseObject({
  /** Interruptor general: false apaga todos los recordatorios (correo, teléfono y el aviso a la hora). */
  activo: z.boolean().default(true),
  /** Hora del correo de cierre (Lima). Solo se usa si hay una segunda tarea diaria; si no, va como primera sección de la mañana. */
  horaCierre: Hora.default("18:00"),
  /** Horario en que se notifica (Lima). */
  desde: Hora.default("07:00"),
  hasta: Hora.default("20:00"),
  /** Correos de Agenda por vendedor al día ("Tu día" y el cierre); los programados a la hora no cuentan. */
  topeCorreosDia: z.number().int().min(0).default(2),
  /** Notificaciones del teléfono por usuario al día. */
  topePushDia: z.number().int().min(0).default(12),
  /** Minutos antes de una tarea con hora; visitas aparte. */
  minutosAntes: z.number().int().min(0).default(10),
  minutosAntesVisita: z.number().int().min(0).default(60),
  /** Correo semanal al supervisor y al administrador (lunes por la mañana). */
  semanal: z.boolean().default(true),
  /** Atraso (días) desde el que una tarea sale resaltada en el correo semanal. */
  diasAtrasoEscalar: z.number().int().min(1).default(5),
  /**
   * Corrida U: el aviso aparte de atrasadas (teléfono o correo) sale cuando alguna lleva exactamente uno de estos días de
   * atraso y, pasado el último, cada `vencidasCadaDias` días (7: los días 7, 14, 21…; 0: nunca más). Siempre en una sola
   * notificación con todas las atrasadas. Si ese día ya salió "Tu día" (que las incluye), no sale.
   */
  vencidasDias: z.array(z.number().int().min(1)).default([1, 3]),
  vencidasCadaDias: z.number().int().min(0).default(7),
  /** Vigencia de los enlaces de un toque del correo (horas). */
  enlaceHoras: z.number().int().min(1).default(72),
  /** Preferencias por defecto de cada usuario (cada uno las cambia en "Avisos"). */
  prefs: AvisosPrefsSchema.prefault({}),
});
export type AvisosConfig = z.infer<typeof AvisosSchema>;

/**
 * Tipos de aviso (notifyUser). Las corridas siguientes agregan los suyos aquí. Corrida U: `sin_contactar` (semanal al
 * vendedor; se apaga con prefs.sinContactar) y `reparto` (el supervisor te asignó o quitó empresas de un reparto).
 * Corrida T (parte D): `pausa_vence` (un proceso en pausa del bot se descarta pronto: bot/pausa-vence.ts).
 */
export const AVISO_TIPOS = ["tu_dia", "cierre", "semanal", "tarea_con_hora", "como_te_fue", "vencidas", "encuesta", "prueba", "sin_contactar", "reparto", "pausa_vence"] as const;
export type AvisoTipo = (typeof AVISO_TIPOS)[number];

/** Correos de Agenda que cuentan para el tope diario. */
export const TIPOS_CON_TOPE_CORREO: readonly AvisoTipo[] = ["tu_dia", "cierre"];
