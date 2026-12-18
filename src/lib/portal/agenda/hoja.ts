/**
 * Corrida M (interfaz) — la parte de la Agenda que también corre en el navegador (sin store ni config): la hoja
 * "Agendar" como estado puro, los payloads que mandan las tarjetas y los tipos serializables de "¿Cómo te fue?".
 * Solo importa ui/time (puro). La validación del servidor y lo que lee config está en ui.ts.
 *
 * Hoja "Agendar" (corrida U: un solo formulario en Agenda, ficha y Prospectos, también para reprogramar): el tipo
 * (Llamar, WhatsApp, Correo, Visita), **Cuándo** (Hoy, Mañana, En 3 días, Próxima semana, Otra fecha), **Hora** siempre a
 * la vista (En 1 hora, 9:00, 11:00, 15:00, 17:00, Sin hora, Otra hora; hora de Lima), **Nota** y el botón "Agendar" al
 * final (hojaEnviar). Cuándo y Hora son un estado propio (CuandoHora) que reutilizan las tarjetas de la Agenda.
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

// ── Corrida U: Cuándo y Hora (el formulario único de agendar / reprogramar / nueva fecha) ──

/** Cuándo: los atajos y "Otra fecha" (abre el calendario). Cada uno una sola vez: lo elegido se marca en su chip. */
export const CUANDO_CHIPS: { id: Cuando; etiqueta: string }[] = [...ATAJOS, { id: "fecha", etiqueta: "Otra fecha" }];

export type HoraChip = "en1h" | "09:00" | "11:00" | "15:00" | "17:00" | "sin" | "otra";
/** Hora (de Lima): siempre a la vista, justo debajo de Cuándo. */
export const HORA_CHIPS: { id: HoraChip; etiqueta: string }[] = [
  { id: "en1h", etiqueta: "En 1 hora" },
  { id: "09:00", etiqueta: "9:00" },
  { id: "11:00", etiqueta: "11:00" },
  { id: "15:00", etiqueta: "15:00" },
  { id: "17:00", etiqueta: "17:00" },
  { id: "sin", etiqueta: "Sin hora" },
  { id: "otra", etiqueta: "Otra hora" },
];
const HORA_FIJA = new Set<string>(["09:00", "11:00", "15:00", "17:00"]);

export interface CuandoHora {
  cuando: Cuando | null;
  /** AAAA-MM-DD, con cuando = "fecha". */
  fecha: string;
  /** HH:mm de Lima ("" = sin hora). */
  hora: string;
  horaChip: HoraChip;
  /** "Sin nueva fecha" / "No agendar nada" (solo donde se ofrece). */
  ninguna: boolean;
}

export type CuandoHoraEvento =
  | { type: "cuando"; cuando: Cuando }
  | { type: "fecha"; value: string }
  | { type: "horaChip"; chip: HoraChip; now: Date }
  | { type: "hora"; value: string }
  | { type: "ninguna" };

const DIA_RE = /^\d{4}-\d{2}-\d{2}$/;
const LIMA_MS = 5 * 3600_000;

/** El día (AAAA-MM-DD de Lima) de un atajo, como atajoDay del servidor (fechas.ts). Próxima semana = el lunes siguiente. */
export function atajoKey(a: Atajo, now: Date): string {
  const today = limaDateKey(now);
  if (a === "hoy") return today;
  if (a === "manana") return limaDateKey(addDays(now, 1));
  if (a === "en3") return limaDateKey(addDays(now, 3));
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0 domingo
  return limaDateKey(addDays(now, ((8 - dow) % 7) || 7));
}

export function cuandoHoraInicial(c: CuandoInput | null = null, o: { ninguna?: boolean } = {}): CuandoHora {
  const hora = c?.hora?.trim().slice(0, 5) ?? "";
  return {
    cuando: c?.cuando ?? null,
    fecha: c?.cuando === "fecha" ? (c.fecha ?? "") : "",
    hora,
    horaChip: !hora ? "sin" : HORA_FIJA.has(hora) ? (hora as HoraChip) : "otra",
    ninguna: !c && !!o.ninguna,
  };
}

/** "HH:mm" de Lima dentro de 60 minutos, redondeado hacia arriba a 5 minutos, y su día. */
function enUnaHora(now: Date): { dia: string; hora: string } {
  const t = Math.ceil((now.getTime() + 60 * 60_000) / 300_000) * 300_000;
  return { dia: limaDateKey(new Date(t)), hora: new Date(t - LIMA_MS).toISOString().slice(11, 16) };
}

export function cuandoHoraReducer(s: CuandoHora, e: CuandoHoraEvento): CuandoHora {
  switch (e.type) {
    case "cuando":
      // "En 1 hora" era para hoy: en otro día se conserva la hora, como "Otra hora"
      return { ...s, cuando: e.cuando, ninguna: false, horaChip: s.horaChip === "en1h" ? "otra" : s.horaChip };
    case "fecha":
      return { ...s, cuando: "fecha", fecha: e.value.slice(0, 10), ninguna: false };
    case "horaChip": {
      if (e.chip === "sin") return { ...s, hora: "", horaChip: "sin" };
      if (e.chip === "otra") return { ...s, horaChip: "otra" };
      if (e.chip === "en1h") {
        const h = enUnaHora(e.now);
        return { ...s, ninguna: false, cuando: h.dia === limaDateKey(e.now) ? "hoy" : "manana", fecha: "", hora: h.hora, horaChip: "en1h" };
      }
      return { ...s, hora: e.chip, horaChip: e.chip };
    }
    case "hora":
      return { ...s, hora: e.value.slice(0, 5), horaChip: "otra" };
    case "ninguna":
      return { ...s, ninguna: true };
  }
}

/** El día elegido (AAAA-MM-DD de Lima) o null. */
export function diaElegido(s: CuandoHora, now: Date): string | null {
  if (s.ninguna || !s.cuando) return null;
  if (s.cuando === "fecha") return DIA_RE.test(s.fecha) ? s.fecha : null;
  return atajoKey(s.cuando, now);
}

/** El chip de Cuándo que se ve marcado: una fecha del calendario que coincide con un atajo marca ese atajo. */
export function cuandoMarcado(s: CuandoHora, now: Date): Cuando | null {
  if (s.ninguna || !s.cuando) return null;
  if (s.cuando !== "fecha") return s.cuando;
  if (!DIA_RE.test(s.fecha)) return "fecha";
  return ATAJOS.find((a) => atajoKey(a.id, now) === s.fecha)?.id ?? "fecha";
}

/** El texto del chip "Otra fecha": el día elegido solo si no es el de un atajo (así no hay dos "Mañana"). */
export function etiquetaOtraFecha(s: CuandoHora, now: Date): string {
  return cuandoMarcado(s, now) === "fecha" && DIA_RE.test(s.fecha) ? diaCorto(s.fecha, now) : "Otra fecha";
}

/** Una hora fija que hoy ya pasó (no se puede elegir). */
export function horaChipPasada(chip: HoraChip, s: CuandoHora, now: Date): boolean {
  if (!HORA_FIJA.has(chip)) return false;
  if (diaElegido(s, now) !== limaDateKey(now)) return false;
  return new Date(now.getTime() - LIMA_MS).toISOString().slice(11, 16) >= chip;
}

/** Lo que va a la server action: el cuándo (con su hora), null con "Sin nueva fecha", o el error que se muestra. */
export function cuandoHoraPayload(s: CuandoHora): CuandoInput | null | { error: string } {
  if (s.ninguna) return null;
  if (!s.cuando) return { error: "Elige cuándo." };
  if (s.cuando === "fecha" && !DIA_RE.test(s.fecha)) return { error: "Elige la fecha." };
  if (s.horaChip === "otra" && !/^\d{2}:\d{2}$/.test(s.hora)) return { error: "Elige la hora o toca «Sin hora»." };
  const c: CuandoInput = { cuando: s.cuando };
  if (s.cuando === "fecha") c.fecha = s.fecha;
  if (s.hora) c.hora = s.hora;
  return c;
}

export interface HojaState extends CuandoHora {
  tipo: AgendarTipo | null;
  nota: string;
  lugar: string;
  conTecnico: boolean;
}

export type HojaEvento =
  | CuandoHoraEvento
  | { type: "tipo"; tipo: AgendarTipo }
  | { type: "nota"; value: string }
  | { type: "lugar"; value: string }
  | { type: "tecnico"; value: boolean }
  | { type: "reset"; tipo: AgendarTipo | null };

export function hojaInicial(tipo: AgendarTipo | null = null): HojaState {
  return { ...cuandoHoraInicial(), tipo, nota: "", lugar: "", conTecnico: false };
}

export function hojaReducer(s: HojaState, e: HojaEvento): HojaState {
  switch (e.type) {
    case "tipo":
      return { ...s, tipo: e.tipo };
    case "nota":
      return { ...s, nota: e.value.slice(0, 300) };
    case "lugar":
      return { ...s, lugar: e.value.slice(0, 200) };
    case "tecnico":
      return { ...s, conTecnico: e.value };
    case "reset":
      return hojaInicial(e.tipo);
    default:
      return { ...s, ...cuandoHoraReducer(s, e) };
  }
}

/**
 * El envío de la hoja (botón "Agendar", al final): con el tipo, el cuándo y la hora elegidos devuelve el payload de la
 * server action. Sin tipo, sin cuándo o con "Otra hora" vacía: { error }.
 */
export function hojaEnviar(s: HojaState, base: Pick<AgendarDestino, "companyId" | "origen" | "productCode">): AgendarPayload | { error: string } {
  if (!s.tipo) return { error: "Elige primero qué vas a hacer: Llamar, WhatsApp, Correo o Visita." };
  const c = cuandoHoraPayload(s);
  if (!c) return { error: "Elige cuándo." };
  if ("error" in c) return c;
  const p: AgendarPayload = { companyId: base.companyId, tipo: s.tipo, cuando: c.cuando, origen: base.origen };
  if (c.fecha) p.fecha = c.fecha;
  if (c.hora) p.hora = c.hora;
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
  | { type: "cuando"; cuando: Cuando; fecha?: string; hora?: string | null }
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
    case "cuando": {
      // corrida U: con la hora del formulario; tras "No agendar nada", elegir un día vuelve a agendar (llamar por defecto)
      const sg = { tipo: s.siguiente?.tipo ?? "llamar", cuando: e.cuando, fecha: e.cuando === "fecha" ? (e.fecha ?? null) : null };
      return { ...s, siguiente: e.hora ? { ...sg, hora: e.hora } : sg };
    }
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
  /** Corrida U: la nota editada en el formulario (solo si cambió). */
  nota?: string | null;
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
