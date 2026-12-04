/**
 * Corrida O, punto 3: el pedido para Patricia "propón todo y confirma una vez". Antes de preguntar, el pedido se arma con
 * lo que el sistema ya sabe, campo por campo y en este orden: lo recordado del último pedido del cliente
 * (company_order_profile) → datos del portal (SUNAT, dirección de operación, contacto, ventas de Odoo, cotización
 * enlazada, lista de proveedores) → valor por defecto configurable (config/portal.json orders.defaults). Cada valor lleva
 * su origen; lo que no tiene ninguna fuente queda vacío y se pregunta, todo junto en un mensaje (una línea o una nota de
 * voz). "Cambiar algo" acepta lenguaje libre: primero reglas (parseOrderChanges); el modelo solo si las reglas no
 * entienden algo, y siempre validado (validateModelChanges: nada que no esté en el mensaje).
 *
 * Puro: sin store ni WhatsApp. El comando (bot/commands/oc.ts) junta las fuentes (proposalInput) y guarda el estado; el
 * Excel sale de las mismas OrderAnswers que el flujo de preguntas (entregaFromAnswers / PedidoData), así que con las mismas
 * respuestas el Excel es el mismo celda por celda. Los pedidos por sucursal (Prosegur) siguen con las preguntas de
 * order/questions.ts, sin cambios.
 */
import { parseSpanishDateTime } from "../bot/dates";
import type { PortalOrdersConfig } from "../config";
import { foldText } from "../store/shared";
import { limaDateKey } from "../ui/time";
import { agenciaText, fechaEntregaLabel, parseAgencia, parseFechaEntrega, parseFlete, parsePlazo, parseProveedor, parseSiNo, type OrderAnswers, type OrderProfile } from "./questions";

export type OrderDefaults = PortalOrdersConfig["defaults"];

/** De dónde sale un valor (se muestra en el resumen). "tú" = lo cambió o lo dio el vendedor en este pedido. */
export type Fuente = "último pedido" | "SUNAT" | "portal" | "Odoo" | "cotización" | "proveedor" | "por defecto" | "la fiscal" | "tú";

/** Campo del pedido propuesto; las condiciones de cada proveedor externo son "proveedor:<NOMBRE>". */
export type PField =
  | "direccionFiscal"
  | "direccionEntrega"
  | "contacto"
  | "agencia"
  | "fechaEntrega"
  | "enllante"
  | "marcado"
  | "flete"
  | "plazoCredito"
  | "observaciones"
  | "observacionesTerceros"
  | `proveedor:${string}`;

/** Lo que el comando junta antes de proponer. */
export interface ProposalInput {
  /** Nombre corto del cliente ("ZBUSS"). */
  cliente: string;
  profile: OrderProfile;
  /** Domicilio fiscal de SUNAT (sunat_padron) y la fecha del padrón (yyyy-mm-dd). */
  sunat?: { direccion: string; fecha: string } | null;
  /** Locales anexos de SUNAT (sunat_locales): opciones para la entrega. */
  locales?: string[];
  /** Dirección de operación anotada por el vendedor en el portal (companies.direccion). */
  direccionOperacion?: string | null;
  /** Dirección escrita en la cotización enlazada. */
  quoteAddress?: string | null;
  /** Contacto principal de la empresa en el portal ("Rosa Díaz - Cel. 987654321"). */
  contacto?: string | null;
  /** Condición de venta más reciente de ese cliente en las ventas de Odoo (COND VTA), ya en días. */
  condVenta?: { dias: number; texto: string; fecha: string } | null;
  /** Plazo de la cotización enlazada ("032"). */
  quotePlazo?: { dias: number; numero: string } | null;
  /** Plazo habitual de la empresa en el portal. */
  companyPlazo?: number | null;
  /** Proveedores externos del pedido con el último pago / entrega usado con ese proveedor (cualquier vendedor). */
  proveedores: { nombre: string; pago?: string; entrega?: string }[];
  defaults: OrderDefaults;
  holidays: string[];
  now: Date;
}

/** Estado del pedido propuesto (se guarda en el paso pendiente junto a las OrderAnswers). */
export interface OrderProposal {
  sources: Partial<Record<PField, Fuente>>;
  /** Detalle del origen ("al 23/11/2026", "cotización 032", "siguiente día hábil"). */
  detail: Partial<Record<PField, string>>;
  /** Locales anexos de SUNAT ofrecidos para la entrega ("local 1", "local 2"…). */
  locales: string[];
  /** Proveedores externos del pedido, en orden. */
  proveedores: string[];
  /** Dirección de operación del portal ("en su taller", "en su base"). */
  operacion?: string;
  /** Cliente (para los textos). */
  cliente: string;
}

const has = (v: string | null | undefined): v is string => typeof v === "string";
const filled = (v: string | null | undefined): v is string => typeof v === "string" && v.trim() !== "";
const ddmmyyyy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Lunes a viernes y no feriado (como quotes/reminders.ts isBusinessDay; aquí sin sus dependencias). */
const isBusinessDay = (day: string, holidays: readonly string[]) => {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return dow !== 0 && dow !== 6 && !holidays.includes(day);
};

/** El n-ésimo día hábil después de hoy (Lima; lun–vie sin feriados), "AAAA-MM-DD". */
export function nextBusinessDay(now: Date, holidays: readonly string[] = [], n = 1): string {
  let day = limaDateKey(now);
  let left = Math.max(1, n);
  for (let guard = 0; guard < 60 && left > 0; guard++) {
    const d = new Date(`${day}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    day = d.toISOString().slice(0, 10);
    if (isBusinessDay(day, holidays)) left--;
  }
  return day;
}

/** COND VTA de Odoo -> días: "30 días" 30, "60 DIAS" 60, "Pago inmediato" / "contado" 0; null si no se entiende ("Canje por letra"). */
export function condVentaDias(t: string | null | undefined): number | null {
  const s = foldText(t);
  if (!s) return null;
  if (/inmediato|contado/.test(s)) return 0;
  const m = s.match(/(\d{1,3})\s*d[ií]as?\b/);
  return m ? Number(m[1]) : null;
}

/** Los campos de un proveedor: "proveedor:JCH LLANTAS". */
export const supplierField = (nombre: string): PField => `proveedor:${nombre}`;

/**
 * El pedido propuesto. Con `keep` (el pedido se rehízo: ítems cambiados por voz, o el control de stock), lo que el
 * vendedor ya cambió se conserva.
 */
export function proposeOrder(inp: ProposalInput, keep?: { answers: OrderAnswers; proposal: OrderProposal }): { answers: OrderAnswers; proposal: OrderProposal } {
  const a: OrderAnswers = { cliente: {}, clienteListo: ["direccionFiscal", "direccionEntrega", "contacto", "agencia"], clienteConfirmado: true };
  const p: OrderProposal = {
    sources: {},
    detail: {},
    locales: inp.locales ?? [],
    proveedores: inp.proveedores.map((x) => x.nombre),
    cliente: inp.cliente,
    ...(filled(inp.direccionOperacion) ? { operacion: inp.direccionOperacion } : {}),
  };
  const src = (f: PField, fuente: Fuente, detail?: string) => {
    p.sources[f] = fuente;
    if (detail) p.detail[f] = detail;
  };
  const prof = inp.profile;
  const last = prof.last ?? {};
  const def = inp.defaults;

  if (filled(prof.direccionFiscal)) (a.cliente.direccionFiscal = prof.direccionFiscal), src("direccionFiscal", "último pedido");
  else if (inp.sunat && filled(inp.sunat.direccion)) (a.cliente.direccionFiscal = inp.sunat.direccion), src("direccionFiscal", "SUNAT", `al ${ddmmyyyy(inp.sunat.fecha)}`);
  else if (filled(inp.quoteAddress)) (a.cliente.direccionFiscal = inp.quoteAddress), src("direccionFiscal", "cotización");

  if (filled(prof.direccionEntrega)) (a.cliente.direccionEntrega = prof.direccionEntrega), src("direccionEntrega", "último pedido");
  else if (filled(inp.direccionOperacion)) (a.cliente.direccionEntrega = inp.direccionOperacion), src("direccionEntrega", "portal", "dirección de operación");
  else if (a.cliente.direccionFiscal) (a.cliente.direccionEntrega = a.cliente.direccionFiscal), src("direccionEntrega", "la fiscal");

  if (filled(prof.contacto)) (a.cliente.contacto = prof.contacto), src("contacto", "último pedido");
  else if (filled(inp.contacto)) (a.cliente.contacto = inp.contacto), src("contacto", "portal");

  if (has(prof.agencia)) {
    Object.assign(a.cliente, { agencia: prof.agencia, agenciaContacto: prof.agenciaContacto, agenciaTelefono: prof.agenciaTelefono });
    src("agencia", "último pedido");
  } else if (def.agencia !== null) (a.cliente.agencia = def.agencia), src("agencia", "por defecto");

  // una fecha exacta de la vez pasada no sirve; un texto ("48 h post OC") sí
  if (filled(last.fechaEntrega) && !/^\d{4}-\d{2}-\d{2}$/.test(last.fechaEntrega)) (a.fechaEntrega = last.fechaEntrega), src("fechaEntrega", "último pedido");
  else if (def.fechaEntregaDiasHabiles > 0) {
    a.fechaEntrega = nextBusinessDay(inp.now, inp.holidays, def.fechaEntregaDiasHabiles);
    src("fechaEntrega", "por defecto", def.fechaEntregaDiasHabiles === 1 ? "siguiente día hábil" : `${def.fechaEntregaDiasHabiles}.º día hábil`);
  }

  for (const f of ["enllante", "marcado"] as const) {
    const v = last[f] === "SI" || last[f] === "NO" ? last[f] : undefined;
    if (v) (a[f] = v), src(f, "último pedido");
    else if (def[f]) (a[f] = def[f]!), src(f, "por defecto");
  }

  if (filled(last.flete)) (a.flete = last.flete), (a.valorFlete = last.valorFlete), src("flete", "último pedido");
  else if (filled(def.flete)) {
    const f = parseFlete(def.flete);
    a.flete = f.flete;
    a.valorFlete = f.valorFlete;
    src("flete", "por defecto");
  }

  if (inp.condVenta) (a.plazoCreditoDias = inp.condVenta.dias), src("plazoCredito", "Odoo", `venta del ${ddmmyyyy(inp.condVenta.fecha)}, «${inp.condVenta.texto}»`);
  else if (inp.quotePlazo) (a.plazoCreditoDias = inp.quotePlazo.dias), src("plazoCredito", "cotización", `cotización ${inp.quotePlazo.numero}`);
  else if (typeof last.plazoCreditoDias === "number") (a.plazoCreditoDias = last.plazoCreditoDias), src("plazoCredito", "último pedido");
  else if (inp.companyPlazo != null) (a.plazoCreditoDias = inp.companyPlazo), src("plazoCredito", "portal", `plazo de ${inp.cliente}`);
  a.plazoEscrito = false;

  for (const pr of inp.proveedores) {
    if (!filled(pr.pago) && !filled(pr.entrega)) continue;
    a.proveedores = { ...a.proveedores, [pr.nombre]: { pago: pr.pago ?? "", entrega: pr.entrega || undefined } };
    src(supplierField(pr.nombre), "proveedor", "último con este proveedor");
  }

  if (has(last.observaciones)) (a.observaciones = last.observaciones), src("observaciones", "último pedido");
  else if (def.observaciones !== null) (a.observaciones = def.observaciones), src("observaciones", "por defecto");
  if (has(last.observacionesTerceros)) (a.observacionesTerceros = last.observacionesTerceros), src("observacionesTerceros", "último pedido");
  else if (def.observacionesDespacho !== null) (a.observacionesTerceros = def.observacionesDespacho), src("observacionesTerceros", "por defecto");

  if (keep) {
    const patch = patchFromChanged(keep.answers, keep.proposal);
    const r = applyOrderPatch(a, p, patch);
    syncGeneralSupplier(r.answers, r.proposal);
    return { answers: r.answers, proposal: r.proposal };
  }
  syncGeneralSupplier(a, p);
  return { answers: a, proposal: p };
}

/** Lo que el vendedor ya cambió (fuente "tú"), como cambios para volver a aplicar. */
function patchFromChanged(a: OrderAnswers, p: OrderProposal): OrderPatch {
  const out: OrderPatch = {};
  const mine = (f: PField) => p.sources[f] === "tú";
  if (mine("direccionFiscal") && a.cliente.direccionFiscal) out.direccionFiscal = a.cliente.direccionFiscal;
  if (mine("direccionEntrega") && a.cliente.direccionEntrega) out.direccionEntrega = a.cliente.direccionEntrega;
  if (mine("contacto") && a.cliente.contacto) out.contacto = a.cliente.contacto;
  if (mine("agencia") && a.cliente.agencia !== undefined) out.agencia = { agencia: a.cliente.agencia, agenciaContacto: a.cliente.agenciaContacto, agenciaTelefono: a.cliente.agenciaTelefono };
  if (mine("fechaEntrega") && a.fechaEntrega) out.fechaEntrega = a.fechaEntrega;
  if (mine("enllante") && a.enllante) out.enllante = a.enllante;
  if (mine("marcado") && a.marcado) out.marcado = a.marcado;
  if (mine("flete") && a.flete !== undefined) out.flete = { flete: a.flete, valorFlete: a.valorFlete };
  if (mine("plazoCredito") && a.plazoCreditoDias != null) out.plazoCreditoDias = a.plazoCreditoDias;
  if (mine("observaciones") && a.observaciones !== undefined) out.observaciones = a.observaciones;
  if (mine("observacionesTerceros") && a.observacionesTerceros !== undefined) out.observacionesTerceros = a.observacionesTerceros;
  for (const [n, t] of Object.entries(a.proveedores ?? {})) if (mine(supplierField(n))) out.proveedores = { ...out.proveedores, [n]: { pagoProveedor: t.pago || undefined, recojo: t.entrega } };
  return out;
}

/** Como en las preguntas: las condiciones del primer proveedor también quedan como las generales (memoria del cliente). */
function syncGeneralSupplier(a: OrderAnswers, p: OrderProposal): void {
  const first = p.proveedores.find((n) => a.proveedores?.[n]);
  if (!first) {
    delete a.pagoProveedor;
    delete a.recojo;
    return;
  }
  a.pagoProveedor = a.proveedores![first].pago ?? "";
  a.recojo = a.proveedores![first].entrega;
}

// ── lo que falta y el resumen ──

const LABEL: Record<Exclude<PField, `proveedor:${string}`>, string> = {
  direccionFiscal: "dirección fiscal",
  direccionEntrega: "dirección de entrega",
  contacto: "contacto (nombre y celular)",
  agencia: "agencia (o *sin agencia*)",
  fechaEntrega: "fecha de entrega",
  enllante: "enllante (sí / no)",
  marcado: "marcado (sí / no)",
  flete: "flete (cliente, 360 o agencia)",
  plazoCredito: "plazo de crédito (días o contado)",
  observaciones: "observaciones",
  observacionesTerceros: "observaciones del despacho",
};

export function fieldLabel(f: PField): string {
  return f.startsWith("proveedor:") ? `pago y recojo de *${f.slice(10)}*` : LABEL[f as keyof typeof LABEL];
}

/** Campos sin ningún valor (se preguntan, todos juntos). */
export function proposalMissing(a: OrderAnswers, p: OrderProposal): PField[] {
  const out: PField[] = [];
  if (!filled(a.cliente.direccionFiscal)) out.push("direccionFiscal");
  if (!filled(a.cliente.direccionEntrega)) out.push("direccionEntrega");
  if (!filled(a.cliente.contacto)) out.push("contacto");
  if (a.cliente.agencia === undefined) out.push("agencia");
  if (!filled(a.fechaEntrega)) out.push("fechaEntrega");
  if (!a.enllante) out.push("enllante");
  if (!a.marcado) out.push("marcado");
  if (a.flete === undefined) out.push("flete");
  if (a.plazoCreditoDias == null) out.push("plazoCredito");
  for (const n of p.proveedores) if (!a.proveedores?.[n]) out.push(supplierField(n));
  if (a.observaciones === undefined) out.push("observaciones");
  if (a.observacionesTerceros === undefined) out.push("observacionesTerceros");
  return out;
}

function origin(p: OrderProposal, f: PField): string {
  const s = p.sources[f];
  if (!s) return "";
  if (s === "tú") return " _(cambiado)_";
  const d = p.detail[f];
  return ` _(${s}${d ? `: ${d}` : ""})_`;
}

const FALTA = "❓ *falta*";
const siNo = (v: string | undefined) => (v === "SI" ? "sí" : v === "NO" ? "no" : FALTA);

/** Las líneas del resumen (sin los ítems): cada valor con su origen; lo que falta, marcado. */
export function proposalLines(a: OrderAnswers, p: OrderProposal): string[] {
  const c = a.cliente;
  const v = (x: string | undefined) => (filled(x) ? x : FALTA);
  const lines = [
    `🏢 Dirección fiscal: ${v(c.direccionFiscal)}${origin(p, "direccionFiscal")}`,
    `📍 Entrega en: ${v(c.direccionEntrega)}${origin(p, "direccionEntrega")}`,
  ];
  if (p.locales.length) {
    const shown = p.locales.slice(0, 3).map((l, i) => `*local ${i + 1}*: ${l}`);
    lines.push(`   Locales anexos (SUNAT): ${shown.join(" · ")}${p.locales.length > 3 ? ` y ${p.locales.length - 3} más` : ""}`);
  }
  lines.push(
    `👤 Contacto: ${v(c.contacto)}${origin(p, "contacto")}`,
    `🚛 Agencia: ${c.agencia === undefined ? FALTA : agenciaText(c)}${origin(p, "agencia")}`,
    `📅 Fecha de entrega: ${filled(a.fechaEntrega) ? fechaEntregaLabel(a.fechaEntrega) : FALTA}${origin(p, "fechaEntrega")}`,
    `🛞 Enllante: ${siNo(a.enllante)}${origin(p, "enllante")} · 🏷️ Marcado: ${siNo(a.marcado)}${origin(p, "marcado")}`,
    `🚚 Flete: ${a.flete === undefined ? FALTA : fleteText(a.flete, a.valorFlete)}${origin(p, "flete")}`,
    `💳 Plazo: ${a.plazoCreditoDias == null ? FALTA : a.plazoCreditoDias <= 0 ? "contado" : `crédito ${a.plazoCreditoDias} días`}${origin(p, "plazoCredito")}`,
  );
  for (const n of p.proveedores) {
    const t = a.proveedores?.[n];
    const f = supplierField(n);
    lines.push(`🏭 ${n}: ${t ? `pago ${t.pago || "—"} · recojo ${t.entrega || "—"}` : `${FALTA} (pago y dónde se recoge)`}${origin(p, f)}`);
  }
  lines.push(
    `📝 Observaciones: ${a.observaciones === undefined ? FALTA : a.observaciones || "ninguna"}${origin(p, "observaciones")}`,
    `📦 Obs. del despacho: ${a.observacionesTerceros === undefined ? FALTA : a.observacionesTerceros || "ninguna"}${origin(p, "observacionesTerceros")}`,
  );
  return lines;
}

function fleteText(flete: string, valor: string | undefined): string {
  const who = flete === "NO" ? "no" : flete === "CLIENTE" ? "cliente" : flete === "360TYRES" ? "360" : flete === "AGENCIA" ? "agencia" : flete;
  return [who, valor].filter(Boolean).join(", ");
}

/** El cierre del resumen: qué falta (todo junto, una línea o voz) o los botones. */
export function proposalAsk(missing: PField[]): string {
  if (!missing.length) return "¿Lo genero así? *Generar así* · *Cambiar algo* (escríbelo o dilo por voz: *la entrega es en Lurín*, *crédito a 45 días*, *sin enllante*).";
  const ex: string[] = [];
  if (missing.includes("contacto")) ex.push("contacto: Ana Ruiz 987 654 321");
  if (missing.includes("direccionFiscal")) ex.push("fiscal: Av. Los Olivos 123, Ate");
  if (missing.includes("direccionEntrega") && !missing.includes("direccionFiscal")) ex.push("entrega en Av. Los Olivos 123, Ate");
  if (missing.includes("plazoCredito")) ex.push("crédito a 30 días");
  if (missing.some((f) => f.startsWith("proveedor:"))) ex.push("proveedor: letras 90, almacén Lurín");
  if (!ex.length) ex.push("entrega el viernes, con enllante, sin flete");
  return `❓ *Falta:* ${missing.map(fieldLabel).join(", ")}.\nEscríbemelo todo en una línea o por voz (p. ej. *${ex.slice(0, 3).join("; ")}*); si algo más cambia, dilo en el mismo mensaje.`;
}

// ── cambios en lenguaje libre ──

/** Cambios al pedido (lo que entendí del vendedor). */
export interface OrderPatch {
  direccionFiscal?: string;
  direccionEntrega?: string;
  contacto?: string;
  agencia?: { agencia?: string; agenciaContacto?: string; agenciaTelefono?: string };
  fechaEntrega?: string;
  enllante?: "SI" | "NO";
  marcado?: "SI" | "NO";
  flete?: { flete: string; valorFlete?: string };
  plazoCreditoDias?: number;
  proveedores?: Record<string, { pagoProveedor?: string; recojo?: string }>;
  observaciones?: string;
  observacionesTerceros?: string;
}

export interface ChangeContext {
  answers: OrderAnswers;
  proposal: OrderProposal;
  missing: PField[];
  now: Date;
}

const DAYS = "lunes|martes|miercoles|miércoles|jueves|viernes|sabado|sábado|domingo";
const KW = [
  "(?:y\\s+)?(?:con|sin)\\s+(?:servicio\\s+de\\s+)?(?:enllante|enllantado|marcado|flete|agencia|observaciones)\\b",
  "(?:la\\s+|el\\s+|y\\s+)?(?:entrega|entregar|fecha|flete|plazo|contacto|agencia|fiscal|proveedor|despacho|obs|observaciones|marcado|enllante)\\b",
  "(?:a\\s+)?cr[eé]dito\\b",
  "(?:al\\s+)?contado\\b",
  "pago\\s+inmediato\\b",
  `(?:para\\s+)?(?:el\\s+)?(?:${DAYS})\\b`,
].join("|");
const COMMA_SPLIT = new RegExp(`\\s*,\\s*(?=(?:${KW}))`, "i");
const SPACE_SPLIT = /(?<!\b(?:y|a|la))\s+(?=(?:y\s+)?(?:con|sin)\s+(?:servicio\s+de\s+)?(?:enllante|enllantado|marcado|flete|agencia)\b|(?:a\s+)?cr[eé]dito\b|(?:y\s+)?(?:la\s+)?entrega\b)/i;

type Target = "direccionFiscal" | "entrega" | "contacto" | "agencia" | "fechaEntrega" | "enllante" | "marcado" | "flete" | "plazo" | "proveedor" | "observaciones" | "observacionesTerceros";

const LABELS: [RegExp, Target][] = [
  [/^(?:la\s+)?(?:direccion\s+)?fiscal$/, "direccionFiscal"],
  [/^(?:la\s+)?(?:direccion\s+(?:de\s+)?)?entrega$|^direccion$|^lugar(?:\s+de\s+entrega)?$|^entregar\s+en$/, "entrega"],
  [/^(?:el\s+)?(?:persona\s+de\s+)?contacto$/, "contacto"],
  [/^(?:la\s+)?agencia$/, "agencia"],
  [/^(?:la\s+)?fecha(?:\s+de\s+entrega)?$/, "fechaEntrega"],
  [/^(?:el\s+)?(?:servicio\s+de\s+)?(?:enllante|enllantado)$/, "enllante"],
  [/^(?:el\s+)?(?:servicio\s+de\s+)?marcado$/, "marcado"],
  [/^(?:el\s+)?flete$/, "flete"],
  [/^(?:el\s+)?plazo(?:\s+de\s+credito)?$|^credito$|^condicion(?:\s+de\s+(?:venta|pago))?$/, "plazo"],
  [/^(?:el\s+)?proveedor$|^pago(?:\s+(?:del?\s+)?proveedor)?$/, "proveedor"],
  [/^obs\.?$|^(?:las\s+)?observacion(?:es)?$/, "observaciones"],
  [/^despacho$|^obs\.?\s+(?:del\s+)?despacho$|^(?:las\s+)?observacion(?:es)?\s+del\s+despacho$/, "observacionesTerceros"],
];

const NONE = /^(?:ninguna?|nada|no hay|sin observaciones|-|n\/a)$/;
const RELATIVE_PLACE = /^(?:en\s+)?(?:su|sus|el|la)\s+(?:taller|base|almacen|instalaciones|local|planta|oficina|sede)(?:\s+(?:de\s+siempre|principal))?$/;
const ADDRESS_START = /^(?:av\.?|avenida|jr\.?|jiron|calle|ca\.?|psje\.?|pasaje|mz\.?|manzana|carretera|carr\.?|km\.?|urb\.?|prolongacion|prol\.?|parque|alameda|malecon|lote|lt\.?)\s/;
const PHONE = /(?:\+?51[\s-]?)?9\d{2}[\s-]?\d{3}[\s-]?\d{3}\b/;

/** Separa el mensaje en partes: por línea y ";", y por comas antes de una palabra clave ("…, con enllante, sin flete"). */
export function changeSegments(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\n|;/)) {
    for (const part of line.split(COMMA_SPLIT)) {
      const t = part.trim().replace(/[.]+$/, "").trim();
      if (!t) continue;
      if (/^[^:]{2,40}:/.test(t)) out.push(t);
      else out.push(...t.split(SPACE_SPLIT).map((x) => x.trim()).filter(Boolean));
    }
  }
  return out;
}

/** "entrega en el local 2" / "su taller" / "la fiscal" -> la dirección; o el texto tal cual. */
function placeOf(raw: string, ctx: ChangeContext): string | null {
  const t = raw.replace(/^(?:es\s+)?(?:en|a)\s+/i, "").trim();
  const f = foldText(t);
  if (!t) return null;
  const local = f.match(/^(?:el\s+)?(?:local|anexo)\s+(?:n[°ºo.]?\s*)?(\d{1,2})$/);
  if (local) return ctx.proposal.locales[Number(local[1]) - 1] ?? null;
  if (/^(?:la\s+)?(?:misma|fiscal|direccion fiscal|misma direccion|de siempre)$/.test(f)) return ctx.answers.cliente.direccionFiscal ?? null;
  if (RELATIVE_PLACE.test(f) && ctx.proposal.operacion) return ctx.proposal.operacion;
  return t;
}

/** Una fecha sola ("el viernes", "20/11", "mañana"): yyyy-mm-dd; null si hay algo más. */
function dateOnly(raw: string, now: Date): string | null {
  const t = raw.replace(/^(?:para\s+)?(?:el\s+)?/i, "").trim();
  const m = parseSpanishDateTime(t, now);
  if (!m || m.rest.replace(/^(?:el|para el|para)\s*/i, "").trim()) return null;
  return limaDateKey(m.date);
}

function supplierOf(label: string, ctx: ChangeContext): string | null {
  const f = foldText(label).replace(/^(?:el\s+)?proveedor\s+/, "");
  if (f.length < 3) return null;
  const hits = ctx.proposal.proveedores.filter((n) => {
    const fn = foldText(n);
    return fn === f || fn.startsWith(`${f} `) || fn.split(/\s+/)[0] === f;
  });
  return hits.length === 1 ? hits[0] : null;
}

/** El proveedor de un cambio sin nombre: el único del pedido, o el único que falta. */
function onlySupplier(ctx: ChangeContext): string | null {
  const all = ctx.proposal.proveedores;
  if (all.length === 1) return all[0];
  const miss = ctx.missing.filter((f) => f.startsWith("proveedor:")).map((f) => f.slice(10));
  return miss.length === 1 ? miss[0] : null;
}

/** Valor de un campo con etiqueta ("flete: 360, 20 soles") -> el cambio; null si el valor no sirve para ese campo. */
function labeled(target: Target, value: string, ctx: ChangeContext, supplier?: string): OrderPatch | null {
  const v = value.trim();
  const f = foldText(v);
  if (!v) return null;
  switch (target) {
    case "direccionFiscal":
      return { direccionFiscal: v };
    case "entrega": {
      const d = dateOnly(v, ctx.now);
      if (d) return { fechaEntrega: d };
      const place = placeOf(v, ctx);
      return place ? { direccionEntrega: place } : null;
    }
    case "contacto":
      return { contacto: v };
    case "agencia":
      return { agencia: parseAgencia(v) };
    case "fechaEntrega":
      return { fechaEntrega: parseFechaEntrega(v, ctx.now) };
    case "enllante":
    case "marcado": {
      const s = parseSiNo(v);
      return s ? { [target]: s } : null;
    }
    case "flete":
      if (/^(?:no|sin flete|ninguno|no hay)$/.test(f)) return { flete: { flete: "NO" } };
      return { flete: parseFlete(v) };
    case "plazo": {
      const d = /inmediato|contado/.test(f) ? 0 : parsePlazo(v.replace(/^a\s+/i, ""));
      return d === null ? null : { plazoCreditoDias: d };
    }
    case "proveedor": {
      const n = supplier ?? onlySupplier(ctx);
      if (!n) return null;
      const pr = parseProveedor(v);
      return { proveedores: { [n]: pr } };
    }
    case "observaciones":
    case "observacionesTerceros":
      return { [target]: NONE.test(f) ? "" : v };
  }
}

/** Una parte sin etiqueta: "con enllante", "sin flete", "crédito a 45 días", "entrega el viernes en su taller"… */
function unlabeled(seg: string, ctx: ChangeContext): OrderPatch | null {
  const f = foldText(seg).replace(/^y\s+/, "");
  let m: RegExpMatchArray | null;
  if ((m = f.match(/^(con|sin|no)\s+(?:servicio\s+de\s+)?(enllante|enllantado|marcado)$/))) return { [m[2] === "marcado" ? "marcado" : "enllante"]: m[1] === "con" ? "SI" : "NO" };
  if ((m = f.match(/^(?:si\s+)?(?:lleva\s+)?(enllante|enllantado|marcado)(?:\s+(si|no))?$/))) return { [m[1] === "marcado" ? "marcado" : "enllante"]: m[2] === "no" ? "NO" : "SI" };
  if ((m = f.match(/^(?:sin|no\s+(?:lleva|va)?\s*)\s*flete$/))) return { flete: { flete: "NO" } };
  if ((m = seg.match(/^(?:y\s+)?(?:el\s+)?flete\s+(?:es\s+|lo\s+paga\s+(?:el\s+)?|por\s+cuenta\s+del?\s+|a\s+cargo\s+del?\s+|del?\s+)?(.+)$/i))) return labeled("flete", m[1], ctx);
  if (/^(?:con|y\s+con)?\s*sin\s+agencia$|^sin\s+agencia$|^ninguna\s+agencia$/.test(f)) return { agencia: { agencia: "" } };
  if ((m = seg.match(/^(?:y\s+)?(?:por|con|la)\s+agencia\s+(.+)$/i))) return labeled("agencia", m[1], ctx);
  if (/^(?:al\s+)?contado$|^pago\s+inmediato$/.test(f)) return { plazoCreditoDias: 0 };
  if ((m = f.match(/^(?:a\s+)?(?:credito|plazo)(?:\s+de\s+credito)?\s+(?:a\s+|de\s+)?(\d{1,3})(?:\s*d[ií]as?)?$/)) || (m = f.match(/^(?:a\s+)?(\d{1,3})\s*d[ií]as?(?:\s+de\s+credito)?$/))) {
    const n = Number(m[1]);
    return n <= 365 ? { plazoCreditoDias: n } : null;
  }
  if ((m = seg.match(/^(?:y\s+)?(?:la\s+)?(?:fecha(?:\s+de\s+entrega)?|entrega|entregar|se\s+entrega|lo\s+entregamos|llevar(?:lo)?|despachar(?:lo)?)\s+(.+)$/i))) {
    const rest = m[1].replace(/^es\s+/i, "").trim();
    const dm = parseSpanishDateTime(rest, ctx.now);
    if (dm) {
      const before = dm.before.replace(/^(?:para\s+)?(?:el|la)?\s*$/i, "").trim();
      const after = dm.after.replace(/^[,\s]+/, "").trim();
      const out: OrderPatch = { fechaEntrega: limaDateKey(dm.date) };
      const where = [before, after].filter(Boolean).join(" ").trim();
      if (where) {
        if (!/^(?:en|a)\s/i.test(where)) return null; // algo más que una fecha y un lugar: no adivino
        const place = placeOf(where, ctx);
        if (place) out.direccionEntrega = place;
      }
      return out;
    }
    if (/^(?:en|a)\s/i.test(rest)) {
      const place = placeOf(rest, ctx);
      return place ? { direccionEntrega: place } : null;
    }
    if (/\b\d+\s*(?:h|hrs?|horas?|d[ií]as?)\b|\bpost\b|\bdespu[eé]s\b|\binmediat/i.test(rest)) return { fechaEntrega: rest };
    return null;
  }
  if ((m = seg.match(/^(?:la\s+)?(?:direcci[oó]n\s+)?fiscal\s+(?:es\s+)?(.+)$/i))) return { direccionFiscal: m[1].trim() };
  if ((m = seg.match(/^(?:el\s+)?contacto\s+(?:es\s+)?(.+)$/i))) return { contacto: m[1].trim() };
  if ((m = seg.match(/^(?:obs\.?|observaci[oó]n(?:es)?)\s+(.+)$/i))) return labeled("observaciones", m[1], ctx);
  if (/^sin\s+observaciones$/.test(f)) return { observaciones: "" };
  if ((m = seg.match(/^despacho\s+(.+)$/i))) return labeled("observacionesTerceros", m[1], ctx);
  const d = dateOnly(seg, ctx.now);
  if (d && new RegExp(`^(?:para\\s+)?(?:el\\s+)?(?:${DAYS}|\\d|manana|pasado)`).test(f)) return { fechaEntrega: d };
  // proveedor nombrado al inicio: "JCH letras 90, almacén Lurín"
  const first = seg.split(/\s+/)[0];
  const sup = supplierOf(first, ctx);
  if (sup && seg.length > first.length) return labeled("proveedor", seg.slice(first.length), ctx, sup);
  return null;
}

/** Lo que queda sin etiqueta ni palabra clave, cuando falta algo: una dirección, un contacto (con celular) o el único campo que falta. */
function forMissing(seg: string, ctx: ChangeContext, taken: Set<PField>): OrderPatch | null {
  const miss = ctx.missing.filter((f) => !taken.has(f));
  const f = foldText(seg);
  if (PHONE.test(seg) && miss.includes("contacto")) return { contacto: seg };
  if (ADDRESS_START.test(f) || (/\d/.test(seg) && /,/.test(seg) && !PHONE.test(seg))) {
    if (miss.includes("direccionFiscal")) return { direccionFiscal: seg };
    if (miss.includes("direccionEntrega")) return { direccionEntrega: placeOf(seg, ctx) ?? seg };
  }
  if (miss.length !== 1) return null;
  // un solo campo faltante: el texto es su valor, si tiene la forma de ese campo (no cualquier palabra suelta)
  const only = miss[0];
  const words = seg.trim().split(/\s+/).length;
  if (only.startsWith("proveedor:")) return words >= 2 || /\d/.test(seg) || /contado/.test(f) ? labeled("proveedor", seg, ctx, only.slice(10)) : null;
  if (only === "direccionFiscal" || only === "direccionEntrega") return words >= 2 || /\d/.test(seg) ? labeled(only === "direccionFiscal" ? "direccionFiscal" : "entrega", seg, ctx) : null;
  if (only === "contacto") return /^\p{Lu}[\p{L}'.-]+(?:\s+\p{Lu}[\p{L}'.-]+){1,4}$/u.test(seg.trim()) ? { contacto: seg } : null; // un nombre (con celular ya se tomó arriba)
  if (only === "plazoCredito") return labeled("plazo", seg, ctx);
  if (only === "enllante" || only === "marcado") return labeled(only, seg, ctx);
  if (only === "flete") {
    const r = labeled("flete", seg, ctx);
    return r?.flete && ["NO", "CLIENTE", "360TYRES", "AGENCIA"].includes(r.flete.flete) ? r : null;
  }
  if (only === "fechaEntrega") return dateOnly(seg, ctx.now) || /\b\d+\s*(?:h|hrs?|horas?|d[ií]as?)\b|\bpost\b/i.test(seg) ? labeled("fechaEntrega", seg, ctx) : null;
  if (only === "agencia" || only === "observaciones" || only === "observacionesTerceros") return labeled(only, seg, ctx);
  return null;
}

function patchFields(p: OrderPatch): PField[] {
  const out: PField[] = [];
  if (p.direccionFiscal !== undefined) out.push("direccionFiscal");
  if (p.direccionEntrega !== undefined) out.push("direccionEntrega");
  if (p.contacto !== undefined) out.push("contacto");
  if (p.agencia !== undefined) out.push("agencia");
  if (p.fechaEntrega !== undefined) out.push("fechaEntrega");
  if (p.enllante !== undefined) out.push("enllante");
  if (p.marcado !== undefined) out.push("marcado");
  if (p.flete !== undefined) out.push("flete");
  if (p.plazoCreditoDias !== undefined) out.push("plazoCredito");
  for (const n of Object.keys(p.proveedores ?? {})) out.push(supplierField(n));
  if (p.observaciones !== undefined) out.push("observaciones");
  if (p.observacionesTerceros !== undefined) out.push("observacionesTerceros");
  return out;
}

function merge(a: OrderPatch, b: OrderPatch): OrderPatch {
  return { ...a, ...b, ...(a.proveedores || b.proveedores ? { proveedores: { ...a.proveedores, ...b.proveedores } } : {}) };
}

/** Reglas: los cambios que se entienden y las partes que no. */
export function parseOrderChanges(text: string, ctx: ChangeContext): { patch: OrderPatch; unparsed: string[] } {
  let patch: OrderPatch = {};
  const unparsed: string[] = [];
  const pending: string[] = [];
  for (const seg of changeSegments(text)) {
    const lm = seg.match(/^([^:]{2,40}):\s*(.*)$/);
    let got: OrderPatch | null = null;
    if (lm) {
      const key = foldText(lm[1]).replace(/\s+/g, " ").trim();
      const target = LABELS.find(([re]) => re.test(key))?.[1];
      const sup = target ? null : supplierOf(lm[1], ctx);
      if (target) got = labeled(target, lm[2], ctx);
      else if (sup) got = labeled("proveedor", lm[2], ctx, sup);
    } else got = unlabeled(seg, ctx);
    if (got) patch = merge(patch, got);
    else pending.push(seg);
  }
  // lo que no tiene etiqueta ni palabra clave: para lo que falta
  for (const seg of pending) {
    const got = forMissing(seg, ctx, new Set(patchFields(patch)));
    if (got) patch = merge(patch, got);
    else unparsed.push(seg);
  }
  // varias partes sin entender con un solo campo faltante: era un valor con comas ("Jr. Falso 447, Juliaca")
  if (unparsed.length > 1 && !Object.keys(patch).length) {
    const whole = forMissing(text.trim(), ctx, new Set());
    if (whole) return { patch: whole, unparsed: [] };
  }
  return { patch, unparsed };
}

/** Aplica los cambios: los campos cambiados pasan a "cambiado"; la entrega que era "la fiscal" sigue a la fiscal nueva. */
export function applyOrderPatch(a0: OrderAnswers, p0: OrderProposal, patch: OrderPatch): { answers: OrderAnswers; proposal: OrderProposal; changed: PField[] } {
  const a: OrderAnswers = { ...a0, cliente: { ...a0.cliente }, clienteListo: [...a0.clienteListo], ...(a0.proveedores ? { proveedores: { ...a0.proveedores } } : {}) };
  const p: OrderProposal = { ...p0, sources: { ...p0.sources }, detail: { ...p0.detail } };
  const mine = (f: PField) => {
    p.sources[f] = "tú";
    delete p.detail[f];
  };
  if (patch.direccionFiscal !== undefined) {
    a.cliente.direccionFiscal = patch.direccionFiscal;
    mine("direccionFiscal");
    if (patch.direccionEntrega === undefined && (p.sources.direccionEntrega === "la fiscal" || !filled(a.cliente.direccionEntrega))) {
      a.cliente.direccionEntrega = patch.direccionFiscal;
      p.sources.direccionEntrega = "la fiscal";
      delete p.detail.direccionEntrega;
    }
  }
  if (patch.direccionEntrega !== undefined) (a.cliente.direccionEntrega = patch.direccionEntrega), mine("direccionEntrega");
  if (patch.contacto !== undefined) (a.cliente.contacto = patch.contacto), mine("contacto");
  if (patch.agencia !== undefined) {
    a.cliente.agencia = patch.agencia.agencia;
    a.cliente.agenciaContacto = patch.agencia.agenciaContacto;
    a.cliente.agenciaTelefono = patch.agencia.agenciaTelefono;
    mine("agencia");
  }
  if (patch.fechaEntrega !== undefined) (a.fechaEntrega = patch.fechaEntrega), mine("fechaEntrega");
  if (patch.enllante !== undefined) (a.enllante = patch.enllante), mine("enllante");
  if (patch.marcado !== undefined) (a.marcado = patch.marcado), mine("marcado");
  if (patch.flete !== undefined) (a.flete = patch.flete.flete), (a.valorFlete = patch.flete.valorFlete), mine("flete");
  if (patch.plazoCreditoDias !== undefined) (a.plazoCreditoDias = patch.plazoCreditoDias), (a.plazoEscrito = true), mine("plazoCredito");
  for (const [n, t] of Object.entries(patch.proveedores ?? {})) {
    a.proveedores = { ...a.proveedores, [n]: { pago: t.pagoProveedor ?? "", entrega: t.recojo } };
    mine(supplierField(n));
  }
  if (patch.observaciones !== undefined) (a.observaciones = patch.observaciones), mine("observaciones");
  if (patch.observacionesTerceros !== undefined) (a.observacionesTerceros = patch.observacionesTerceros), mine("observacionesTerceros");
  syncGeneralSupplier(a, p);
  return { answers: a, proposal: p, changed: patchFields(patch) };
}

/** "✏️ Cambié: entrega → Lurín; enllante → sí." */
export function changedText(a: OrderAnswers, changed: PField[]): string {
  const val = (f: PField): string => {
    if (f === "direccionFiscal") return a.cliente.direccionFiscal ?? "";
    if (f === "direccionEntrega") return a.cliente.direccionEntrega ?? "";
    if (f === "contacto") return a.cliente.contacto ?? "";
    if (f === "agencia") return agenciaText(a.cliente);
    if (f === "fechaEntrega") return fechaEntregaLabel(a.fechaEntrega);
    if (f === "enllante" || f === "marcado") return a[f] === "SI" ? "sí" : "no";
    if (f === "flete") return a.flete !== undefined ? fleteText(a.flete, a.valorFlete) : "";
    if (f === "plazoCredito") return a.plazoCreditoDias == null ? "" : a.plazoCreditoDias <= 0 ? "contado" : `${a.plazoCreditoDias} días`;
    if (f === "observaciones") return a.observaciones || "ninguna";
    if (f === "observacionesTerceros") return a.observacionesTerceros || "ninguna";
    const t = a.proveedores?.[f.slice(10)];
    return t ? [t.pago, t.entrega].filter(Boolean).join(", ") : "";
  };
  const short = (f: PField) => (f.startsWith("proveedor:") ? f.slice(10) : (LABEL[f as keyof typeof LABEL] ?? f).replace(/\s*\(.*\)$/, ""));
  return `✏️ Cambié: ${changed.map((f) => `${short(f)} → ${val(f)}`).join("; ")}.`;
}

// ── el modelo (solo si las reglas no entienden algo), validado ──

/** Esquema para el modelo: un campo por dato del pedido; vacío = no lo cambia. */
export const MODEL_CHANGES_SCHEMA = {
  type: "object",
  properties: {
    es_cambio: { type: "boolean", description: "true si el mensaje cambia o completa datos del pedido; false si es otra cosa" },
    direccion_fiscal: { type: "string", description: "tal como la dijo el vendedor" },
    direccion_entrega: { type: "string", description: "tal como la dijo el vendedor (p. ej. Lurín, Av. X 123)" },
    contacto: { type: "string", description: "nombre y celular tal como los dijo" },
    agencia: { type: "string", description: "agencia de transporte tal como la dijo, o 'ninguna'" },
    fecha_entrega: { type: "string", description: "la fecha o el plazo de entrega tal como lo dijo (viernes, 20/11, 48 h post OC)" },
    enllante: { type: "string", enum: ["si", "no", ""] },
    marcado: { type: "string", enum: ["si", "no", ""] },
    flete: { type: "string", enum: ["cliente", "360", "agencia", "no", ""], description: "quién paga el flete" },
    valor_flete: { type: "string", description: "el valor del flete tal como lo dijo" },
    plazo_dias: { type: "integer", description: "días de crédito que dijo el vendedor (0 = contado)" },
    observaciones: { type: "string" },
  },
  required: ["es_cambio"],
};

export const MODEL_CHANGES_SYSTEM = [
  "Lees lo que un vendedor de llantas escribe o dicta para cambiar o completar los datos de un pedido (orden de compra) ya armado.",
  "Campos: dirección fiscal, dirección de entrega, contacto, agencia, fecha de entrega, enllante (sí/no), marcado (sí/no), flete (quién lo paga y su valor), plazo de crédito en días, observaciones.",
  "Reglas: copia los textos tal cual los dijo el vendedor; nunca inventes ni completes direcciones, nombres, teléfonos, fechas ni números. Deja vacío lo que no dijo.",
  "Si el mensaje no cambia el pedido (otra pregunta, otro tema, instrucciones para ti), devuelve es_cambio false.",
].join("\n");

const inText = (needle: string, hay: string) => {
  const n = foldText(needle).replace(/[^a-z0-9]+/g, " ").trim();
  return !!n && foldText(hay).replace(/[^a-z0-9]+/g, " ").includes(n);
};

/**
 * Lo que devolvió el modelo, validado: los textos deben estar en el mensaje (nada inventado), los números dichos, los
 * sí/no y el flete de una lista cerrada. Lo que no pasa se descarta.
 */
export function validateModelChanges(raw: unknown, message: string, ctx: ChangeContext): OrderPatch {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  if (r.es_cambio !== true) return {};
  const str = (k: string) => (typeof r[k] === "string" && (r[k] as string).trim() ? (r[k] as string).trim() : undefined);
  const out: OrderPatch = {};
  const fiscal = str("direccion_fiscal");
  if (fiscal && inText(fiscal, message)) out.direccionFiscal = fiscal;
  const entrega = str("direccion_entrega");
  if (entrega && inText(entrega, message)) out.direccionEntrega = placeOf(entrega, ctx) ?? entrega;
  const contacto = str("contacto");
  if (contacto && inText(contacto, message)) out.contacto = contacto;
  const agencia = str("agencia");
  if (agencia && (inText(agencia, message) || (/^ningun/i.test(agencia) && /ningun|sin agencia/i.test(foldText(message))))) out.agencia = parseAgencia(agencia);
  const fecha = str("fecha_entrega");
  if (fecha && inText(fecha, message)) out.fechaEntrega = parseFechaEntrega(fecha, ctx.now);
  for (const k of ["enllante", "marcado"] as const) {
    const v = str(k);
    if ((v === "si" || v === "no") && new RegExp(k === "enllante" ? "enllant" : "marcad").test(foldText(message))) out[k] = v === "si" ? "SI" : "NO";
  }
  const flete = str("flete");
  if (flete && /flete/.test(foldText(message))) {
    const who = flete === "cliente" ? "CLIENTE" : flete === "360" ? "360TYRES" : flete === "agencia" ? "AGENCIA" : flete === "no" ? "NO" : null;
    const valor = str("valor_flete");
    if (who) out.flete = { flete: who, ...(valor && inText(valor, message) ? { valorFlete: valor.toUpperCase() } : {}) };
  }
  const dias = r.plazo_dias;
  if (typeof dias === "number" && Number.isInteger(dias) && dias >= 0 && dias <= 365) {
    if (dias === 0 ? /contado|inmediato/.test(foldText(message)) : new RegExp(`\\b${dias}\\b`).test(message)) out.plazoCreditoDias = dias;
  }
  const obs = str("observaciones");
  if (obs && inText(obs, message)) out.observaciones = obs;
  return out;
}

/** El vendedor quiere generar el pedido tal como está. */
export function isGenerate(text: string): boolean {
  const t = foldText(text).replace(/[.!¡¿?]+$/g, "").trim();
  return /^(?:generar(?:\s+asi)?|genera(?:lo)?(?:\s+asi)?|generalo|si|si+|ok|okey|okay|dale|listo|correcto|confirmo|de acuerdo|igual|asi|asi esta bien|esta bien|todo bien|perfecto|conforme)$/.test(t);
}

/** El vendedor pulsó *Cambiar algo* (sin decir qué). */
export function isChangeRequest(text: string): boolean {
  return /^(?:cambiar(?:\s+algo)?|cambio|corregir|quiero cambiar(?:\s+algo)?|no)$/.test(foldText(text).replace(/[.!¡¿?]+$/g, "").trim());
}
