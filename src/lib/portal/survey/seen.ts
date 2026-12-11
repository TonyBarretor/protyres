/**
 * Corrida M — respuestas de encuesta (de entrega y de valor) nuevas para cada usuario: el globo junto a "Encuestas" en el
 * menú, la tarjeta de la Agenda ("Prisma respondió la encuesta: recomendación 9, valora Rapidez de atención") y la línea
 * del resumen diario.
 *
 * Alcance: el vendedor, las empresas de las que es dueño; supervisor y administrador, todas (también las del enlace general
 * de la encuesta de valor sin empresa). Solo respuestas reales (nunca las de prueba), de los últimos `diasAviso` días.
 * Abrir la respuesta (la ficha de la empresa) la marca como vista para ese usuario (survey_seen).
 *
 * Anonimato: al vendedor nunca le llega la nota de la atención (atencion = null) y su "Atender hoy" solo sale por la
 * recomendación (detractor), no por la atención; supervisor y administrador ven ambas.
 */
import { canSeeAll } from "../auth/permissions";
import type { PortalStore, PortalUser, SurveySeenKind, SurveySeenRef } from "../store/types";
import { atencionBaja } from "./atencion";
import { loadEncuestasConfig } from "./encuestas-config";
import { valoraLabel } from "./questions";
import { npsGroup, type NpsGroup } from "./summary";
import { atributoLabel, loadValorConfig } from "./valor/config";

type ScopeUser = Pick<PortalUser, "id" | "rol" | "activo">;

export interface SurveyNoticeItem {
  kind: SurveySeenKind;
  responseId: number;
  companyId: number | null;
  empresa: string;
  at: Date;
  /** Recomendación 0–10 (null si no la respondió). */
  recomendacion: number | null;
  grupo: NpsGroup | null;
  /** Lo más valorado (etiquetas, en el orden elegido). */
  valora: string[];
  /** Atención del asesor 1–5: null para el vendedor (anonimato) o si no la respondió. */
  atencion: number | null;
  /** Detractor (0–6), o atención 1–2 (esto último solo para supervisor y administrador). */
  atenderHoy: boolean;
  motivo: string | null;
}

export interface UnseenSurveyResponses {
  count: number;
  /** Más reciente primero. */
  items: SurveyNoticeItem[];
}

/** Puede ver avisos de encuestas: vendedor, supervisor y administrador activos. */
export function canSeeSurveyNotices(user: ScopeUser | null | undefined): boolean {
  return !!user && user.activo && (user.rol === "vendedor" || user.rol === "supervisor" || user.rol === "admin");
}

function attend(recomendacion: number | null, atencion: number | null): { atenderHoy: boolean; motivo: string | null } {
  if (recomendacion !== null && npsGroup(recomendacion) === "detractor") return { atenderHoy: true, motivo: `recomendación ${recomendacion}/10` };
  if (atencionBaja(atencion)) return { atenderHoy: true, motivo: `atención del asesor ${atencion}/5` };
  return { atenderHoy: false, motivo: null };
}

/** Respuestas reales del alcance del usuario desde `since` (más reciente primero), con la empresa. 3 consultas en paralelo + 1. */
export async function surveyNoticeItems(store: PortalStore, user: ScopeUser, since: Date): Promise<SurveyNoticeItem[]> {
  if (!canSeeSurveyNotices(user)) return [];
  const all = canSeeAll(user);
  const owner = all ? undefined : user.id;
  const [entrega, valor] = await Promise.all([
    store.listSurveyResponses({ ownerUserId: owner, since }),
    store.listValueResponses({ ownerUserId: owner, estado: "completa" }),
  ]);
  const vcfg = loadValorConfig();
  const items: SurveyNoticeItem[] = [];
  for (const r of entrega) {
    const atencion = all ? (r.atencion ?? null) : null;
    items.push({ kind: "entrega", responseId: r.id, companyId: r.companyId, empresa: "", at: r.createdAt, recomendacion: r.nps, grupo: npsGroup(r.nps), valora: r.valora.map(valoraLabel), atencion, ...attend(r.nps, atencion) });
  }
  for (const r of valor) {
    const at = r.completedAt ?? r.updatedAt;
    if (at.getTime() < since.getTime() || (r.companyId === null && !all)) continue;
    const nps = typeof r.answers.nps === "number" ? r.answers.nps : null;
    const atencion = all && typeof r.answers.atencion === "number" ? r.answers.atencion : null;
    items.push({
      kind: "valor",
      responseId: r.id,
      companyId: r.companyId,
      empresa: r.companyId === null ? (r.empresaTexto?.trim() || "Sin empresa") : "",
      at,
      recomendacion: nps,
      grupo: nps === null ? null : npsGroup(nps),
      valora: (r.answers.mas ?? []).map((id) => atributoLabel(id, vcfg)),
      atencion,
      ...attend(nps, atencion),
    });
  }
  const ids = [...new Set(items.map((i) => i.companyId).filter((id): id is number => id !== null))];
  const names = new Map((ids.length ? await store.getCompaniesByIds(ids) : []).map((c) => [c.id, c.razonSocial]));
  for (const i of items) if (i.companyId !== null) i.empresa = names.get(i.companyId) ?? `empresa ${i.companyId}`;
  return items.sort((a, b) => b.at.getTime() - a.at.getTime() || b.responseId - a.responseId);
}

export function noticeSince(now: Date, dias: number): Date {
  return new Date(now.getTime() - dias * 86_400_000);
}

/**
 * Para la Agenda y el globo del menú: cuántas respuestas nuevas (sin ver) tiene el usuario y cuáles, con lo necesario para
 * la tarjeta (empresa, recomendación, lo más valorado y si hay que atenderla hoy). Si la base falla, 0 (no rompe la página).
 */
export async function unseenSurveyResponses(store: PortalStore, user: ScopeUser, opts: { now?: Date; dias?: number } = {}): Promise<UnseenSurveyResponses> {
  try {
    const now = opts.now ?? new Date();
    const items = await surveyNoticeItems(store, user, noticeSince(now, opts.dias ?? loadEncuestasConfig().diasAviso));
    if (!items.length) return { count: 0, items: [] };
    const seen = await store.listSurveySeen(user.id, items.map(refOf));
    const key = (r: SurveySeenRef) => `${r.kind}:${r.responseId}`;
    const seenKeys = new Set(seen.map(key));
    const unseen = items.filter((i) => !seenKeys.has(key(i)));
    return { count: unseen.length, items: unseen };
  } catch {
    return { count: 0, items: [] };
  }
}

export const refOf = (i: Pick<SurveyNoticeItem, "kind" | "responseId">): SurveySeenRef => ({ kind: i.kind, responseId: i.responseId });

/** Marca vistas (abrir la respuesta). Nunca lanza: si la base falla, el globo sigue hasta la próxima vez. */
export async function markSurveyResponsesSeen(store: PortalStore, user: ScopeUser, refs: SurveySeenRef[], at: Date = new Date()): Promise<void> {
  if (!refs.length) return;
  await store.markSurveySeen(user.id, refs, at).catch(() => undefined);
}

/** Texto de la tarjeta: "Prisma respondió la encuesta: recomendación 9, valora Rapidez de atención". */
export function surveyNoticeText(i: SurveyNoticeItem): string {
  const parts: string[] = [];
  if (i.recomendacion !== null) parts.push(`recomendación ${i.recomendacion}`);
  if (i.valora.length) parts.push(`valora ${i.valora[0]}`);
  if (i.atencion !== null) parts.push(`atención del asesor ${i.atencion}/5`);
  const tipo = i.kind === "valor" ? "la encuesta de valor" : "la encuesta";
  return `${i.empresa} respondió ${tipo}${parts.length ? `: ${parts.join(", ")}` : ""}`;
}
