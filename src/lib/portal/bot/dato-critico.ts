/**
 * Corrida T, sección 3: el dato crítico oído por voz (RUC, celular, correo, placa) se repite con *Correcto* / *Corregir*
 * antes de guardarlo. Corregir acepta escribir el dato entero o solo la parte equivocada (voice/datos.ts correctPart).
 * Nada crítico dictado se guarda sin esta confirmación.
 *
 *   await confirmDatos(ctx, [{ kind: "ruc", value: "20600000013" }], "nueva_empresa_ruc", { ...lo del flujo }, "Entendí el RUC");
 *   registerDatoApply("nueva_empresa_ruc", async (ctx, fields, payload) => { ...sigue el flujo con el dato confirmado });
 *
 * El paso (`dato_confirm`) se puede dejar en pausa como cualquier otro: al volver se repite la pregunta.
 */
import { isConfirmation, isRejection } from "../report/draft";
import { fold } from "../../tyre/brands";
import { correctPart, readCelular, readRuc, readSpokenEmail, rucNeighbors, rucReadingProblem, showDato, type DatoKind } from "../voice/datos";
import { matchSpokenName } from "../voice/fuzzy";
import type { Company, PortalStore } from "../store/types";
import { setNearMissFinder } from "./companies";
import { normalizePlate } from "../../quote/line-refs";
import { askAgain } from "./pause";
import { registerPausable, registerPendingHandler, replyButtons, type PortalContext } from "./registry";
import { transcribeVoice } from "./report";
import { clearPending, setPending, type PendingStep } from "./state";

export const DATO_STEP = "dato_confirm";

export interface DatoField {
  kind: DatoKind;
  value: string;
  /** Aviso que acompaña al dato ("el celular tiene 8 dígitos", "¿no será @zbuss.com.pe?"). */
  warn?: string | null;
}

export interface DatoStep extends PendingStep {
  kind: typeof DATO_STEP;
  fields: DatoField[];
  /** Quién sigue con los datos confirmados (registerDatoApply). */
  then: string;
  payload: Record<string, unknown>;
  /** Lo que encabeza la pregunta ("Contacto de *ZBUSS*: Juan Pérez"). */
  intro: string;
  /** Se pidió corregir: el texto siguiente es la corrección. */
  correcting?: boolean;
  /** Para la pausa: de qué es el dato ("alta de la empresa", "contacto de ZBUSS"). */
  label?: string;
}

export type DatoApply = (ctx: PortalContext, fields: DatoField[], payload: Record<string, unknown>) => Promise<void>;

const appliers = new Map<string, DatoApply>();

export function registerDatoApply(name: string, fn: DatoApply): void {
  appliers.set(name, fn);
}

export const DATO_BUTTONS = [
  { id: "correcto", title: "Correcto" },
  { id: "corregir", title: "Corregir" },
];

const NAME: Record<DatoKind, string> = { ruc: "RUC", celular: "Celular", correo: "Correo", placa: "Placa" };
const ICON: Record<DatoKind, string> = { ruc: "🧾", celular: "📞", correo: "✉️", placa: "🚗" };
export const DATO_CORRECT_PROMPT = "Escribe el dato bien, o solo la parte que está mal (p. ej. *termina en 013*, *@gmail.com* o *ABC*).";

/** La pregunta: lo que se entendió, dato por dato, y los avisos. */
export function datoQuestion(s: Pick<DatoStep, "fields" | "intro">): string {
  const lines = s.fields.map((f) => `${ICON[f.kind]} ${NAME[f.kind]}: *${showDato(f.kind, f.value)}*${f.warn ? `\n   ⚠️ ${f.warn}` : ""}`);
  const one = s.fields.length === 1;
  return `${s.intro ? `${s.intro}\n` : ""}${lines.join("\n")}\n\n¿${one ? "Está bien" : "Están bien"}? Si no, toca *Corregir*.`;
}

/** Repite el dato (o los datos) y espera *Correcto* / *Corregir*. */
export async function confirmDatos(ctx: PortalContext, fields: DatoField[], then: string, payload: Record<string, unknown>, intro: string, label?: string): Promise<void> {
  const step: Omit<DatoStep, "createdAt"> = { kind: DATO_STEP, fields, then, payload, intro, ...(label ? { label } : {}) };
  await setPending(ctx.store, ctx.from, step, ctx.now);
  const body = datoQuestion({ fields, intro });
  await replyButtons(ctx, body, DATO_BUTTONS, { fallback: `${body} Responde *correcto* o *corregir*.` });
}

/** Empresas del portal con un RUC a un dígito de `ruc` (uno cambiado, cruzado, de más o de menos): máx. 3. */
export async function nearCompaniesByRuc(store: PortalStore, ruc: string): Promise<Company[]> {
  const near = rucNeighbors(ruc).filter((r) => r !== ruc);
  if (!near.length) return [];
  const found = await store.getCompaniesByRucs(near).catch(() => [] as Company[]);
  const order = new Map(near.map((r, i) => [r, i]));
  return found.sort((a, b) => (order.get(a.ruc) ?? 0) - (order.get(b.ruc) ?? 0)).slice(0, 3);
}

/**
 * Corrida T: lo buscado no está tal cual. Un RUC (10 a 12 cifras) -> las empresas con un RUC a un dígito; un nombre
 * dictado (nota de voz) -> las empresas del vendedor que suenan parecido (fuzzy.ts). Vacío si nada se parece.
 */
async function nearMisses(ctx: PortalContext, q: string, voice: boolean): Promise<Company[]> {
  const flat = q.replace(/[\s.-]/g, "");
  if (/^\d{10,12}$/.test(flat)) return nearCompaniesByRuc(ctx.store, flat);
  if (!voice) return [];
  const own = (await ctx.store.searchCompanies({ ownerUserId: ctx.user.id, pageSize: 500 }).catch(() => null))?.rows ?? [];
  const m = matchSpokenName(q, own.map((c) => ({ id: c.id, name: c.razonSocial, c })));
  return m.kind === "none" ? [] : m.candidates.map((x) => x.c);
}

setNearMissFinder(nearMisses);

/** Avisos del dato ya corregido (lo que sigue mal se dice, pero no impide confirmarlo: un fijo no es celular). */
export function datoWarning(kind: DatoKind, value: string): string | null {
  if (kind === "ruc") return rucReadingProblem(readRuc(value));
  if (kind === "celular") return readCelular(value).problem;
  if (kind === "correo") return readSpokenEmail(value) ? null : "No tiene la forma de un correo.";
  return normalizePlate(value) ? null : "No tiene la forma de una placa (*ABC-123*).";
}

/** El campo que corrige el texto: el único, o el que encaja por su forma (arroba = correo; cifras = RUC o celular). */
function targetOf(fields: DatoField[], text: string): number {
  if (fields.length === 1) return 0;
  const t = fold(text);
  const byKind = (k: DatoKind) => fields.findIndex((f) => f.kind === k);
  if (/@|arroba|gmail|hotmail|\bcom\b|\bpe\b/.test(text.toLowerCase()) && byKind("correo") >= 0) return byKind("correo");
  if (/\bplaca\b/.test(t) && byKind("placa") >= 0) return byKind("placa");
  if (/\bruc\b/.test(t) && byKind("ruc") >= 0) return byKind("ruc");
  if (/\b(?:cel|celular|telefono|numero)\b/.test(t) && byKind("celular") >= 0) return byKind("celular");
  const digits = text.replace(/\D/g, "").length;
  if (digits >= 3) {
    const n = fields.findIndex((f) => f.kind === "celular" || f.kind === "ruc");
    if (n >= 0) return n;
  }
  return byKind("correo") >= 0 && /[a-z]/i.test(text) ? byKind("correo") : -1;
}

const CORRECT_WORD = /^(?:corregir|corrige|corrijo|quiero corregir|no esta bien|esta mal|no)$/;
const OK_WORD = /^(?:correcto|esta bien|todo bien|bien|exacto|asi es|si es|si correcto)$/;

registerPendingHandler(DATO_STEP, async (ctx, step, rawText) => {
  const s = step as DatoStep;
  let text = rawText.trim();
  const voice = ctx.msg.type === "audio" && !!ctx.msg.media;
  if (voice) {
    const t = await transcribeVoice(ctx, { id: ctx.msg.media!.id, mimeType: ctx.msg.media!.mimeType });
    if (t === null) return true;
    text = t.trim().replace(/[.!?¡¿]+/g, "");
  }
  if (!text) return false;
  const f = fold(text);
  if (OK_WORD.test(f) || (isConfirmation(text) && !s.correcting)) {
    await clearPending(ctx.store, ctx.from);
    const apply = appliers.get(s.then);
    if (!apply) {
      ctx.log(`portal: dato confirmado sin quien lo use (${s.then})`);
      await ctx.reply("Listo.");
      return true;
    }
    await apply(ctx, s.fields, s.payload);
    return true;
  }
  if (CORRECT_WORD.test(f) || isRejection(text)) {
    await setPending(ctx.store, ctx.from, { ...stripDate(s), correcting: true }, ctx.now);
    await ctx.reply(DATO_CORRECT_PROMPT);
    return true;
  }
  const i = targetOf(s.fields, text);
  // un mensaje largo que no es un dato es otra cosa: routePortal lo clasifica (y esto queda en pausa)
  if (i < 0 || (!s.correcting && text.split(/\s+/).length > 8)) return false;
  const field = s.fields[i];
  const fix = correctPart(field.kind, field.value, text.replace(/^(?:el\s+|la\s+)?(?:ruc|celular|cel|tel[eé]fono|correo|placa)\s*:?\s*(?:es\s+)?/i, ""));
  if (!fix.ok) {
    const why = fix.reason === "ambiguo" ? "Esa parte podría ir en varios lugares." : "No entendí la corrección.";
    await ctx.reply(`${why} Escribe el ${NAME[field.kind].toLowerCase()} completo, o *termina en …* / *empieza con …*.`);
    return true;
  }
  const fields = s.fields.map((x, k) => (k === i ? { kind: x.kind, value: fix.value, warn: datoWarning(x.kind, fix.value) } : x));
  await confirmDatos(ctx, fields, s.then, s.payload, s.intro, s.label);
  return true;
});

function stripDate(s: DatoStep): Omit<DatoStep, "createdAt"> {
  const { createdAt: _c, ...rest } = s;
  return rest;
}

registerPausable(DATO_STEP, {
  async describe(_ctx, step) {
    const s = step as DatoStep;
    const what = s.fields.map((f) => NAME[f.kind].toLowerCase()).join(" y ");
    return { companyId: typeof s.payload?.companyId === "number" ? s.payload.companyId : null, label: s.label ?? `confirmar ${what}`, missing: `falta confirmar ${what}` };
  },
  async resume(ctx, step, prefix) {
    const s = step as DatoStep;
    await askAgain(ctx, { ...step, correcting: false }, prefix, datoQuestion(s), DATO_BUTTONS);
  },
});
