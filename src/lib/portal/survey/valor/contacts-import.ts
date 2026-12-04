/**
 * Corrida N, punto 3 — importar contactos de clientes desde un Excel (.xlsx) o CSV (pantalla en /portal/encuestas para
 * supervisor y admin, y `npm run portal:import-contactos`). Los archivos con correos de clientes van bajo data/ (nunca a git).
 *
 * Columnas, con cualquier nombre razonable (sin importar mayúsculas, tildes ni espacios): RUC, razón social (o empresa,
 * cliente), nombre (o contacto), cargo (o puesto), correo (e-mail, email, mail) y celular (teléfono, móvil, whatsapp;
 * con varias columnas de teléfono se toma el primer celular). La fila de encabezados puede estar en cualquiera de las
 * primeras 20 filas.
 *
 * La empresa se busca por RUC; sin RUC, por razón social exacta (sin S.A.C. ni tildes). Un contacto ya guardado de la
 * misma empresa con el mismo correo, o el mismo celular, o el mismo nombre (sin tildes ni mayúsculas) se actualiza o
 * completa (lo del archivo manda; el nombre solo reemplaza a "Sin nombre"); si no, se crea. Volver a importar el mismo
 * archivo no crea nada. Nunca borra contactos.
 */
import { loadCsv, loadExcel, type Matrix } from "../../../ingest/tabular";
import { fold } from "../../../tyre/brands";
import { companyKey, findCompanies } from "../../bot/companies";
import type { Company, Contact, ContactPatch, PortalStore } from "../../store/types";
import { isEmail } from "../email";
import type { ContactImportResult } from "./contacts-import-summary";
import { peruMobile, SIN_NOMBRE } from "./invite-texts";

export { importSummary, type ContactImportResult } from "./contacts-import-summary";

export type ContactField = "ruc" | "razon" | "nombre" | "cargo" | "email" | "telefono";

/** Sobre el encabezado plegado (fold: minúsculas, sin tildes, signos como espacios). El orden importa: razón social antes que nombre. */
const HEADER_RULES: [ContactField, RegExp][] = [
  ["ruc", /^(?:n(?:ro|um|umero)?\s*(?:de\s+)?)?ruc(?:\s+.*)?$/],
  ["razon", /^(?:razon\s+social|empresa|cliente|compania|nombre\s+(?:de\s+la\s+)?empresa|nombre\s+(?:del\s+)?cliente|denominacion)(?:\s+.*)?$/],
  ["email", /^(?:correo(?:\s+electronico)?|e\s*mail|email|mail)(?:\s+.*)?$/],
  ["telefono", /^(?:celular|cel|telefono|telf|tel|fono|movil|whatsapp|wsp|numero\s+de\s+(?:celular|telefono|contacto)|nro\s+(?:de\s+)?(?:celular|telefono))(?:\s+.*)?$/],
  ["cargo", /^(?:cargo|puesto|posicion|funcion|area)(?:\s+.*)?$/],
  ["nombre", /^(?:nombres?|contacto|persona(?:\s+de\s+contacto)?|nombre\s+(?:del\s+)?contacto|nombres?\s+y\s+apellidos?|apellidos?\s+y\s+nombres?|representante)$/],
];

export function headerField(cell: string): ContactField | null {
  const t = fold(cell ?? "").trim();
  if (!t) return null;
  for (const [f, re] of HEADER_RULES) if (re.test(t)) return f;
  return null;
}

export interface HeaderMap {
  row: number;
  cols: Partial<Record<Exclude<ContactField, "telefono">, number>> & { telefono: number[] };
}

/** Primera fila (de las 20 primeras) con empresa (RUC o razón social) y algún dato de contacto. */
export function detectContactHeader(rows: Matrix): HeaderMap | null {
  for (let r = 0; r < Math.min(rows.length, 20); r++) {
    const cols: HeaderMap["cols"] = { telefono: [] };
    (rows[r] ?? []).forEach((cell, i) => {
      const f = headerField(cell);
      if (!f) return;
      if (f === "telefono") cols.telefono.push(i);
      else if (cols[f] === undefined) cols[f] = i;
    });
    const company = cols.ruc !== undefined || cols.razon !== undefined;
    const contact = cols.nombre !== undefined || cols.email !== undefined || cols.telefono.length > 0;
    if (company && contact) return { row: r, cols };
  }
  return null;
}

export interface ParsedContactRow {
  /** Fila del archivo (1 = primera). */
  fila: number;
  ruc: string | null;
  razon: string | null;
  nombre: string | null;
  cargo: string | null;
  email: string | null;
  /** Celular normalizado ("987654321") si hay uno; si no, el teléfono tal cual. */
  telefono: string | null;
  /** Por qué la fila no sirve (null = válida). */
  invalida: string | null;
}

const clean = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim() || null;

export function parseContactMatrix(rows: Matrix): { rows: ParsedContactRow[]; error: string | null } {
  const h = detectContactHeader(rows);
  if (!h) return { rows: [], error: "No encontré los encabezados: hace falta una columna de RUC o razón social y otra de nombre, correo o celular." };
  const out: ParsedContactRow[] = [];
  for (let r = h.row + 1; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const get = (i: number | undefined) => (i === undefined ? null : clean(row[i]));
    if (!row.some((c) => clean(c))) continue;
    const rucRaw = get(h.cols.ruc);
    const rucDigits = rucRaw ? rucRaw.replace(/\D/g, "") : "";
    const emailRaw = get(h.cols.email);
    const email = emailRaw ? emailRaw.replace(/^mailto:/i, "").replace(/\s+/g, "").toLowerCase() : null;
    const phones = h.cols.telefono.map((i) => get(i)).filter((p): p is string => !!p);
    const mobile = phones.map((p) => peruMobile(p)).find((m) => m) ?? null;
    const telefono = mobile ? mobile.slice(2) : (phones[0] ?? null);
    const nombre = get(h.cols.nombre);
    const p: ParsedContactRow = { fila: r + 1, ruc: rucDigits || null, razon: get(h.cols.razon), nombre, cargo: get(h.cols.cargo), email, telefono, invalida: null };
    if (!p.ruc && !p.razon) p.invalida = "sin RUC ni razón social";
    else if (rucRaw && rucDigits.length !== 11) p.invalida = `RUC no válido (${rucRaw})`;
    else if (email && !isEmail(email)) p.invalida = `correo no válido (${emailRaw})`;
    else if (!nombre && !email && !telefono) p.invalida = "sin nombre, correo ni teléfono";
    out.push(p);
  }
  return { rows: out, error: null };
}

/** .xlsx (firma ZIP) o CSV (texto); la primera hoja con encabezados reconocibles. */
export async function readContactsFile(bytes: Buffer, fileName: string): Promise<{ rows: ParsedContactRow[]; error: string | null }> {
  const isZip = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (/\.xlsx$/i.test(fileName) || isZip) {
    if (!isZip) return { rows: [], error: "El archivo no es un Excel (.xlsx) válido." };
    let first: { rows: ParsedContactRow[]; error: string | null } | null = null;
    for (const sheet of await loadExcel(bytes)) {
      const r = parseContactMatrix(sheet.rows);
      if (!r.error) return r;
      first ??= r;
    }
    return first ?? { rows: [], error: "El Excel no tiene hojas." };
  }
  if (!/\.(csv|txt)$/i.test(fileName)) return { rows: [], error: "Suba un archivo .xlsx o .csv." };
  let text = bytes.toString("utf8");
  // CSV de Excel en Windows (latin-1): si no es UTF-8 válido, se lee como latin-1
  if (text.includes("�")) text = bytes.toString("latin1");
  // el separador (, o ; de Excel en español) lo detecta papaparse
  return parseContactMatrix(loadCsv(text)[0]?.rows ?? []);
}

// ── importar ──

const sameName = (a: string, b: string) => fold(a).trim() === fold(b).trim();
const phoneKey = (p: string | null | undefined) => {
  const m = peruMobile(p);
  if (m) return m;
  const d = (p ?? "").replace(/\D/g, "");
  return d.length >= 6 ? d : null;
};

/** El contacto guardado que es la misma persona: mismo correo, o mismo celular, o mismo nombre. */
export function findSameContact(list: Contact[], p: Pick<ParsedContactRow, "email" | "telefono" | "nombre">): Contact | null {
  if (p.email) {
    const c = list.find((x) => (x.email ?? "").trim().toLowerCase() === p.email);
    if (c) return c;
  }
  const pk = phoneKey(p.telefono);
  if (pk) {
    const c = list.find((x) => phoneKey(x.telefono) === pk);
    if (c) return c;
  }
  if (p.nombre) {
    const c = list.find((x) => x.nombre !== SIN_NOMBRE && sameName(x.nombre, p.nombre!));
    if (c) return c;
  }
  return null;
}

/** Cambios para completar/actualizar `c` con la fila (vacío = sin cambios). */
export function contactPatch(c: Contact, p: ParsedContactRow): ContactPatch {
  const patch: ContactPatch = {};
  if (p.nombre && (c.nombre === SIN_NOMBRE || !c.nombre.trim())) patch.nombre = p.nombre.slice(0, 120);
  if (p.cargo && (c.cargo ?? "") !== p.cargo && !sameName(c.cargo ?? "", p.cargo)) patch.cargo = p.cargo.slice(0, 120);
  if (p.email && (c.email ?? "").trim().toLowerCase() !== p.email) patch.email = p.email;
  if (p.telefono && phoneKey(c.telefono) !== phoneKey(p.telefono)) patch.telefono = p.telefono.slice(0, 40);
  return patch;
}

async function resolveCompanyFor(store: PortalStore, p: ParsedContactRow, cache: Map<string, Company | null>): Promise<Company | null> {
  const key = p.ruc ? `ruc:${p.ruc}` : `rs:${companyKey(p.razon ?? "")}`;
  if (cache.has(key)) return cache.get(key)!;
  let c: Company | null = null;
  if (p.ruc) c = await store.getCompanyByRuc(p.ruc);
  else if (p.razon && companyKey(p.razon)) {
    const { rows, total } = await findCompanies(store, p.razon, 2);
    if (total === 1 && companyKey(rows[0].razonSocial).replace(/ /g, "") === companyKey(p.razon).replace(/ /g, "")) c = rows[0];
  }
  cache.set(key, c);
  return c;
}

export async function importContacts(store: PortalStore, rows: ParsedContactRow[], opts: { userId?: number | null; dryRun?: boolean } = {}): Promise<ContactImportResult> {
  const dryRun = !!opts.dryRun;
  const out: ContactImportResult = { filas: rows.length, creados: 0, actualizados: 0, sinCambios: 0, desconocidas: [], invalidas: [], dryRun };
  const companies = new Map<string, Company | null>();
  const contacts = new Map<number, Contact[]>();
  let fakeId = -1;
  for (const p of rows) {
    if (p.invalida) {
      out.invalidas.push({ fila: p.fila, motivo: p.invalida });
      continue;
    }
    const company = await resolveCompanyFor(store, p, companies);
    if (!company) {
      out.desconocidas.push({ fila: p.fila, ruc: p.ruc, razon: p.razon });
      continue;
    }
    if (!contacts.has(company.id)) contacts.set(company.id, await store.listContacts(company.id));
    const list = contacts.get(company.id)!;
    const same = findSameContact(list, p);
    if (same) {
      const patch = contactPatch(same, p);
      if (!Object.keys(patch).length) {
        out.sinCambios++;
        continue;
      }
      out.actualizados++;
      const updated = dryRun ? { ...same, ...patch } : ((await store.updateContact(same.id, patch)) ?? { ...same, ...patch });
      list[list.indexOf(same)] = updated;
      continue;
    }
    const input = { companyId: company.id, nombre: (p.nombre ?? SIN_NOMBRE).slice(0, 120), cargo: p.cargo?.slice(0, 120) ?? null, email: p.email, telefono: p.telefono?.slice(0, 40) ?? null, createdBy: opts.userId ?? null };
    const now = new Date();
    const created: Contact = dryRun ? { id: fakeId--, notas: null, createdAt: now, updatedAt: now, ...input, createdBy: input.createdBy } : await store.addContact(input);
    list.push(created);
    out.creados++;
  }
  return out;
}
