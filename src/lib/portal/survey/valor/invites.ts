/**
 * Corrida N, punto 3 — invitar a toda la cartera a la encuesta de valor (pestaña "Invitaciones" de /portal/encuestas y
 * comandos `encuesta` / `encuestas` del bot).
 *
 * Clientes reales = los RUC con ventas reales (salesByClient: sin demo ni anuladas, la línea cuenta para el cliente final
 * si lo hay) que son empresas del portal. Quedan fuera, y se informan aparte sin tocar nada:
 *   - los RUC con ventas que no están en el portal (fuera del padrón): no tienen enlace personal (es por empresa); se
 *     invitan con el enlace general (que pide RUC o razón social) o se crean con "nueva empresa" y entonces aparecen;
 *   - las entidades de leasing (sales.leasingRucs: el banco no es el cliente) y los documentos que no son RUC (DNI…).
 * Alcance: vendedor, sus empresas (dueño); supervisor y admin, todas; el técnico no entra.
 *
 * Estado por empresa (lo más avanzado gana): respondió (una respuesta completa que no es de prueba) · parcial (una a
 * medias) · abrió (el enlace personal se abrió de verdad: las aperturas de prueba no cuentan) · invitado (hay una
 * invitación registrada) · sin invitar. Las respuestas del enlace general enlazadas a la empresa también cuentan.
 * Recordatorio: a los `recordatorioDias` días de la última invitación, si no respondió y aún no tiene recordatorio (uno solo).
 */
import { loadExcelJS } from "../../../lazy-modules";
import { canSeeAll } from "../../auth/permissions";
import { loadSalesSettings } from "../../sales/config";
import { tipoCliente } from "../../centro/tipo-cliente";
import { TIPOS_CLIENTE, type TipoCliente } from "../../store/types";
import type { Company, Contact, IsoDate, PortalStore, PortalUser, SalesClientRow, ValueInvite, ValueInviteCanal, ValueInviteTipo, ValueSurveyLink, ValueSurveyResponse } from "../../store/types";
import { limaDateKey } from "../../ui/time";
import { isEmail, sendSurveyEmail, surveyEmailReady, type SurveyEmailSender } from "../email";
import { hashSurveyToken } from "../tokens";
import { loadValorConfig, type ValorConfig } from "./config";
import { firmaLine, loadSurveyFirma, surveyReplyTo } from "../encuestas-config";
import { fillTemplate, formatMobile, greeting, peruMobile, type InviteSigner, type InviteTipo } from "./invite-texts";
import { ensureValueLink, valueLinkToken, valueLinkUrl, type CompanyValueLink } from "./tokens";

type Env = Record<string, string | undefined>;
type UserLike = Pick<PortalUser, "id" | "rol" | "activo">;

export type InviteEstado = "sin_invitar" | "invitado" | "abrio" | "parcial" | "respondio";

export const INVITE_ESTADOS: InviteEstado[] = ["sin_invitar", "invitado", "abrio", "parcial", "respondio"];
export const ESTADO_LABEL: Record<InviteEstado, string> = { sin_invitar: "sin invitar", invitado: "invitado", abrio: "abrió", parcial: "parcial", respondio: "respondió" };
export const CANAL_LABEL: Record<ValueInviteCanal, string> = { correo_cco: "correo (CCO)", correo_personal: "correo personalizado", whatsapp: "WhatsApp", correo_portal: "correo desde el portal" };
/** Canales que el vendedor marca a mano (correo_portal lo registra el envío directo). */
export const MANUAL_CANALES: ValueInviteCanal[] = ["correo_cco", "correo_personal", "whatsapp"];

// ── alcance ──

/** Vendedor, supervisor y admin activos (el técnico no trabaja la cartera). */
export function canUseValueInvites(user: UserLike | null | undefined): boolean {
  return !!user && user.activo && (user.rol === "vendedor" || user.rol === "supervisor" || user.rol === "admin");
}

/** Importar contactos (pantalla y CLI): supervisor y admin. */
export function canImportContacts(user: UserLike | null | undefined): boolean {
  return canSeeAll(user);
}

/** null = no entra; all = todas las empresas; si no, solo las del dueño. */
export function inviteScope(user: UserLike | null | undefined): { all: true } | { ownerUserId: number } | null {
  if (!canUseValueInvites(user)) return null;
  return canSeeAll(user) ? { all: true } : { ownerUserId: user!.id };
}

export function inScope(user: UserLike | null | undefined, company: Pick<Company, "ownerUserId">): boolean {
  const s = inviteScope(user);
  if (!s) return false;
  return "all" in s || company.ownerUserId === s.ownerUserId;
}

// ── estado ──

export interface InviteContact {
  id: number;
  nombre: string;
  cargo: string | null;
  /** Correo válido, o null. */
  email: string | null;
  /** Celular peruano "51987654321", o null. */
  celular: string | null;
  telefono: string | null;
}

export interface InviteRow {
  companyId: number;
  ruc: string;
  razonSocial: string;
  departamento: string | null;
  unidades: number;
  ownerUserId: number | null;
  ownerName: string | null;
  /** Última compra real. */
  ultimaCompra: IsoDate;
  estado: InviteEstado;
  /** Última invitación (tipo invitación) registrada. */
  invitadoAt: Date | null;
  invitadoCanal: ValueInviteCanal | null;
  recordatorioAt: Date | null;
  /** Le toca el recordatorio (lista "Invitados sin responder"). */
  recordatorioPendiente: boolean;
  abiertoAt: Date | null;
  parciales: number;
  completas: number;
  contacts: InviteContact[];
  /** Corrida P: tipo de cliente (confirmado o sugerido con sus ventas). Opcional en filas armadas a mano. */
  tipo?: TipoCliente;
  /** Enlace personal (si se pidió armarlos). */
  url: string | null;
}

export interface CompanySurveyFacts {
  invites: Pick<ValueInvite, "tipo" | "canal" | "createdAt">[];
  links: Pick<ValueSurveyLink, "firstOpenedAt">[];
  /** Respuestas que no son de prueba (las de prueba se descartan igual aquí). */
  responses: Pick<ValueSurveyResponse, "estado" | "esPrueba">[];
}

/** Estado de la empresa (puro). */
export function inviteEstado(f: CompanySurveyFacts): InviteEstado {
  const real = f.responses.filter((r) => !r.esPrueba);
  if (real.some((r) => r.estado === "completa")) return "respondio";
  if (real.length) return "parcial";
  if (f.links.some((l) => l.firstOpenedAt)) return "abrio";
  if (f.invites.length) return "invitado";
  return "sin_invitar";
}

const DAY = 86_400_000;

/** Le toca el recordatorio: invitada hace `dias` días o más (la última invitación), sin responder y sin recordatorio previo. */
export function reminderPending(f: Pick<CompanySurveyFacts, "invites">, estado: InviteEstado, now: Date, dias: number): boolean {
  if (estado === "respondio" || estado === "sin_invitar") return false;
  if (f.invites.some((i) => i.tipo === "recordatorio")) return false;
  const inv = f.invites.filter((i) => i.tipo === "invitacion");
  if (!inv.length) return false;
  const last = Math.max(...inv.map((i) => i.createdAt.getTime()));
  return now.getTime() - last >= dias * DAY;
}

// ── lista ──

export interface InviteData {
  rows: InviteRow[];
  /** RUC con ventas reales que no están en el portal (solo supervisor y admin; vacío para el vendedor). */
  sinEmpresa: SalesClientRow[];
  /** Clientes con ventas reales con DNI u otro documento (sin RUC): no se invitan desde aquí. */
  otrosDocumentos: number;
}

function toContact(c: Contact): InviteContact {
  return { id: c.id, nombre: c.nombre, cargo: c.cargo, email: isEmail(c.email) ? c.email.trim() : null, celular: peruMobile(c.telefono), telefono: c.telefono?.trim() || null };
}

/** Primero quien tiene correo y celular, luego correo, luego celular; a igualdad, el más antiguo. */
export function sortContacts(list: InviteContact[]): InviteContact[] {
  const rank = (c: InviteContact) => (c.email && c.celular ? 0 : c.email ? 1 : c.celular ? 2 : 3);
  return [...list].sort((a, b) => rank(a) - rank(b) || a.id - b.id);
}

/**
 * Enlaces personales de varias empresas con pocas consultas: una lectura de todos los enlaces y, solo para las que no
 * tienen uno vigente que coincida con el secreto, ensureValueLink (lo crea). Mismo resultado que ensureValueLink una por una.
 */
export async function ensureValueLinksBatch(
  store: PortalStore,
  companyIds: number[],
  opts: { userId?: number | null; now?: Date; env?: Env; /** Los enlaces de esas empresas ya leídos (no se vuelven a pedir). */ links?: ValueSurveyLink[] } = {},
): Promise<Map<number, CompanyValueLink>> {
  const env = opts.env ?? process.env;
  const out = new Map<number, CompanyValueLink>();
  if (!companyIds.length) return out;
  const active = new Map<number, ValueSurveyLink>();
  for (const l of opts.links ?? (await store.listValueLinks({ companyIds }))) {
    if (l.revokedAt) continue;
    const cur = active.get(l.companyId);
    if (!cur || l.version > cur.version || (l.version === cur.version && l.id > cur.id)) active.set(l.companyId, l);
  }
  for (const id of companyIds) {
    const l = active.get(id);
    if (l) {
      const token = valueLinkToken(id, l.version, env);
      if (hashSurveyToken(token) === l.tokenHash) {
        out.set(id, { link: l, token, url: valueLinkUrl(token, env) });
        continue;
      }
    }
    out.set(id, await ensureValueLink(store, id, opts));
  }
  return out;
}

export interface LoadInviteOptions {
  now?: Date;
  env?: Env;
  cfg?: ValorConfig;
  /** RUC de leasing (por defecto config/portal.json → sales.leasingRucs). */
  leasingRucs?: string[];
  /** Arma (y crea si faltan) los enlaces personales. Lanza PortalAuthConfigError sin secreto. */
  withLinks?: boolean;
}

/** Clientes reales en el alcance del usuario, con contactos, estado y (si se pide) enlace personal. Sin filtros. */
export async function loadInviteData(store: PortalStore, user: PortalUser, opts: LoadInviteOptions = {}): Promise<InviteData> {
  const scope = inviteScope(user);
  const empty: InviteData = { rows: [], sinEmpresa: [], otrosDocumentos: 0 };
  if (!scope) return empty;
  const now = opts.now ?? new Date();
  const cfg = opts.cfg ?? loadValorConfig();
  const leasing = new Set(opts.leasingRucs ?? loadSalesSettings().leasingRucs);
  const sales = await store.salesByClient();
  const conRuc = sales.filter((r) => r.docCliente === "ruc" && !leasing.has(r.ruc));
  const otrosDocumentos = sales.filter((r) => r.docCliente !== "ruc").length;
  const companies = conRuc.length ? await store.getCompaniesByRucs(conRuc.map((r) => r.ruc)) : [];
  const byRuc = new Map(companies.map((c) => [c.ruc.replace(/\D/g, ""), c]));
  const sinEmpresa = "all" in scope ? conRuc.filter((r) => !byRuc.has(r.ruc)).sort((a, b) => b.ultimaFecha.localeCompare(a.ultimaFecha) || a.ruc.localeCompare(b.ruc)) : [];
  const ultima = new Map<number, IsoDate>();
  const mine: Company[] = [];
  const tipoDe = new Map<number, TipoCliente>();
  for (const r of conRuc) {
    const c = byRuc.get(r.ruc);
    if (!c || !("all" in scope || c.ownerUserId === scope.ownerUserId)) continue;
    if (!tipoDe.has(c.id)) tipoDe.set(c.id, tipoCliente(c, r, { leasingRucs: [...leasing] }).tipo);
    if (!ultima.has(c.id)) mine.push(c);
    if (!ultima.has(c.id) || r.ultimaFecha > ultima.get(c.id)!) ultima.set(c.id, r.ultimaFecha);
  }
  const ids = mine.map((c) => c.id);
  if (!ids.length) return { rows: [], sinEmpresa, otrosDocumentos };
  const [invites, links, responses, users, contacts] = await Promise.all([
    store.listValueInvites({ companyIds: ids }),
    store.listValueLinks({ companyIds: ids }),
    store.listValueResponses({ companyIds: ids }),
    store.listUsers(),
    // corrida R: una sola consulta para los contactos de todas las empresas (antes una por empresa, de 10 en 10)
    store.listContactsFor(ids),
  ]);
  const contactsOf = new Map<number, Contact[]>();
  for (const ct of contacts) contactsOf.set(ct.companyId, [...(contactsOf.get(ct.companyId) ?? []), ct]);
  const group = <T extends { companyId: number | null }>(list: T[]) => {
    const m = new Map<number, T[]>();
    for (const x of list) if (x.companyId !== null) m.set(x.companyId, [...(m.get(x.companyId) ?? []), x]);
    return m;
  };
  const inv = group(invites);
  const lnk = group(links);
  const rsp = group(responses);
  const userName = new Map(users.map((u) => [u.id, u.nombre]));
  const urls = opts.withLinks ? await ensureValueLinksBatch(store, ids, { userId: user.id, now, env: opts.env, links }) : null;
  const rows = mine.map((c): InviteRow => {
    const f: CompanySurveyFacts = { invites: inv.get(c.id) ?? [], links: lnk.get(c.id) ?? [], responses: rsp.get(c.id) ?? [] };
    const estado = inviteEstado(f);
    const invs = f.invites.filter((x) => x.tipo === "invitacion");
    const lastInv = invs[invs.length - 1] ?? null;
    const rec = f.invites.find((x) => x.tipo === "recordatorio") ?? null;
    const opened = f.links.map((l) => l.firstOpenedAt).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
    const real = f.responses.filter((r) => !r.esPrueba);
    return {
      companyId: c.id,
      ruc: c.ruc,
      razonSocial: c.razonSocial,
      departamento: c.departamento,
      unidades: c.unidades,
      ownerUserId: c.ownerUserId,
      ownerName: c.ownerUserId !== null ? (userName.get(c.ownerUserId) ?? null) : null,
      ultimaCompra: ultima.get(c.id)!,
      estado,
      invitadoAt: lastInv?.createdAt ?? null,
      invitadoCanal: lastInv?.canal ?? null,
      recordatorioAt: rec?.createdAt ?? null,
      recordatorioPendiente: reminderPending(f, estado, now, cfg.invitaciones.recordatorioDias),
      abiertoAt: opened,
      parciales: real.filter((r) => r.estado === "parcial").length,
      completas: real.filter((r) => r.estado === "completa").length,
      contacts: sortContacts((contactsOf.get(c.id) ?? []).map(toContact)),
      tipo: tipoDe.get(c.id),
      url: urls?.get(c.id)?.url ?? null,
    };
  });
  rows.sort((a, b) => a.razonSocial.localeCompare(b.razonSocial, "es", { numeric: true }) || a.companyId - b.companyId);
  return { rows, sinEmpresa, otrosDocumentos };
}

// ── filtros ──

export type FlotaTramo = "menor" | "10-29" | "30-99" | "100+";
export const FLOTA_TRAMOS: { id: FlotaTramo; label: string }[] = [
  { id: "menor", label: "Menos de 10" },
  { id: "10-29", label: "10–29" },
  { id: "30-99", label: "30–99" },
  { id: "100+", label: "100 o más" },
];
export type CompraTramo = "3" | "6" | "12" | "antes";
export const COMPRA_TRAMOS: { id: CompraTramo; label: string }[] = [
  { id: "3", label: "Últimos 3 meses" },
  { id: "6", label: "Últimos 6 meses" },
  { id: "12", label: "Último año" },
  { id: "antes", label: "Hace más de un año" },
];

export function flotaTramo(unidades: number): FlotaTramo {
  return unidades >= 100 ? "100+" : unidades >= 30 ? "30-99" : unidades >= 10 ? "10-29" : "menor";
}

export interface InviteFilter {
  /** Id del vendedor dueño, o "sin" (sin dueño). */
  vendedor?: string;
  flota?: FlotaTramo;
  compra?: CompraTramo;
  departamento?: string;
  estado?: InviteEstado;
  /** Razón social o RUC. */
  q?: string;
  /** Corrida P: tipo de cliente. */
  tipo?: TipoCliente;
}

const pick = <T extends string>(v: unknown, allowed: readonly T[]): T | undefined => (typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : undefined);
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function parseInviteFilter(sp: Record<string, string | string[] | undefined>): InviteFilter {
  const vendedor = one(sp.vendedor);
  const departamento = one(sp.dep)?.trim();
  const q = one(sp.q)?.trim();
  return {
    vendedor: vendedor === "sin" || /^\d{1,9}$/.test(vendedor ?? "") ? vendedor : undefined,
    flota: pick(one(sp.flota), FLOTA_TRAMOS.map((t) => t.id)),
    compra: pick(one(sp.compra), COMPRA_TRAMOS.map((t) => t.id)),
    departamento: departamento ? departamento.slice(0, 60) : undefined,
    estado: pick(one(sp.estado), INVITE_ESTADOS),
    q: q ? q.slice(0, 80) : undefined,
    tipo: pick(one(sp.tipo), TIPOS_CLIENTE),
  };
}

function monthsAgo(now: Date, months: number): IsoDate {
  const d = new Date(now.getTime());
  d.setUTCMonth(d.getUTCMonth() - months);
  return limaDateKey(d);
}

const foldText = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

export function filterInviteRows(rows: InviteRow[], f: InviteFilter, now: Date = new Date()): InviteRow[] {
  const q = f.q ? foldText(f.q) : null;
  return rows.filter((r) => {
    if (f.vendedor === "sin" ? r.ownerUserId !== null : f.vendedor && String(r.ownerUserId) !== f.vendedor) return false;
    if (f.flota && flotaTramo(r.unidades) !== f.flota) return false;
    if (f.compra) {
      const cut = monthsAgo(now, f.compra === "antes" ? 12 : Number(f.compra));
      if (f.compra === "antes" ? r.ultimaCompra >= cut : r.ultimaCompra < cut) return false;
    }
    if (f.departamento && (r.departamento ?? "").toUpperCase() !== f.departamento.toUpperCase()) return false;
    if (f.estado && r.estado !== f.estado) return false;
    if (f.tipo && (r.tipo ?? "sin_clasificar") !== f.tipo) return false;
    if (q && !foldText(r.razonSocial).includes(q) && !r.ruc.includes(q.replace(/\D/g, "") || "\u0000")) return false;
    return true;
  });
}

// ── resúmenes ──

export interface ContactCoverage {
  clientes: number;
  /** Con al menos un correo o un celular. */
  conContacto: number;
  sinContacto: number;
  conCorreo: number;
  conCelular: number;
}

export function contactCoverage(rows: Pick<InviteRow, "contacts">[]): ContactCoverage {
  const conCorreo = rows.filter((r) => r.contacts.some((c) => c.email)).length;
  const conCelular = rows.filter((r) => r.contacts.some((c) => c.celular)).length;
  const conContacto = rows.filter((r) => r.contacts.some((c) => c.email || c.celular)).length;
  return { clientes: rows.length, conContacto, sinContacto: rows.length - conContacto, conCorreo, conCelular };
}

export interface InviteProgress {
  clientes: number;
  invitados: number;
  abrieron: number;
  parciales: number;
  respondieron: number;
  /** % de invitados que respondió (null sin invitados). */
  tasa: number | null;
  recordatoriosPendientes: number;
}

export function inviteProgress(rows: Pick<InviteRow, "estado" | "recordatorioPendiente">[]): InviteProgress {
  const count = (...e: InviteEstado[]) => rows.filter((r) => e.includes(r.estado)).length;
  const invitados = count("invitado", "abrio", "parcial", "respondio");
  const respondieron = count("respondio");
  return {
    clientes: rows.length,
    invitados,
    abrieron: count("abrio", "parcial", "respondio"),
    parciales: count("parcial"),
    respondieron,
    tasa: invitados ? Math.round((respondieron / invitados) * 100) : null,
    recordatoriosPendientes: rows.filter((r) => r.recordatorioPendiente).length,
  };
}

/** Correos de las empresas (todos sus contactos con correo), sin repetir. */
export function rowEmails(rows: Pick<InviteRow, "contacts">[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of rows)
    for (const c of r.contacts)
      if (c.email && !seen.has(c.email.toLowerCase())) {
        seen.add(c.email.toLowerCase());
        out.push(c.email);
      }
  return out;
}

// ── firma ──

/** Quien firma: el usuario, con el cargo de config (cargoPorUsuario por su WhatsApp, si no cargoPorRol) y su celular. */
export function inviteSigner(user: Pick<PortalUser, "nombre" | "rol" | "whatsapp">, cfg: ValorConfig = loadValorConfig()): InviteSigner {
  const wa = (user.whatsapp ?? "").replace(/\D/g, "");
  const cargo = (wa && cfg.invitaciones.cargoPorUsuario[wa]) || cfg.invitaciones.cargoPorRol[user.rol] || "Asesor comercial";
  return { nombre: user.nombre, cargo, celular: formatMobile(wa) };
}

// ── combinación de correspondencia ──

export interface MergeRow {
  ruc: string;
  razonSocial: string;
  contacto: string;
  correo: string;
  celular: string;
  enlace: string;
  saludo: string;
}

/** Una fila por contacto (las que tienen correo primero); la empresa sin contactos, una fila sin contacto. */
export function mergeRows(rows: Pick<InviteRow, "ruc" | "razonSocial" | "contacts" | "url">[]): MergeRow[] {
  const out: MergeRow[] = [];
  for (const r of rows) {
    const url = r.url ?? "";
    if (!r.contacts.length) out.push({ ruc: r.ruc, razonSocial: r.razonSocial, contacto: "", correo: "", celular: "", enlace: url, saludo: greeting(null, r.razonSocial) });
    for (const c of r.contacts)
      out.push({ ruc: r.ruc, razonSocial: r.razonSocial, contacto: c.nombre, correo: c.email ?? "", celular: formatMobile(c.celular) ?? c.telefono ?? "", enlace: url, saludo: greeting(c.nombre, r.razonSocial) });
  }
  return out;
}

/** Encabezados sin tildes ni espacios: Word los muestra como campos combinados. */
const MERGE_HEADERS: [keyof MergeRow, string][] = [
  ["razonSocial", "Razon_social"],
  ["contacto", "Contacto"],
  ["correo", "Correo"],
  ["celular", "Celular"],
  ["enlace", "Enlace"],
  ["saludo", "Saludo"],
  ["ruc", "RUC"],
];

export async function mergeXlsx(rows: MergeRow[]): Promise<Buffer> {
  const wb = new (await loadExcelJS()).Workbook();
  const ws = wb.addWorksheet("Invitaciones");
  ws.columns = MERGE_HEADERS.map(([key, header]) => ({ header, key, width: key === "enlace" ? 70 : key === "razonSocial" ? 40 : 24 }));
  ws.getRow(1).font = { bold: true };
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const csvCell = (v: string) => (/[",\r\n]/.test(v) || /^[=+\-@]/.test(v) ? `"${(/^[=+\-@]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"` : v);

/** CSV UTF-8 con BOM (Excel lo abre con tildes); las celdas que empiezan con = + - @ van con ' (no son fórmulas). */
export function mergeCsv(rows: MergeRow[]): string {
  const lines = [MERGE_HEADERS.map(([, h]) => h).join(",")];
  for (const r of rows) lines.push(MERGE_HEADERS.map(([k]) => csvCell(r[k])).join(","));
  return `﻿${lines.join("\r\n")}\r\n`;
}

// ── registrar invitaciones ──

export interface MarkResult {
  registradas: number;
  /** Fuera del alcance del usuario, inexistentes o (recordatorio) con recordatorio previo. */
  omitidas: number;
}

/** "Marcar como invitados": registra fecha, canal, tipo y usuario. Solo empresas del alcance; un solo recordatorio por empresa. */
export async function markInvited(
  store: PortalStore,
  user: PortalUser,
  input: { companyIds: number[]; canal: ValueInviteCanal; tipo: ValueInviteTipo; now?: Date },
): Promise<MarkResult> {
  const ids = [...new Set(input.companyIds.filter((n) => Number.isSafeInteger(n) && n > 0))];
  const ok: number[] = [];
  for (const id of ids) {
    const c = await store.getCompany(id);
    if (c && inScope(user, c)) ok.push(id);
  }
  let targets = ok;
  if (input.tipo === "recordatorio" && ok.length) {
    const had = new Set((await store.listValueInvites({ companyIds: ok })).filter((i) => i.tipo === "recordatorio").map((i) => i.companyId));
    targets = ok.filter((id) => !had.has(id));
  }
  if (targets.length) {
    // corrida M: con qué firma salió (para comparar la tasa de respuesta entre firmas)
    const firma = firmaLine(await loadSurveyFirma(store));
    await store.recordValueInvites(targets.map((companyId) => ({ companyId, canal: input.canal, tipo: input.tipo, userId: user.id, at: input.now, firma })));
  }
  return { registradas: targets.length, omitidas: input.companyIds.length - targets.length };
}

/** "56 clientes marcados como invitados." / "1 recordatorio registrado (…)". */
export function markInvitedMessage(r: MarkResult, tipo: ValueInviteTipo): string {
  const n = r.registradas;
  const pl = n === 1 ? "" : "s";
  const head = tipo === "recordatorio" ? `${n} recordatorio${pl} registrado${pl}` : `${n} cliente${pl} marcado${pl} como invitado${pl}`;
  if (!r.omitidas) return `${head}.`;
  const one = r.omitidas === 1;
  const why = tipo === "recordatorio" ? `ya tenía${one ? "" : "n"} su recordatorio o no ${one ? "es" : "son"} de su cartera` : `no ${one ? "es" : "son"} de su cartera`;
  return `${head} (${r.omitidas} sin registrar: ${why}).`;
}

// ── envío directo (preparado y apagado) ──

/** Encendido solo con invitaciones.envioDirecto y Resend con remitente verificado. */
export function directSendEnabled(cfg: ValorConfig, env: Env = process.env): boolean {
  return cfg.invitaciones.envioDirecto && surveyEmailReady(env);
}

export interface DirectSendResult {
  enviados: number;
  sinCorreo: number;
  errores: string[];
}

/**
 * Envío directo desde el portal con el mismo texto (plantilla personal con el enlace personal), un correo por contacto con
 * correo; registra la invitación (canal correo_portal) de cada empresa a la que salió al menos uno. No hace nada apagado.
 */
export async function sendDirectInvites(
  store: PortalStore,
  user: PortalUser,
  input: { rows: InviteRow[]; tipo: InviteTipo; subject: string; template: string; env?: Env; now?: Date; cfg?: ValorConfig; sendEmail?: SurveyEmailSender },
): Promise<DirectSendResult> {
  const env = input.env ?? process.env;
  const cfg = input.cfg ?? loadValorConfig();
  const out: DirectSendResult = { enviados: 0, sinCorreo: 0, errores: [] };
  if (!directSendEnabled(cfg, env)) return { ...out, errores: ["El envío directo está apagado."] };
  const rows = input.rows.filter((r) => inScope(user, r));
  const links = await ensureValueLinksBatch(store, rows.map((r) => r.companyId), { userId: user.id, now: input.now, env });
  const done: number[] = [];
  const firma = await loadSurveyFirma(store);
  const reply = surveyReplyTo(env);
  for (const r of rows) {
    const withEmail = r.contacts.filter((c) => c.email);
    if (!withEmail.length) {
      out.sinCorreo++;
      continue;
    }
    let sent = false;
    for (const c of withEmail) {
      const text = fillTemplate(input.template, { saludo: greeting(c.nombre, r.razonSocial), empresa: r.razonSocial, enlace: links.get(r.companyId)!.url });
      const res = await (input.sendEmail ?? sendSurveyEmail)({
          to: c.email!,
          subject: input.subject,
          text: reply.kind === "sin_buzon" ? `${text}\n\n${reply.pie}` : text,
          html: textToHtml(reply.kind === "sin_buzon" ? `${text}\n\n${reply.pie}` : text),
          replyTo: reply.kind === "reply_to" ? reply.email : null,
          fromName: firma.remitente,
        }, env);
      if (res.sent) {
        out.enviados++;
        sent = true;
      } else out.errores.push(`${r.razonSocial}: ${res.error ?? "no se pudo enviar"}`);
    }
    if (sent) done.push(r.companyId);
  }
  if (done.length) await store.recordValueInvites(done.map((companyId) => ({ companyId, canal: "correo_portal" as const, tipo: input.tipo, userId: user.id, at: input.now, firma: firmaLine(firma) })));
  return out;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function textToHtml(text: string): string {
  const body = esc(text)
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`)
    .join("\n");
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#16181c;max-width:560px">${body}</div>`;
}
