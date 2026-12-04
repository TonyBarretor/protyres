/**
 * Corrida N — enlaces de la encuesta de valor.
 *
 *   personal (/encuesta/v/<token>): uno por empresa, para varias personas, no vence, se revoca. token =
 *     HMAC-SHA256(SURVEY_LINK_SECRET o PORTAL_SESSION_SECRET, "encuesta-valor:<empresa>:<versión>") en base64url (43
 *     caracteres, misma forma que el de la encuesta de entrega). En la base solo van su sha256 y la versión: el portal
 *     puede volver a armar el enlace cuando haga falta (Excel de combinación, WhatsApp, bot) y la base sola no lo da.
 *     Revocar = marcar revocado; el enlace nuevo lleva la versión siguiente. Si el secreto cambia, el enlace guardado ya no
 *     coincide y se crea uno nuevo (los enviados antes dejan de servir).
 *   general (/encuesta/valor): uno solo, para envíos masivos; pide RUC o razón social.
 */
import { createHmac } from "node:crypto";
import { portalBaseUrl, sessionSecret } from "../../auth/tokens";
import type { PortalStore, ValueSurveyLink } from "../../store/types";
import { hashSurveyToken } from "../tokens";

type Env = Record<string, string | undefined>;

export const VALUE_SURVEY_PATH = "/encuesta/v";
export const GENERAL_SURVEY_PATH = "/encuesta/valor";

function linkSecret(env: Env): string {
  const own = (env.SURVEY_LINK_SECRET ?? "").trim();
  return own.length >= 16 ? own : sessionSecret(env);
}

export function valueLinkToken(companyId: number, version: number, env: Env = process.env): string {
  return createHmac("sha256", linkSecret(env)).update(`encuesta-valor:${companyId}:${version}`).digest("base64url");
}

export function valueLinkUrl(token: string, env: Env = process.env): string {
  return `${portalBaseUrl(env)}${VALUE_SURVEY_PATH}/${token}`;
}

export function generalSurveyUrl(env: Env = process.env): string {
  return `${portalBaseUrl(env)}${GENERAL_SURVEY_PATH}`;
}

export interface CompanyValueLink {
  link: ValueSurveyLink;
  token: string;
  url: string;
}

/**
 * Enlace personal vigente de la empresa (lo crea si no hay, o si el secreto cambió y el guardado ya no coincide).
 * Lanza PortalAuthConfigError sin secreto.
 */
export async function ensureValueLink(store: PortalStore, companyId: number, opts: { userId?: number | null; now?: Date; env?: Env } = {}): Promise<CompanyValueLink> {
  const env = opts.env ?? process.env;
  const active = await store.getActiveValueLink(companyId);
  if (active) {
    const token = valueLinkToken(companyId, active.version, env);
    if (hashSurveyToken(token) === active.tokenHash) return { link: active, token, url: valueLinkUrl(token, env) };
  }
  return createNextValueLink(store, companyId, opts);
}

/** Revoca el enlace vigente (si hay) y crea el de la versión siguiente. */
export async function renewValueLink(store: PortalStore, companyId: number, opts: { userId?: number | null; now?: Date; env?: Env } = {}): Promise<CompanyValueLink> {
  const now = opts.now ?? new Date();
  const active = await store.getActiveValueLink(companyId);
  if (active) await store.revokeValueLink(active.id, now);
  return createNextValueLink(store, companyId, { ...opts, now });
}

async function createNextValueLink(store: PortalStore, companyId: number, opts: { userId?: number | null; now?: Date; env?: Env }): Promise<CompanyValueLink> {
  const env = opts.env ?? process.env;
  const all = await store.listValueLinks({ companyIds: [companyId] });
  const version = all.reduce((m, l) => Math.max(m, l.version), 0) + 1;
  const token = valueLinkToken(companyId, version, env);
  const tokenHash = hashSurveyToken(token);
  try {
    const link = await store.createValueLink({ companyId, tokenHash, version, createdBy: opts.userId ?? null, at: opts.now });
    return { link, token, url: valueLinkUrl(token, env) };
  } catch (err) {
    // otro pedido creó la misma versión a la vez (token_hash único): se usa esa
    const same = await store.getValueLinkByTokenHash(tokenHash);
    if (same && !same.revokedAt) return { link: same, token, url: valueLinkUrl(token, env) };
    throw err;
  }
}

/** Enlaces personales de varias empresas (para el Excel de combinación y la lista de invitaciones). */
export async function ensureValueLinks(store: PortalStore, companyIds: number[], opts: { userId?: number | null; now?: Date; env?: Env } = {}): Promise<Map<number, CompanyValueLink>> {
  const out = new Map<number, CompanyValueLink>();
  for (const id of companyIds) out.set(id, await ensureValueLink(store, id, opts));
  return out;
}
