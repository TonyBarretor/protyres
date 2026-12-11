/**
 * Corrida M — el botón que EJECUTA el contacto: `tel:` (marcador), `wa.me` (chat de WhatsApp con un saludo opcional) y
 * `mailto:` (correo). Puro. El portal nunca envía nada al cliente: solo abre la aplicación del vendedor.
 *
 * Números peruanos (con o sin +51 / 0051, con espacios, guiones o paréntesis):
 *  - celular: 9 dígitos que empiezan con 9 → +51 9XX XXX XXX (sirve para llamar y para WhatsApp);
 *  - fijo de Lima: 7 dígitos, o "01" / "1" + 7 dígitos → +51 1 XXX XXXX (solo llamar);
 *  - fijo de provincia: "0" + código de 2 dígitos + 6 dígitos → +51 XX XXX XXX (solo llamar).
 * Un campo con varios números ("987 654 321 / 01 4567890") usa el primero que se entienda (para WhatsApp, el primer
 * celular). Sin un número válido el enlace es null: la tarjeta ofrece "Agregar contacto" en vez de un botón muerto.
 */
import type { Contact, NextActionTipo } from "../store/types";

export interface PhonePe {
  /** Solo dígitos, con el 51 delante (como lo piden tel: y wa.me). */
  e164: string;
  tipo: "movil" | "fijo";
  /** "+51 987 654 321" / "+51 1 234 5678" */
  display: string;
}

function display(e164: string, tipo: "movil" | "fijo"): string {
  const n = e164.slice(2);
  if (tipo === "movil") return `+51 ${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}`;
  if (n.startsWith("1")) return `+51 1 ${n.slice(1, 4)} ${n.slice(4)}`;
  return `+51 ${n.slice(0, 2)} ${n.slice(2, 5)} ${n.slice(5)}`;
}

/** Un número peruano normalizado, o null si no lo es. */
export function parsePhonePe(raw: string | null | undefined): PhonePe | null {
  let d = (raw ?? "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  let e164: string | null = null;
  let tipo: "movil" | "fijo" = "fijo";
  if (d.length === 9 && d.startsWith("9")) {
    e164 = `51${d}`;
    tipo = "movil";
  } else if (d.length === 11 && d.startsWith("519")) {
    e164 = d;
    tipo = "movil";
  } else if (d.length === 10 && d.startsWith("51")) e164 = d; // fijo con 51: 51 1 XXXXXXX o 51 XX XXXXXX
  else if (d.length === 7 && /^[2-7]/.test(d)) e164 = `511${d}`; // fijo de Lima sin código
  else if (d.length === 8 && d.startsWith("1")) e164 = `51${d}`; // 1 XXXXXXX
  else if (d.length === 9 && d.startsWith("0")) e164 = `51${d.slice(1)}`; // 01 XXXXXXX / 0XX XXXXXX
  else if (d.length === 8 && /^[4-8]/.test(d)) e164 = `51${d}`; // XX XXXXXX (provincia sin el 0)
  if (!e164) return null;
  return { e164, tipo, display: display(e164, tipo) };
}

/** Todos los números que se entienden en un campo (separados por / , ; " y " u " o "). */
export function phonesIn(raw: string | null | undefined): PhonePe[] {
  const text = (raw ?? "").trim();
  if (!text) return [];
  const whole = parsePhonePe(text);
  if (whole) return [whole];
  return text
    .split(/\s*(?:[/,;|]|\by\b|\bo\b)\s*/i)
    .map(parsePhonePe)
    .filter((p): p is PhonePe => p !== null);
}

const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i;

export function isEmail(v: string | null | undefined): boolean {
  return EMAIL_RE.test((v ?? "").trim());
}

export function telHref(raw: string | null | undefined): string | null {
  const p = phonesIn(raw)[0];
  return p ? `tel:+${p.e164}` : null;
}

/** wa.me solo con celular; `texto` (opcional) va precargado y el vendedor lo puede editar antes de enviar. */
export function waHref(raw: string | null | undefined, texto?: string | null): string | null {
  const p = phonesIn(raw).find((x) => x.tipo === "movil");
  if (!p) return null;
  const t = (texto ?? "").trim();
  return `https://wa.me/${p.e164}${t ? `?text=${encodeURIComponent(t)}` : ""}`;
}

export function mailtoHref(email: string | null | undefined, opts: { asunto?: string | null; cuerpo?: string | null } = {}): string | null {
  const e = (email ?? "").trim();
  if (!isEmail(e)) return null;
  const q = [opts.asunto?.trim() ? `subject=${encodeURIComponent(opts.asunto.trim())}` : null, opts.cuerpo?.trim() ? `body=${encodeURIComponent(opts.cuerpo.trim())}` : null].filter(Boolean);
  return `mailto:${encodeURIComponent(e).replace(/%40/g, "@")}${q.length ? `?${q.join("&")}` : ""}`;
}

/** Saludo precargado del WhatsApp ("Buenos días, Carlos. Le escribe Frank, de 360 Tyres."), editable antes de enviar. */
export function saludo(opts: { contacto?: string | null; vendedor?: string | null; now?: Date }): string {
  const h = Number(new Intl.DateTimeFormat("es-PE", { timeZone: "America/Lima", hour: "2-digit", hour12: false }).format(opts.now ?? new Date())) % 24;
  const hola = h < 12 ? "Buenos días" : h < 19 ? "Buenas tardes" : "Buenas noches";
  const nombre = opts.contacto?.trim().split(/\s+/)[0];
  const yo = opts.vendedor?.trim().split(/\s+/)[0];
  return `${hola}${nombre ? `, ${nombre}` : ""}. ${yo ? `Le escribe ${yo}, de 360 Tyres.` : "Le escribimos de 360 Tyres."}`;
}

export interface ContactLink {
  /** El enlace que abre la aplicación; null si falta el dato. */
  href: string | null;
  /** Qué falta para poder ejecutar ("Agregar contacto"). */
  falta: "telefono" | "celular" | "correo" | null;
  contacto: Contact | null;
  /** "+51 987 654 321" / "carlos@empresa.pe" */
  destino: string | null;
}

/** Orden de preferencia: el contacto elegido, el decisor principal, y luego el primero (más antiguo) que tenga el dato. */
function ordered(contacts: Contact[], contactId?: number | null): Contact[] {
  return [...contacts].sort(
    (a, b) => Number(b.id === contactId) - Number(a.id === contactId) || Number(!!b.decisorPrincipal) - Number(!!a.decisorPrincipal) || a.id - b.id,
  );
}

/**
 * El enlace de ejecutar para un tipo de paso con los contactos de la empresa. Visita y los tipos de tarea no tienen
 * enlace (href null, falta null).
 */
export function contactLink(tipo: NextActionTipo | string, contacts: Contact[], opts: { contactId?: number | null; texto?: string | null; asunto?: string | null; vendedor?: string | null; now?: Date } = {}): ContactLink {
  const list = ordered(contacts, opts.contactId);
  if (tipo === "llamar" || tipo === "encuesta") {
    for (const c of list) {
      const p = phonesIn(c.telefono)[0];
      if (p) return { href: `tel:+${p.e164}`, falta: null, contacto: c, destino: p.display };
    }
    return { href: null, falta: "telefono", contacto: list[0] ?? null, destino: null };
  }
  if (tipo === "whatsapp") {
    for (const c of list) {
      const p = phonesIn(c.telefono).find((x) => x.tipo === "movil");
      if (p) {
        const texto = opts.texto ?? saludo({ contacto: c.nombre, vendedor: opts.vendedor, now: opts.now });
        return { href: waHref(p.e164, texto), falta: null, contacto: c, destino: p.display };
      }
    }
    return { href: null, falta: "celular", contacto: list[0] ?? null, destino: null };
  }
  if (tipo === "correo") {
    for (const c of list) {
      if (isEmail(c.email)) return { href: mailtoHref(c.email, { asunto: opts.asunto ?? "360 Tyres", cuerpo: opts.texto }), falta: null, contacto: c, destino: c.email!.trim() };
    }
    return { href: null, falta: "correo", contacto: list[0] ?? null, destino: null };
  }
  return { href: null, falta: null, contacto: list.find((c) => c.id === opts.contactId) ?? null, destino: null };
}
