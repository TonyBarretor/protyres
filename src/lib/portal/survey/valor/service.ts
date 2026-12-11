/**
 * Corrida N — la encuesta de valor que responde el cliente (sin sesión).
 *
 *   enlace personal (/encuesta/v/<token>): token con forma válida -> getValueLinkByTokenHash; revocado o inexistente =
 *     inválido. Muestra la razón social (es su enlace) y no pide la empresa.
 *   enlace general (/encuesta/valor): paso 0 pide "RUC o razón social"; se busca entre los clientes (RUC exacto de 11
 *     dígitos o razón social normalizada, una sola coincidencia) y se guarda companyId si coincide, siempre empresaTexto.
 *     Nunca se muestra qué empresa se encontró ni si existe: la pantalla siguiente es la misma con o sin coincidencia.
 *
 * Quién responde: una cookie aleatoria (httpOnly, SameSite=Lax, Secure en producción, path = el enlace) cuyo sha256 es
 * respondentHash. Con la misma cookie se retoma en la primera pregunta sin responder; "Empezar una respuesta nueva" crea
 * otra fila (dos personas de la misma empresa = dos respuestas, cada una con su cargo). Cada paso se guarda al avanzar;
 * al enviar el cierre queda completa (exige la 2 y la 9: si falta una, vuelve a esa pregunta).
 *
 * Respuestas de prueba: sesión válida del portal (se valida contra el store, no basta la cookie) -> "sesion"; parámetro
 * ?prueba=1 -> "parametro". No cuentan como apertura del enlace ni salen en resultados (listValueResponses las excluye).
 */
import { createHash, randomBytes } from "node:crypto";
import { getSessionUser } from "../../auth/tokens";
import { companyNameKey, searchTerms } from "../../store/shared";
import type { Company, PortalStore, ValueResponsePatch, ValueSurveyLink, ValueSurveyResponse } from "../../store/types";
import { hashSurveyToken, isSurveyTokenShape } from "../tokens";
import { loadValorConfig, type ValorConfig } from "./config";
import {
  allowedStep,
  isOptionalStep,
  isValorStep,
  missingRequired,
  PASO_CIERRE,
  PASO_PRIMERO,
  parseEmpresaTexto,
  parseValorStep,
  resumeStep,
  shuffledOrder,
  type ValorFieldError,
  type ValorFormLike,
} from "./questions";
import { GENERAL_SURVEY_PATH, VALUE_SURVEY_PATH } from "./tokens";

type Env = Record<string, string | undefined>;

export const RESPONDENT_COOKIE = "valor_resp";
/** La cookie del respondiente dura lo que dure la encuesta (se envía una vez; 6 meses sobran para retomar). */
export const RESPONDENT_COOKIE_DAYS = 180;

export type ValorLinkRef = { kind: "empresa"; token: string } | { kind: "general" };
export type PruebaMotivo = "sesion" | "parametro";

/** Ruta del enlace (también el path de la cookie). El token ya pasó por isSurveyTokenShape: no puede salir de /encuesta/v. */
export function valorPath(ref: ValorLinkRef): string {
  return ref.kind === "general" ? GENERAL_SURVEY_PATH : `${VALUE_SURVEY_PATH}/${ref.token}`;
}

/** URL a la que vuelve la server action (paso, errores y la marca de prueba). */
export function valorStepUrl(ref: ValorLinkRef, q: { p?: number; error?: string[]; prueba?: boolean } = {}): string {
  const sp = new URLSearchParams();
  if (q.p !== undefined) sp.set("p", String(q.p));
  if (q.error?.length) sp.set("error", q.error.join(","));
  if (q.prueba) sp.set("prueba", "1");
  const s = sp.toString();
  return `${valorPath(ref)}${s ? `?${s}` : ""}`;
}

export interface RespondentCookie {
  name: string;
  value: string;
  options: { httpOnly: true; secure: boolean; sameSite: "lax"; path: string; maxAge: number };
}

export function respondentCookie(value: string, ref: ValorLinkRef, env: Env = process.env): RespondentCookie {
  return {
    name: RESPONDENT_COOKIE,
    value,
    options: { httpOnly: true, secure: env.NODE_ENV === "production", sameSite: "lax", path: valorPath(ref), maxAge: RESPONDENT_COOKIE_DAYS * 86_400 },
  };
}

export function respondentHashOf(cookieValue: string): string {
  return createHash("sha256").update(`encuesta-valor:${cookieValue}`).digest("hex");
}

/** Valor de la cookie: 32 bytes aleatorios en base64url. */
export function newRespondentId(): string {
  return randomBytes(32).toString("base64url");
}

function isRespondentId(v: string | null | undefined): v is string {
  return typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);
}

// ── enlaces ──

export type OpenedValueLink = { status: "invalido" } | { status: "ok"; link: ValueSurveyLink; company: Company | null };

/** Enlace personal: forma válida, existe y no está revocado. */
export async function openValueLink(store: PortalStore, token: string | null | undefined): Promise<OpenedValueLink> {
  if (!isSurveyTokenShape(token)) return { status: "invalido" };
  const link = await store.getValueLinkByTokenHash(hashSurveyToken(token));
  if (!link || link.revokedAt) return { status: "invalido" };
  return { status: "ok", link, company: await store.getCompany(link.companyId) };
}

/** Respuesta de esta cookie en ESTE enlace (otra del general o de otro enlace no sirve aquí). */
export async function findRespondent(store: PortalStore, ref: ValorLinkRef, link: ValueSurveyLink | null, cookieValue: string | null | undefined): Promise<ValueSurveyResponse | null> {
  if (!isRespondentId(cookieValue)) return null;
  const r = await store.getValueResponseByRespondent(respondentHashOf(cookieValue));
  if (!r) return null;
  if (ref.kind === "general") return r.origen === "general" ? r : null;
  return r.origen === "empresa" && link !== null && r.linkId === link.id ? r : null;
}

/** "sesion" si la cookie del portal es de una sesión vigente (validada contra el store); "parametro" con ?prueba=1. */
export async function pruebaMotivo(store: PortalStore, opts: { sessionCookie?: string | null; pruebaParam?: boolean; now?: Date }): Promise<PruebaMotivo | null> {
  if (opts.sessionCookie) {
    const user = await getSessionUser(store, opts.sessionCookie, { now: opts.now }).catch(() => null);
    if (user) return "sesion";
  }
  return opts.pruebaParam ? "parametro" : null;
}

const LEGAL_SUFFIX = /(sac|saa|sa|srl|eirl|scrl|sacs|sociedadanonimacerrada|sociedadanonima|empresaindividualderesponsabilidadlimitada)$/;

function nameKeyNoSuffix(s: string): string {
  const k = companyNameKey(s);
  const stripped = k.replace(LEGAL_SUFFIX, "");
  return stripped.length >= 3 ? stripped : k;
}

/**
 * Empresa del texto del enlace general: RUC exacto de 11 dígitos (cualquier empresa con ese RUC), o razón social
 * normalizada igual a la de UN cliente (sin tildes, signos ni la forma societaria: "Transportes Alfa" = "TRANSPORTES
 * ALFA S.A.C."); si ningún cliente coincide, una sola empresa del padrón con esa razón social. Dos o más coincidencias, o
 * ninguna: null (se enlaza a mano después). Nunca se muestra al respondiente.
 */
export async function matchCompanyText(store: PortalStore, texto: string): Promise<number | null> {
  const t = texto.trim();
  const digitsOnly = t.replace(/[\s.\-]/g, "");
  if (/^\d{11}$/.test(digitsOnly)) return (await store.getCompanyByRuc(digitsOnly))?.id ?? null;
  const key = nameKeyNoSuffix(t);
  if (key.length < 3 || !searchTerms(t).compact) return null;
  // primero entre los clientes; si ninguno coincide, en todo el padrón (un cliente con ventas que aún no está marcado)
  for (const esCliente of [true, undefined]) {
    const { rows } = await store.searchCompanies({ q: t, esCliente, page: 1, pageSize: 50 });
    const hits = rows.filter((c) => nameKeyNoSuffix(c.razonSocial) === key);
    if (hits.length === 1) return hits[0]!.id;
    if (hits.length > 1) return null;
  }
  return null;
}

// ── empezar ──

export type StartResult =
  | { ok: true; response: ValueSurveyResponse; cookieValue: string; created: boolean }
  | { ok: false; reason: "invalido" }
  | { ok: false; reason: "datos"; errors: ValorFieldError[] };

export interface StartOptions {
  ref: ValorLinkRef;
  /** Cookie actual del respondiente: si ya tiene una respuesta a medias en este enlace, se sigue con esa. */
  cookieValue?: string | null;
  /** true: "Empezar una respuesta nueva" (otra persona de la misma empresa): siempre una fila nueva. */
  nueva?: boolean;
  /** Paso 0 del enlace general (campo "empresa"). */
  form?: Pick<ValorFormLike, "get">;
  sessionCookie?: string | null;
  pruebaParam?: boolean;
  now?: Date;
  cfg?: ValorConfig;
  rnd?: (n: number) => number;
}

export async function startValueResponse(store: PortalStore, opts: StartOptions): Promise<StartResult> {
  const cfg = opts.cfg ?? loadValorConfig();
  const now = opts.now ?? new Date();
  let link: ValueSurveyLink | null = null;
  let companyId: number | null = null;
  let empresaTexto: string | null = null;
  if (opts.ref.kind === "empresa") {
    const open = await openValueLink(store, opts.ref.token);
    if (open.status !== "ok") return { ok: false, reason: "invalido" };
    link = open.link;
    companyId = link.companyId;
  }
  if (!opts.nueva) {
    const current = await findRespondent(store, opts.ref, link, opts.cookieValue);
    // doble clic en "Empezar" o el inicio viejo en el historial del navegador: no se crea otra fila vacía
    if (current && current.estado !== "completa") return { ok: true, response: current, cookieValue: opts.cookieValue!, created: false };
  }
  if (opts.ref.kind === "general") {
    const parsed = parseEmpresaTexto(opts.form ?? { get: () => null }, cfg);
    if (!parsed.ok) return { ok: false, reason: "datos", errors: parsed.errors };
    empresaTexto = parsed.texto;
    companyId = await matchCompanyText(store, parsed.texto);
  }
  const motivo = await pruebaMotivo(store, { sessionCookie: opts.sessionCookie, pruebaParam: opts.pruebaParam, now });
  const cookieValue = newRespondentId();
  const response = await store.createValueResponse({
    origen: opts.ref.kind,
    linkId: link?.id ?? null,
    companyId,
    empresaTexto,
    respondentHash: respondentHashOf(cookieValue),
    answers: { orden: shuffledOrder(cfg, opts.rnd) },
    esPrueba: motivo !== null,
    pruebaMotivo: motivo,
    at: now,
  });
  return { ok: true, response, cookieValue, created: true };
}

// ── guardar un paso ──

export type StepDir = "siguiente" | "atras" | "saltar";

export function parseStepDir(v: FormDataEntryValue | null): StepDir {
  return v === "atras" || v === "saltar" ? v : "siguiente";
}

export type SaveResult =
  /** `completed`: se completó en esta llamada (para el aviso de respuesta nueva; no en un reenvío). */
  | { ok: true; response: ValueSurveyResponse; next: number | "fin"; completed?: boolean }
  | { ok: false; reason: "invalido" | "sin_respuesta" }
  | { ok: false; reason: "datos"; step: number; errors: ValorFieldError[]; response: ValueSurveyResponse };

export interface SaveOptions {
  ref: ValorLinkRef;
  cookieValue: string | null | undefined;
  step: number;
  dir: StepDir;
  form: ValorFormLike;
  now?: Date;
  cfg?: ValorConfig;
}

/**
 * Guarda el paso y dice a cuál ir. "Siguiente" valida y guarda; "Saltar" (solo opcionales) avanza sin tocar lo guardado;
 * "Atrás" guarda lo que sea válido y vuelve uno. En el cierre, "Siguiente" = enviar: guarda y completa si están la 2 y la
 * 9; si falta una, vuelve a esa pregunta con su error.
 */
export async function saveValueStep(store: PortalStore, opts: SaveOptions): Promise<SaveResult> {
  const cfg = opts.cfg ?? loadValorConfig();
  const now = opts.now ?? new Date();
  let link: ValueSurveyLink | null = null;
  if (opts.ref.kind === "empresa") {
    const open = await openValueLink(store, opts.ref.token);
    if (open.status !== "ok") return { ok: false, reason: "invalido" };
    link = open.link;
  }
  const current = await findRespondent(store, opts.ref, link, opts.cookieValue);
  if (!current) return { ok: false, reason: "sin_respuesta" };
  if (current.estado === "completa") return { ok: true, response: current, next: "fin" };
  if (!isValorStep(opts.step)) return { ok: true, response: current, next: resumeStep(current, cfg) };
  const step = allowedStep(opts.step, current, cfg);
  if (step !== opts.step) return { ok: true, response: current, next: step };

  const dir: StepDir = opts.dir === "saltar" && !isOptionalStep(step) ? "siguiente" : opts.dir;
  if (dir === "saltar") {
    const r = (await store.saveValueResponse(current.id, { paso: step }, now)) ?? current;
    return { ok: true, response: r, next: Math.min(step + 1, PASO_CIERRE) };
  }
  const parsed = parseValorStep(step, opts.form, current.answers, cfg);
  if (dir === "atras") {
    // vuelve sin perder lo que ya marcó en esta pantalla, si es válido; si no, vuelve igual (sin guardar)
    const r = parsed.ok ? ((await store.saveValueResponse(current.id, { answers: parsed.patch }, now)) ?? current) : current;
    return { ok: true, response: r, next: Math.max(step - 1, PASO_PRIMERO) };
  }
  if (!parsed.ok) return { ok: false, reason: "datos", step, errors: parsed.errors, response: current };
  const saved = (await store.saveValueResponse(current.id, { answers: parsed.patch, paso: step }, now)) ?? current;
  if (step < PASO_CIERRE) return { ok: true, response: saved, next: step + 1 };
  const miss = missingRequired(saved.answers, cfg);
  if (miss !== null) return { ok: false, reason: "datos", step: miss, errors: [miss === 2 ? "mas_cantidad" : "nps"], response: saved };
  // corrida M: la atención se atribuye al vendedor dueño de la empresa al responder
  let atencionUserId: number | null = null;
  if (typeof saved.answers.atencion === "number" && saved.companyId !== null) atencionUserId = (await store.getCompany(saved.companyId))?.ownerUserId ?? null;
  const patch: ValueResponsePatch = atencionUserId !== null ? { completar: true, answers: { atencionUserId } } : { completar: true };
  const done = (await store.saveValueResponse(current.id, patch, now)) ?? saved;
  return { ok: true, response: done, next: "fin", completed: true };
}

// ── lo que muestra la página ──

/** Lectores de enlaces (vista previa de WhatsApp, correo, buscadores): no cuentan como apertura. */
export function isLinkPreviewAgent(userAgent: string | null | undefined): boolean {
  const ua = (userAgent ?? "").toLowerCase();
  if (!ua) return true;
  return /bot\b|bot\/|crawler|spider|preview|whatsapp|facebookexternalhit|slack|telegram|skype|discord|linkedin|outlook|microsoft office|safelinks|curl|wget|python|headless/.test(ua);
}

export type ValorView =
  | { status: "invalido" }
  | { status: "inicio"; ref: ValorLinkRef; razonSocial: string | null; prueba: PruebaMotivo | null }
  | { status: "paso"; ref: ValorLinkRef; step: number; response: ValueSurveyResponse; razonSocial: string | null; prueba: boolean }
  | { status: "fin"; ref: ValorLinkRef; response: ValueSurveyResponse; razonSocial: string | null; prueba: boolean };

export interface ViewOptions {
  ref: ValorLinkRef;
  cookieValue?: string | null;
  sessionCookie?: string | null;
  pruebaParam?: boolean;
  /** ?p= de la URL (null = entró por el enlace: cuenta como apertura). */
  requestedStep?: number | null;
  userAgent?: string | null;
  now?: Date;
  cfg?: ValorConfig;
}

/**
 * Qué pantalla mostrar. Entrar por el enlace personal (sin ?p=) cuenta una apertura real: no si es de prueba (sesión del
 * portal, ?prueba=1 o una respuesta de prueba) ni si lo pide un lector de enlaces. El enlace general nunca dice qué
 * empresa reconoció.
 */
export async function valueSurveyView(store: PortalStore, opts: ViewOptions): Promise<ValorView> {
  const cfg = opts.cfg ?? loadValorConfig();
  const now = opts.now ?? new Date();
  let link: ValueSurveyLink | null = null;
  let razonSocial: string | null = null;
  if (opts.ref.kind === "empresa") {
    const open = await openValueLink(store, opts.ref.token);
    if (open.status !== "ok") return { status: "invalido" };
    link = open.link;
    razonSocial = open.company?.razonSocial ?? null;
  }
  const response = await findRespondent(store, opts.ref, link, opts.cookieValue);
  const requested = opts.requestedStep ?? null;
  if (link && requested === null && !response?.esPrueba && !isLinkPreviewAgent(opts.userAgent)) {
    const motivo = await pruebaMotivo(store, { sessionCookie: opts.sessionCookie, pruebaParam: opts.pruebaParam, now });
    if (motivo === null) await store.markValueLinkOpened(link.id, now);
  }
  if (!response) {
    const prueba = await pruebaMotivo(store, { sessionCookie: opts.sessionCookie, pruebaParam: opts.pruebaParam, now });
    return { status: "inicio", ref: opts.ref, razonSocial, prueba };
  }
  if (response.estado === "completa") return { status: "fin", ref: opts.ref, response, razonSocial, prueba: response.esPrueba };
  return { status: "paso", ref: opts.ref, step: allowedStep(requested, response, cfg), response, razonSocial, prueba: response.esPrueba };
}
