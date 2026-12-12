/**
 * Corrida M (interfaz) — la parte de la Agenda que también corre en el navegador (sin store ni config): la hoja
 * "Agendar" como estado puro, los payloads que mandan las tarjetas y los tipos serializables de "¿Cómo te fue?".
 * Solo importa ui/time (puro). La validación del servidor y lo que lee config está en ui.ts.
 *
 * Hoja "Agendar": dos toques. El tipo (Llamar, WhatsApp, Correo, Visita) y un atajo de fecha (Hoy / Mañana / En 3 días /
 * Próxima semana) ya devuelven el payload de la server action (hojaEnviar); hora y nota son opcionales y no bloquean.
 * "Elegir fecha" abre el selector y el envío va con el botón "Agendar".
 */
import { addDays, limaDateKey } from "../ui/time";

/** Los tipos de la hoja "Agendar", como botones grandes. */
export const AGENDAR_TIPOS = ["llamar", "whatsapp", "correo", "visita"] as const;
export type AgendarTipo = (typeof AGENDAR_TIPOS)[number];
export const AGENDAR_TIPO_LABEL: Record<AgendarTipo, string> = { llamar: "Llamar", whatsapp: "WhatsApp", correo: "Correo", visita: "Visita" };
export const AGENDAR_TIPO_ICONO: Record<AgendarTipo, string> = { llamar: "📞", whatsapp: "💬", correo: "✉️", visita: "📍" };

export type Atajo = "hoy" | "manana" | "en3" | "proxima_semana";
/** Un atajo de fecha o "fecha" (la elegida en el selector, AAAA-MM-DD). */
export type Cuando = Atajo | "fecha";
export const ATAJOS: { id: Atajo; etiqueta: string }[] = [
  { id: "hoy", etiqueta: "Hoy" },
  { id: "manana", etiqueta: "Mañana" },
  { id: "en3", etiqueta: "En 3 días" },
  { id: "proxima_semana", etiqueta: "Próxima semana" },
];

export interface CuandoInput {
  cuando: Cuando;
  /** AAAA-MM-DD, solo con cuando = "fecha". */
  fecha?: string | null;
  /** HH:mm opcional. */
  hora?: string | null;
}

export type AgendarOrigen = "ficha" | "match" | "pipeline" | "prospectos" | "agenda";

export interface AgendarPayload extends CuandoInput {
  companyId: number;
  tipo: AgendarTipo;
  nota?: string | null;
  origen: AgendarOrigen;
  /** Match Venta: el producto (la visita queda ligada a él, como siempre). */
  productCode?: string | null;
  /** Visita: lugar y técnico (lo de siempre). */
  lugar?: string | null;
  conTecnico?: boolean;
}

/** Lo que el botón "Agendar" le pasa a la hoja. */
export interface AgendarDestino {
  companyId: number;
  razonSocial: string;
  origen: AgendarOrigen;
  productCode?: string | null;
  /** Lo que se va a reemplazar ("Llamar · mié, 12 nov"): la hoja dice "Reemplaza: …". */
  reemplaza?: string | null;
  /** Tipo ya marcado al abrir (p. ej. Visita desde "Oportunidad sugerida"). */
  tipo?: AgendarTipo | null;
}

export interface HojaState {
  tipo: AgendarTipo | null;
  hora: string;
  nota: string;
  lugar: string;
  conTecnico: boolean;
  /** Tocó "Elegir fecha": se ve el selector de fecha y el botón Agendar. */
  eligiendo: boolean;
  fecha: string;
}

export type HojaEvento =
  | { type: "tipo"; tipo: AgendarTipo }
  | { type: "hora"; value: string }
  | { type: "nota"; value: string }
  | { type: "lugar"; value: string }
  | { type: "tecnico"; value: boolean }
  | { type: "elegir" }
  | { type: "fecha"; value: string }
  | { type: "reset"; tipo: AgendarTipo | null };

export function hojaInicial(tipo: AgendarTipo | null = null): HojaState {
  return { tipo, hora: "", nota: "", lugar: "", conTecnico: false, eligiendo: false, fecha: "" };
}

export function hojaReducer(s: HojaState, e: HojaEvento): HojaState {
  switch (e.type) {
    case "tipo":
      return { ...s, tipo: e.tipo };
    case "hora":
      return { ...s, hora: e.value.slice(0, 5) };
    case "nota":
      return { ...s, nota: e.value.slice(0, 300) };
    case "lugar":
      return { ...s, lugar: e.value.slice(0, 200) };
    case "tecnico":
      return { ...s, conTecnico: e.value };
    case "elegir":
      return { ...s, eligiendo: true };
    case "fecha":
      return { ...s, fecha: e.value.slice(0, 10) };
    case "reset":
      return hojaInicial(e.tipo);
  }
}

/**
 * El envío de la hoja: con el tipo elegido, tocar un atajo de fecha (o "Agendar" con la fecha elegida) devuelve el
 * payload de la server action. Sin tipo o sin fecha: { error }.
 */
export function hojaEnviar(s: HojaState, cuando: Cuando, base: Pick<AgendarDestino, "companyId" | "origen" | "productCode">): AgendarPayload | { error: string } {
  if (!s.tipo) return { error: "Elige primero qué vas a hacer: Llamar, WhatsApp, Correo o Visita." };
  if (cuando === "fecha" && !/^\d{4}-\d{2}-\d{2}$/.test(s.fecha)) return { error: "Elige la fecha." };
  const p: AgendarPayload = { companyId: base.companyId, tipo: s.tipo, cuando, origen: base.origen };
  if (cuando === "fecha") p.fecha = s.fecha;
  if (s.hora.trim()) p.hora = s.hora.trim();
  if (s.nota.trim()) p.nota = s.nota.trim();
  if (base.productCode) p.productCode = base.productCode;
  if (s.tipo === "visita") {
    if (s.lugar.trim()) p.lugar = s.lugar.trim();
    if (s.conTecnico) p.conTecnico = true;
  }
  return p;
}

// ── "¿Cómo te fue?" (serializable: lo arma el servidor con la config, lo pinta el cliente) ──

export interface SiguienteUi {
  tipo: string;
  /** AAAA-MM-DD */
  fecha: string;
}

export type PropuestaUi =
  | { kind: "paso"; siguiente: SiguienteUi; texto: string }
  | { kind: "elegir"; opciones: { id: string; etiqueta: string; siguiente: SiguienteUi | null; sinInteres: boolean }[]; texto: string }
  | { kind: "ninguna" };

export interface ResultadoUi {
  id: string;
  etiqueta: string;
  efectivo: boolean;
  sinRespuesta: boolean;
  /** "3.er intento de llamada sin respuesta" (solo en los sin respuesta). */
  intentoTexto: string | null;
  propuesta: PropuestaUi;
  /** Tras maxIntentos: cambiar de canal o soltar (nunca automático). */
  sugerencia: string | null;
}

export interface Opcion {
  id: string;
  etiqueta: string;
}

export interface ComoTeFue {
  resultados: ResultadoUi[];
  motivosPerdida: Opcion[];
}

/** Estado de "¿Cómo te fue?" en la tarjeta: resultado elegido, siguiente paso (propuesto o cambiado) y motivo. */
export interface ComoState {
  resultado: string | null;
  /** null = no agendar nada. */
  siguiente: ({ tipo: string } & CuandoInput) | null;
  sinInteres: boolean;
  motivo: string | null;
  /** Opción de "¿Qué sigue?" elegida (resultado efectivo). */
  opcion: string | null;
}

export function comoInicial(): ComoState {
  return { resultado: null, siguiente: null, sinInteres: false, motivo: null, opcion: null };
}

const sig = (s: SiguienteUi | null): ComoState["siguiente"] => (s ? { tipo: s.tipo, cuando: "fecha", fecha: s.fecha } : null);

export type ComoEvento =
  | { type: "resultado"; r: ResultadoUi }
  | { type: "opcion"; r: ResultadoUi; id: string }
  | { type: "motivo"; id: string }
  | { type: "tipo"; tipo: string }
  | { type: "cuando"; cuando: Cuando; fecha?: string }
  | { type: "sinSiguiente" };

/** Un toque en un resultado deja ya elegido el siguiente paso propuesto (si es "elegir", el primero de la lista). */
export function comoReducer(s: ComoState, e: ComoEvento): ComoState {
  switch (e.type) {
    case "resultado": {
      const p = e.r.propuesta;
      if (p.kind === "paso") return { resultado: e.r.id, siguiente: sig(p.siguiente), sinInteres: false, motivo: null, opcion: null };
      if (p.kind === "elegir") {
        const first = p.opciones.find((o) => !o.sinInteres) ?? null;
        return { resultado: e.r.id, siguiente: sig(first?.siguiente ?? null), sinInteres: false, motivo: null, opcion: first?.id ?? null };
      }
      return { resultado: e.r.id, siguiente: null, sinInteres: false, motivo: null, opcion: null };
    }
    case "opcion": {
      const p = e.r.propuesta;
      const o = p.kind === "elegir" ? p.opciones.find((x) => x.id === e.id) : undefined;
      if (!o) return s;
      return { ...s, opcion: o.id, sinInteres: o.sinInteres, motivo: o.sinInteres ? s.motivo : null, siguiente: o.sinInteres ? null : sig(o.siguiente) };
    }
    case "motivo":
      return { ...s, motivo: e.id };
    case "tipo":
      return { ...s, sinInteres: false, siguiente: { ...(s.siguiente ?? { cuando: "manana" as Cuando }), tipo: e.tipo } };
    case "cuando":
      return { ...s, siguiente: s.siguiente ? { tipo: s.siguiente.tipo, cuando: e.cuando, fecha: e.cuando === "fecha" ? (e.fecha ?? null) : null } : null };
    case "sinSiguiente":
      return { ...s, siguiente: null, opcion: null };
  }
}

/** Lo que manda "Guardar": null si falta el resultado (o el motivo de "Sin interés"). */
export function comoPayload(key: string, s: ComoState): CompletarPayload | null {
  if (!s.resultado) return null;
  if (s.sinInteres) return s.motivo ? { key, resultado: s.resultado, sinInteres: true, motivo: s.motivo, siguiente: null } : null;
  return { key, resultado: s.resultado, siguiente: s.siguiente };
}

// ── lo que manda la tarjeta ──

export interface CompletarPayload {
  /** AgendaTask.key ("na:<id>" o "<derivada>:<ref>"). */
  key: string;
  resultado?: string | null;
  motivo?: string | null;
  sinInteres?: boolean;
  nota?: string | null;
  siguiente?: ({ tipo: string } & CuandoInput) | null;
}

export interface PosponerPayload extends CuandoInput {
  key: string;
}

export interface NoFuiPayload {
  key: string;
  motivo: string;
  nueva?: CuandoInput | null;
}

/** Respuesta de las server actions de la Agenda (las llama el cliente; el texto se muestra tal cual). */
export interface AgendaRespuesta {
  ok: boolean;
  text: string;
  /** Tras un contacto efectivo: ofrecer completar el sondeo (nunca obligatorio). */
  sondeo?: { href: string; faltan: string[] } | null;
  /** Sugerencia tras N intentos: soltar la empresa. */
  soltar?: { companyId: number; texto: string } | null;
}

/** Texto corto de un día AAAA-MM-DD relativo a hoy ("Hoy", "Mañana", "lun 15 dic"). */
export function diaCorto(fecha: string, now: Date): string {
  if (fecha === limaDateKey(now)) return "Hoy";
  if (fecha === limaDateKey(addDays(now, 1))) return "Mañana";
  return new Intl.DateTimeFormat("es-PE", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${fecha}T12:00:00Z`));
}

/** Ordinal corto de la tarjeta: "2.º intento". */
export function intentoCorto(n: number): string | null {
  return n > 1 ? `${n}.${n === 1 || n === 3 ? "er" : "º"} intento` : null;
}
