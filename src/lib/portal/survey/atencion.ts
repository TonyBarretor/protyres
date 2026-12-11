/**
 * Corrida M — pregunta sobre la atención del asesor comercial (encuesta de entrega, después de la satisfacción con la
 * entrega; y opcional al final de la encuesta de valor). Pura.
 *
 *   "¿Cómo califica la atención de su asesor comercial?" 1 a 5 (1 Muy mala · 5 Excelente), opcional.
 *   4 o 5 -> "¿Qué destaca?" (hasta 2, opcional).  1 a 3 -> "¿Qué debería mejorar?" (hasta 2, opcional) y una línea libre.
 *
 * El nombre del asesor no aparece en la pregunta ni en la página (la encuesta la firma Postventa). La respuesta se atribuye
 * internamente al vendedor dueño de la empresa al crear la encuesta (o al responder, en la de valor).
 *
 * Anonimato: el supervisor y el administrador ven la calificación por vendedor y por cliente, y los comentarios libres;
 * el vendedor ve su propio promedio y los temas agregados, nunca qué cliente puso cada nota ni los comentarios. Para eso
 * los datos que llegan a sus pantallas y exportaciones pasan por `stripAtencion*` (sin los campos de la atención).
 */
import { canSeeAll } from "../auth/permissions";
import type { PortalStore, PortalUser, SurveyResponse, ValueSurveyAnswers } from "../store/types";

export const ATENCION_PREGUNTA = "¿Cómo califica la atención de su asesor comercial?";
export const ATENCION_DESTACA_PREGUNTA = "¿Qué destaca? (hasta 2, opcional)";
export const ATENCION_MEJORAR_PREGUNTA = "¿Qué debería mejorar? (hasta 2, opcional)";
export const ATENCION_COMENTARIO_PREGUNTA = "¿Algo más que debamos saber? (opcional)";

export const ATENCION_LABELS: Record<number, string> = { 1: "Muy mala", 2: "Mala", 3: "Regular", 4: "Buena", 5: "Excelente" };

export const ATENCION_DESTACA = [
  { id: "rapido", label: "Responde rápido" },
  { id: "producto", label: "Conoce el producto" },
  { id: "seguimiento", label: "Hace seguimiento" },
  { id: "cumple", label: "Cumple lo que promete" },
  { id: "asesora", label: "Me asesora, no solo vende" },
] as const;

export const ATENCION_MEJORAR = [
  { id: "tarda", label: "Tarda en responder" },
  { id: "producto", label: "No conoce bien el producto" },
  { id: "seguimiento", label: "No hace seguimiento" },
  { id: "cumplio", label: "No cumplió lo ofrecido" },
  { id: "disponibilidad", label: "Poca disponibilidad" },
] as const;

export const MAX_ATENCION_TEMAS = 2;
export const MAX_ATENCION_COMENTARIO = 300;
/** Con menos respuestas, el promedio va con la nota "muestra pequeña (n)". */
export const MUESTRA_MINIMA = 5;

export const destacaLabel = (id: string) => ATENCION_DESTACA.find((o) => o.id === id)?.label ?? id;
export const mejorarLabel = (id: string) => ATENCION_MEJORAR.find((o) => o.id === id)?.label ?? id;

export interface AtencionAnswer {
  atencion: number | null;
  destaca: string[];
  mejorar: string[];
  comentario: string | null;
}

export type AtencionError = "atencion" | "atencion_max";

export const ATENCION_ERROR_TEXT: Record<AtencionError, string> = {
  atencion: "Elija un valor de 1 a 5 en la atención de su asesor (o déjela en blanco).",
  atencion_max: "Elija como máximo 2 opciones sobre la atención de su asesor.",
};

interface FormLike {
  get(name: string): FormDataEntryValue | null;
  getAll(name: string): FormDataEntryValue[];
}

function pick(f: FormLike, name: string, ids: readonly { id: string }[]): { list: string[]; bad: boolean } {
  const all = f.getAll(name);
  const known = new Set(ids.map((o) => o.id));
  const list = [...new Set(all.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter(Boolean))];
  if (all.length > 10 || list.some((v) => !known.has(v))) return { list: [], bad: true };
  return { list, bad: list.length > MAX_ATENCION_TEMAS };
}

/**
 * Lee la pregunta (campos atencion, atencionDestaca, atencionMejorar, atencionComentario). Sin respuesta = todo vacío
 * (es opcional). Solo se guarda la rama que corresponde a la nota (4–5: destaca; 1–3: mejorar y comentario).
 */
export function parseAtencion(f: FormLike): { ok: true; value: AtencionAnswer } | { ok: false; errors: AtencionError[] } {
  const raw = f.get("atencion");
  const empty: AtencionAnswer = { atencion: null, destaca: [], mejorar: [], comentario: null };
  if (raw === null || raw === "") return { ok: true, value: empty };
  if (typeof raw !== "string" || !/^[1-5]$/.test(raw.trim())) return { ok: false, errors: ["atencion"] };
  const n = Number(raw.trim());
  if (n >= 4) {
    const d = pick(f, "atencionDestaca", ATENCION_DESTACA);
    if (d.bad) return { ok: false, errors: ["atencion_max"] };
    return { ok: true, value: { ...empty, atencion: n, destaca: d.list } };
  }
  const m = pick(f, "atencionMejorar", ATENCION_MEJORAR);
  if (m.bad) return { ok: false, errors: ["atencion_max"] };
  const c = f.get("atencionComentario");
  const comentario = typeof c === "string" ? c.replace(/\s+/g, " ").trim().slice(0, MAX_ATENCION_COMENTARIO) : "";
  return { ok: true, value: { ...empty, atencion: n, mejorar: m.list, comentario: comentario || null } };
}

/** Nota baja de la atención (1–2): el aviso lleva "Atender hoy". */
export const atencionBaja = (n: number | null | undefined) => typeof n === "number" && n >= 1 && n <= 2;

// ── anonimato ──

/** ¿Ve la atención de cada cliente (y los comentarios)? Solo supervisor y administrador. */
export const canSeeAtencionDetail = (user: Pick<PortalUser, "id" | "rol" | "activo">) => canSeeAll(user);

/** La respuesta de entrega sin los campos de la atención (lo que ve el vendedor). */
export function stripAtencion<T extends Pick<SurveyResponse, "atencion" | "atencionDestaca" | "atencionMejorar" | "atencionComentario">>(r: T): T {
  return { ...r, atencion: null, atencionDestaca: [], atencionMejorar: [], atencionComentario: null };
}

/** Las respuestas de valor sin la atención (lo que ve el vendedor). */
export function stripValorAtencion(a: ValueSurveyAnswers): ValueSurveyAnswers {
  const { atencion: _a, atencionDestaca: _d, atencionMejorar: _m, atencionComentario: _c, atencionUserId: _u, ...rest } = a;
  return rest;
}

// ── resumen por vendedor ──

export interface AtencionRow {
  userId: number | null;
  atencion: number;
  destaca: string[];
  mejorar: string[];
  comentario: string | null;
  companyId: number | null;
  at: Date;
}

export interface AtencionSeller {
  userId: number | null;
  n: number;
  promedio: number;
  /** n < MUESTRA_MINIMA */
  muestraPequena: boolean;
  destaca: { id: string; label: string; veces: number }[];
  mejorar: { id: string; label: string; veces: number }[];
  /** Solo para supervisor y administrador (vacío para el vendedor). */
  comentarios: { texto: string; companyId: number | null; at: Date }[];
}

function temas(rows: AtencionRow[], key: "destaca" | "mejorar", label: (id: string) => string) {
  const m = new Map<string, number>();
  for (const r of rows) for (const id of new Set(r[key])) m.set(id, (m.get(id) ?? 0) + 1);
  return [...m.entries()].map(([id, veces]) => ({ id, label: label(id), veces })).sort((a, b) => b.veces - a.veces || a.label.localeCompare(b.label, "es"));
}

/** Por vendedor. `detalle` false (vendedor): sin comentarios. */
export function summarizeAtencion(rows: AtencionRow[], opts: { detalle: boolean }): AtencionSeller[] {
  const by = new Map<number | null, AtencionRow[]>();
  for (const r of rows) {
    const list = by.get(r.userId);
    if (list) list.push(r);
    else by.set(r.userId, [r]);
  }
  return [...by.entries()]
    .map(([userId, list]) => ({
      userId,
      n: list.length,
      promedio: Math.round((list.reduce((s, r) => s + r.atencion, 0) / list.length) * 10) / 10,
      muestraPequena: list.length < MUESTRA_MINIMA,
      destaca: temas(list, "destaca", destacaLabel),
      mejorar: temas(list, "mejorar", mejorarLabel),
      comentarios: opts.detalle
        ? list
            .filter((r) => r.comentario)
            .sort((a, b) => b.at.getTime() - a.at.getTime())
            .map((r) => ({ texto: r.comentario!, companyId: r.companyId, at: r.at }))
        : [],
    }))
    .sort((a, b) => b.n - a.n || (a.userId ?? 0) - (b.userId ?? 0));
}

/** Filas de la atención de las respuestas de entrega (las que la respondieron). */
export function atencionRowsFromEntrega(responses: SurveyResponse[]): AtencionRow[] {
  return responses
    .filter((r) => typeof r.atencion === "number")
    .map((r) => ({ userId: r.vendedorId ?? null, atencion: r.atencion!, destaca: r.atencionDestaca ?? [], mejorar: r.atencionMejorar ?? [], comentario: r.atencionComentario ?? null, companyId: r.companyId, at: r.createdAt }));
}

/** Filas de la atención de las respuestas de valor completas. */
export function atencionRowsFromValor(responses: { companyId: number | null; answers: ValueSurveyAnswers; completedAt: Date | null; updatedAt: Date }[]): AtencionRow[] {
  return responses
    .filter((r) => typeof r.answers.atencion === "number")
    .map((r) => ({
      userId: r.answers.atencionUserId ?? null,
      atencion: r.answers.atencion!,
      destaca: r.answers.atencionDestaca ?? [],
      mejorar: r.answers.atencionMejorar ?? [],
      comentario: r.answers.atencionComentario ?? null,
      companyId: r.companyId,
      at: r.completedAt ?? r.updatedAt,
    }));
}

/**
 * Lo que puede ver `user`: supervisor/administrador, todos los vendedores con comentarios; vendedor, solo su fila, sin
 * comentarios (las filas ya vienen sin la empresa de cada nota a la vista).
 */
export function atencionFor(user: Pick<PortalUser, "id" | "rol" | "activo">, rows: AtencionRow[]): AtencionSeller[] {
  if (canSeeAtencionDetail(user)) return summarizeAtencion(rows, { detalle: true });
  return summarizeAtencion(
    rows.filter((r) => r.userId === user.id),
    { detalle: false },
  );
}

/** Trimestre "2026-T4" de una fecha (hora de Lima). */
export function quarterKey(d: Date): string {
  const lima = new Date(d.getTime() - 5 * 3600_000);
  return `${lima.getUTCFullYear()}-T${Math.floor(lima.getUTCMonth() / 3) + 1}`;
}

export interface AtencionQuarter {
  /** "2026-T4" */
  trimestre: string;
  sellers: AtencionSeller[];
}

/**
 * Tablero del supervisor: "Atención del vendedor" por trimestre (los últimos `quarters`, el más reciente primero), con
 * las dos encuestas. Solo para supervisor y administrador (con detalle). 2 consultas en paralelo.
 */
export async function loadAtencionByQuarter(store: Pick<PortalStore, "listSurveyResponses" | "listValueResponses">, now: Date = new Date(), quarters = 4): Promise<AtencionQuarter[]> {
  const since = new Date(now.getTime() - quarters * 92 * 86_400_000);
  const [entrega, valor] = await Promise.all([store.listSurveyResponses({ since }), store.listValueResponses({ estado: "completa" })]);
  const rows = [...atencionRowsFromEntrega(entrega), ...atencionRowsFromValor(valor)].filter((r) => r.at.getTime() >= since.getTime());
  const by = new Map<string, AtencionRow[]>();
  for (const r of rows) {
    const k = quarterKey(r.at);
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  return [...by.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, quarters)
    .map(([trimestre, list]) => ({ trimestre, sellers: summarizeAtencion(list, { detalle: true }) }));
}
