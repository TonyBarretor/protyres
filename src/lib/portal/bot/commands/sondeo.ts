/**
 * Corrida P — paso 2 (sondeo) por el bot:
 *  - `sondeo ZBUSS`: el indicador ("Sondeo 6 de 11 · faltan 2 clave"), lo respondido y lo que falta, con el botón
 *    *Responder lo que falta*; luego **falta** (o el botón) pregunta lo pendiente una por una: sí/no y opciones con
 *    botones o lista, texto libre para el resto (*saltar*, *listo* para terminar). Cada respuesta se guarda al darla.
 *  - `sondeo de ZBUSS: usan 12R22.5 marca Aeolus, compran unas cuarenta al mes…` (escrito o dictado): el extractor
 *    (report/sondeo-extract.ts: modelo con sus topes, o reglas) reparte cada dato en su pregunta del juego de la empresa;
 *    se muestra lo entendido, lo que no encajó (queda como nota) y lo que falta, con *Sí, guardar* / *Corregir*. Una
 *    corrección ("no, son cincuenta al mes") reemplaza solo esa respuesta antes de guardar.
 *  - Al guardar medidas o volumen (cambioMatch) se recalcula Match Venta con la foto del stock (como `cliente final`).
 * Permisos: los de sondeo/service.ts (empresa de otro vendedor: ni se muestra ni se responde).
 */
import { canEditCentro } from "../../centro/permisos";
import { recalcMatchTrasSondeo } from "../../match/recalc";
import { isConfirmation, isRejection } from "../../report/draft";
import { extractSondeo, mezclarPropuestas, propuestasLines, sondeoText, type PreguntaRef, type SondeoPropuesta } from "../../report/sondeo-extract";
import { valorTexto } from "../../sondeo/estado";
import { cargarSondeo, guardarRespuestas } from "../../sondeo/service";
import { validarValor } from "../../sondeo/valor";
import type { Company, SondeoJuego, SondeoPregunta, SondeoValor } from "../../store/types";
import { canonicalMedida } from "../../sales/history";
import { resolveCompany, shortName } from "../companies";
import { configuredLlm, transcribeVoice } from "../report";
import { registerCompanyAction, registerPausable, registerPendingHandler, registerPortalCommand, replyButtons, replyList, type PortalContext } from "../registry";
import { textSignals } from "../router";
import { clearPending, setPending, type PendingStep } from "../state";
import { companyAndData } from "./centro";

export const NO_VER_SONDEO = "Esa empresa es de otro vendedor: no puedo mostrarte su sondeo.";
export const SONDEO_CONFIRM_BUTTONS = [
  { id: "sí", title: "Sí, guardar" },
  { id: "corregir", title: "Corregir" },
];
export const FALTA_BUTTON = [{ id: "falta", title: "Completar sondeo" }];
const CORRECT_WORD = /^(?:corregir|corrige|corrijo|quiero corregir)[.!]*$/i;
const FALTA_RE = /^(?:falta|faltan|lo\s+que\s+falta|que\s+falta|responder(?:\s+lo\s+que\s+falta)?|completar|completarlo)[.!?]*$/i;
const SKIP_RE = /^(?:saltar|salta|siguiente|paso|no\s+s[eé]|no\s+sabe|no\s+saben|ni\s+idea|omitir|despu[eé]s)[.!]*$/i;
const STOP_RE = /^(?:listo|terminar|termina|parar|para|basta|fin|ya|ya\s+est[aá]|hasta\s+aqu[ií])[.!]*$/i;

const voz = (ctx: PortalContext) => ctx.msg.type === "audio";

/** Texto de la respuesta (nota de voz transcrita, con los números dictados en cifras). null = ya se respondió el error. */
async function heard(ctx: PortalContext, text: string): Promise<string | null> {
  if (voz(ctx) && ctx.msg.media) {
    const t = await transcribeVoice(ctx, { id: ctx.msg.media.id, mimeType: ctx.msg.media.mimeType });
    return t === null ? null : sondeoText(t);
  }
  return text.trim();
}

const refOf = (p: SondeoPregunta): PreguntaRef => ({ id: p.id, clave: p.clave, texto: p.texto, tipo: p.tipo, opciones: p.opciones, unidad: p.unidad, detalle: p.detalle });

// ── estado ──

async function showSondeo(ctx: PortalContext, company: Company): Promise<void> {
  const v = await cargarSondeo(ctx.store, ctx.user, company.id);
  if (!v) {
    await ctx.reply(NO_VER_SONDEO);
    return;
  }
  const name = shortName(company.razonSocial);
  const e = v.estado;
  const lines = [`📋 *Sondeo de ${name}* — ${e.indicador}${v.juego === "revendedor" ? " _(revendedor)_" : ""}`];
  const hechas = e.items.filter((i) => i.respuesta);
  if (hechas.length) {
    lines.push("");
    for (const i of hechas) lines.push(`• ${i.pregunta.texto}: ${valorTexto(i.respuesta!.valor, i.pregunta)}`);
  }
  if (e.faltan.length) {
    lines.push("", "*Falta:*");
    for (const p of e.faltan) lines.push(`• ${p.texto}${p.esClave ? " _(clave)_" : ""}`);
  }
  const editable = canEditCentro(ctx.user, company);
  if (!e.faltan.length || !editable) {
    await clearPending(ctx.store, ctx.from);
    await ctx.reply(lines.join("\n"));
    return;
  }
  lines.push("", `Toca *Completar sondeo* (o escribe *falta*) para ir una por una, o dímelo todo junto: _sondeo ${name.toLowerCase()}: usan 12R22.5, compran 40 al mes…_`);
  const step: Omit<SondeoMenuStep, "createdAt"> = { kind: "sondeo_menu", companyId: company.id };
  await setPending(ctx.store, ctx.from, step, ctx.now);
  const body = lines.join("\n");
  await replyButtons(ctx, body, FALTA_BUTTON, { fallback: body });
}

interface SondeoMenuStep extends PendingStep {
  kind: "sondeo_menu";
  companyId: number;
}

registerPendingHandler("sondeo_menu", async (ctx, step, raw) => {
  const s = step as SondeoMenuStep;
  const text = await heard(ctx, raw);
  if (text === null) return true;
  if (!FALTA_RE.test(text)) return false;
  const company = await ctx.store.getCompany(s.companyId);
  if (!company) return false;
  await startFalta(ctx, company);
  return true;
});

// ── "falta": una por una ──

type FaltaData = {
  kind: "sondeo_falta";
  companyId: number;
  juego: SondeoJuego;
  /** Preguntas que quedan (la primera es la que se está preguntando). */
  cola: number[];
  /** Respuesta sí/no guardada a la espera de su detalle ("¿con quién?"). */
  parcial?: SondeoValor | null;
  guardadas: number;
  /**
   * Router (regla 9): "12R22.5 x 20" o "40 llantas al mes" son la respuesta, no un pedido. captureText con la pregunta de
   * medidas (salvo "cotiza…"); keepText con las demás (una medida suelta todavía pregunta si es una cotización).
   */
  captureText?: boolean;
  keepText?: boolean;
};
type FaltaStep = FaltaData & PendingStep;

async function startFalta(ctx: PortalContext, company: Company): Promise<void> {
  const v = await cargarSondeo(ctx.store, ctx.user, company.id);
  if (!v) {
    await ctx.reply(NO_VER_SONDEO);
    return;
  }
  if (!canEditCentro(ctx.user, company)) {
    await ctx.reply("Esa empresa es de otro vendedor: no puedes responder su sondeo.");
    return;
  }
  if (!v.estado.faltan.length) {
    await clearPending(ctx.store, ctx.from);
    await ctx.reply(`✔ El sondeo de *${shortName(company.razonSocial)}* está completo.`);
    return;
  }
  await askFalta(ctx, { kind: "sondeo_falta", companyId: company.id, juego: v.juego, cola: v.estado.faltan.map((p) => p.id), parcial: null, guardadas: 0 });
}

const SI_NO = [
  { id: "sí", title: "Sí" },
  { id: "no", title: "No" },
  { id: "saltar", title: "Saltar" },
];

async function askFalta(ctx: PortalContext, s: FaltaData, prefix = ""): Promise<void> {
  const p = await ctx.store.getSondeoPregunta(s.cola[0]);
  if (!p) return finishFalta(ctx, { ...s, cola: s.cola.slice(1) }, prefix);
  await setPending(ctx.store, ctx.from, { ...s, captureText: p.tipo === "medida" && !s.parcial, keepText: true }, ctx.now);
  const head = prefix ? `${prefix}\n` : "";
  const n = `(${s.cola.length === 1 ? "última" : `quedan ${s.cola.length}`})`;
  if (s.parcial) {
    await ctx.reply(`${head}${p.detalle ?? "¿Algún detalle?"} _(o *saltar*)_`);
    return;
  }
  const q = `${head}*${p.texto}*${p.esClave ? " _(clave)_" : ""} ${n}${p.ayuda ? `\n_${p.ayuda}_` : ""}`;
  if (p.tipo === "si_no") return replyButtons(ctx, q, SI_NO, { fallback: `${q}\nResponde *sí*, *no* o *saltar*.` });
  if (p.tipo === "opcion" && p.opciones.length <= 2) return replyButtons(ctx, q, [...p.opciones.map((o) => ({ id: o, title: o })), { id: "saltar", title: "Saltar" }], { fallback: `${q}\nResponde ${p.opciones.map((o) => `*${o}*`).join(" o ")}, o *saltar*.` });
  if ((p.tipo === "opcion" || p.tipo === "opciones") && p.opciones.length <= 9) {
    const extra = p.tipo === "opciones" ? "\n_Puedes escribir varias separadas por coma._" : "";
    const body = `${q}${extra}\n${p.opciones.map((o, i) => `*${i + 1}.* ${o}`).join("\n")}`;
    return replyList(ctx, body, "Elegir", [...p.opciones.map((o) => ({ id: o, title: o.slice(0, 24) })), { id: "saltar", title: "Saltar" }], { fallback: `${body}\nResponde con el número o la opción, o *saltar*.` });
  }
  const ejemplo = p.tipo === "numero" ? " (un número; di si es al mes o al año)" : p.tipo === "medida" ? " (p. ej. *12R22.5, 295/80R22.5*; con unidades si las sabes: *295/80R22.5 x 20*)" : p.tipo === "marca" ? " (separadas por coma)" : "";
  await ctx.reply(`${q}${ejemplo}\n_*saltar* para pasar, *listo* para terminar._`);
}

async function finishFalta(ctx: PortalContext, s: FaltaData, prefix = ""): Promise<void> {
  if (s.cola.length) return askFalta(ctx, s, prefix);
  await clearPending(ctx.store, ctx.from);
  const v = await cargarSondeo(ctx.store, ctx.user, s.companyId);
  const head = prefix ? `${prefix}\n` : "";
  await ctx.reply(`${head}✔ Listo${s.guardadas ? ` (${s.guardadas} ${s.guardadas === 1 ? "respuesta guardada" : "respuestas guardadas"})` : ""}. ${v ? v.estado.indicador : ""}`.trim());
}

/** "295/80R22.5 x 20, 12R22.5" -> medidas con unidades. */
function medidasDe(text: string): { medida: string; unidades: number | null }[] {
  const out: { medida: string; unidades: number | null }[] = [];
  for (const part of text.split(/\s*(?:,|;|\s+y\s+)\s*/)) {
    const m = /(\d{3}\/\d{2}\s?R\s?\d{2}(?:[.,]5)?|\d{1,2}(?:[.,]\d{1,2})?\s?R\s?\d{2}(?:[.,]5)?|\d{4}\s?R\s?\d{2})/i.exec(part);
    if (!m) continue;
    const medida = canonicalMedida(m[1].replace(/\s+/g, "").replace(",", ".")) ?? m[1];
    const rest = part.replace(m[0], " ");
    const u = /(?:x\s*|\b)(\d{1,4})\s*(?:unid\w*|und|llantas|buses|camiones)?\b/i.exec(rest);
    out.push({ medida, unidades: u ? Number(u[1]) : null });
  }
  return out;
}

/** La respuesta escrita/dicha como valor de la pregunta (null: no se entiende como respuesta). */
export function parseRespuesta(p: Pick<SondeoPregunta, "tipo" | "opciones">, text: string): SondeoValor | null {
  const t = text.trim();
  const f = t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
  switch (p.tipo) {
    case "si_no": {
      if (/^(?:s[ií]|si+|claro|correcto|afirmativo|s[ií],)/i.test(t) || isConfirmation(t)) return { tipo: "si_no", si: true, detalle: t.replace(/^(?:s[ií]|claro|correcto)[\s,.:;-]*/i, "").trim() || null };
      if (/^no\b/i.test(f)) return { tipo: "si_no", si: false, detalle: t.replace(/^no[\s,.:;-]*/i, "").trim() || null };
      return null;
    }
    case "opcion": {
      const n = /^(\d{1,2})\.?$/.exec(t);
      const o = n ? p.opciones[Number(n[1]) - 1] : p.opciones.find((x) => x.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase() === f) ?? p.opciones.find((x) => f.includes(x.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/^a\s+/, "").slice(0, 6)));
      return o ? { tipo: "opcion", opcion: o } : null;
    }
    case "opciones": {
      const picks = t.split(/\s*(?:,|;|\s+y\s+|\s+e\s+)\s*/).map((x) => parseRespuesta({ tipo: "opcion", opciones: p.opciones }, x)).filter((v): v is { tipo: "opcion"; opcion: string } => !!v && v.tipo === "opcion");
      return picks.length ? { tipo: "opciones", opciones: [...new Set(picks.map((x) => x.opcion))] } : null;
    }
    case "numero": {
      const m = /(\d+(?:[.,]\d+)?)/.exec(t.replace(/(\d)[.,](\d{3})\b/g, "$1$2"));
      if (!m) return null;
      return { tipo: "numero", numero: Number(m[1].replace(",", ".")), periodo: /\bmes|mensual/.test(f) ? "mes" : /\bano\b|\banual/.test(f) ? "anio" : null };
    }
    case "medida": {
      const medidas = medidasDe(t);
      return medidas.length ? { tipo: "medida", medidas } : null;
    }
    case "marca": {
      const marcas = t
        .split(/\s*(?:,|;|\s+y\s+|\s+e\s+)\s*/)
        .map((x) => x.replace(/^(?:usan|marca|marcas)\s+/i, "").trim())
        .filter(Boolean);
      return marcas.length ? { tipo: "marca", marcas } : null;
    }
    case "texto":
      return t ? { tipo: "texto", texto: t } : null;
  }
}

async function saveOne(ctx: PortalContext, s: FaltaData, preguntaId: number, valor: SondeoValor): Promise<{ ok: true; cambioMatch: boolean } | { ok: false; error: string }> {
  const g = await guardarRespuestas(ctx.store, ctx.user, s.companyId, [{ preguntaId, valor }], voz(ctx) ? "voz" : "bot", { juego: s.juego, at: ctx.now });
  if (!g.ok) return g;
  await recalcMatchTrasSondeo(ctx.store, s.companyId, { cambioMatch: g.cambioMatch, now: ctx.now, log: ctx.log });
  return { ok: true, cambioMatch: g.cambioMatch };
}

registerPendingHandler("sondeo_falta", async (ctx, step, raw) => {
  const s = step as FaltaStep;
  const { createdAt: _c, ...rest } = s;
  const base = rest as FaltaData;
  const text = await heard(ctx, raw);
  if (text === null) return true;
  if (!text) return false;
  if (STOP_RE.test(text)) {
    await finishFalta(ctx, { ...base, cola: [] });
    return true;
  }
  const p = await ctx.store.getSondeoPregunta(base.cola[0]);
  if (!p) {
    await finishFalta(ctx, { ...base, cola: base.cola.slice(1) });
    return true;
  }
  if (SKIP_RE.test(text)) {
    if (base.parcial) {
      const r = await saveOne(ctx, base, p.id, base.parcial);
      if (!r.ok) await ctx.reply(r.error);
      await finishFalta(ctx, { ...base, parcial: null, cola: base.cola.slice(1), guardadas: base.guardadas + (r.ok ? 1 : 0) });
    } else await finishFalta(ctx, { ...base, cola: base.cola.slice(1) });
    return true;
  }
  if (base.parcial) {
    // el detalle de un sí/no ("¿con quién y cuántas veces?")
    const valor = { ...base.parcial, detalle: text } as SondeoValor;
    const r = await saveOne(ctx, base, p.id, valor);
    if (!r.ok) {
      await askFalta(ctx, base, r.error);
      return true;
    }
    await finishFalta(ctx, { ...base, parcial: null, cola: base.cola.slice(1), guardadas: base.guardadas + 1 }, "✔ Guardado.");
    return true;
  }
  // un reporte o una cotización no son la respuesta: siguen su camino (esto queda pendiente)
  const sig = textSignals(text);
  if (sig.strongReport || (sig.strongQuote && p.tipo !== "medida" && p.tipo !== "numero")) return false;
  const parsed = parseRespuesta(p, text);
  // corrida T: el "no entendí" con salida (repetir, pausa, cancelar; al segundo, las opciones) lo dice routePortal
  if (!parsed) return false;
  const v = validarValor(p, parsed);
  if (!v.ok) {
    await askFalta(ctx, base, v.error);
    return true;
  }
  // un sí con pregunta de seguimiento ("¿cuánto les sale?"): se pregunta el detalle antes de guardar
  if (v.valor.tipo === "si_no" && v.valor.si && p.detalle && !v.valor.detalle) {
    await askFalta(ctx, { ...base, parcial: v.valor });
    return true;
  }
  const r = await saveOne(ctx, base, p.id, v.valor);
  if (!r.ok) {
    await askFalta(ctx, base, r.error);
    return true;
  }
  await finishFalta(ctx, { ...base, cola: base.cola.slice(1), guardadas: base.guardadas + 1 }, `✔ ${valorTexto(v.valor, p)}${r.cambioMatch ? " · Match Venta recalculado" : ""}`);
  return true;
});

// ── sondeo dictado o escrito: "sondeo de ZBUSS: usan 12R22.5…" ──

type ConfirmData = {
  kind: "sondeo_confirm";
  companyId: number;
  juego: SondeoJuego;
  propuestas: SondeoPropuesta[];
  notas: string[];
  texto: string;
  voz?: boolean;
  /** Router: la corrección ("usan 295/80R22.5 x 20", "son 50 llantas al mes") es la respuesta; un pedido de verdad no se entiende como corrección y sigue al cotizador (P5). */
  captureText?: boolean;
};
type ConfirmStep = ConfirmData & PendingStep;

async function activas(ctx: PortalContext, companyId: number): Promise<{ company: Company; juego: SondeoJuego; preguntas: SondeoPregunta[]; faltan: SondeoPregunta[] } | null> {
  const v = await cargarSondeo(ctx.store, ctx.user, companyId);
  if (!v) return null;
  return { company: v.company, juego: v.juego, preguntas: v.preguntas.filter((p) => p.juego === v.juego && p.activa), faltan: v.estado.faltan };
}

async function showConfirm(ctx: PortalContext, s: ConfirmData, preguntas: SondeoPregunta[], faltanAntes: SondeoPregunta[], prefix = ""): Promise<void> {
  await setPending(ctx.store, ctx.from, { ...s, captureText: true }, ctx.now);
  const company = await ctx.store.getCompany(s.companyId);
  const name = company ? shortName(company.razonSocial) : "la empresa";
  const head = prefix ? `${prefix}\n\n` : "";
  const refs = preguntas.map(refOf);
  const lines = [`${head}📋 *Sondeo de ${name}* — esto entendí:`];
  if (s.propuestas.length) lines.push(...propuestasLines(s.propuestas, refs));
  else lines.push("_(ninguna respuesta a las preguntas del sondeo)_");
  if (s.notas.length) lines.push("", `📝 Queda como nota (no encaja en ninguna pregunta): ${s.notas.map((n) => `«${n}»`).join(", ")}`);
  const faltan = faltanAntes.filter((p) => !s.propuestas.some((r) => r.preguntaId === p.id));
  if (faltan.length) lines.push("", `Falta: ${faltan.map((p) => `${p.texto}${p.esClave ? " _(clave)_" : ""}`).join(" · ")}`);
  lines.push("", "¿Lo guardo? Responde *sí* o corrige (p. ej. _no, son 50 al mes_).");
  const body = lines.join("\n");
  await replyButtons(ctx, body, SONDEO_CONFIRM_BUTTONS, { fallback: body });
}

async function startDictado(ctx: PortalContext, company: Company, datos: string): Promise<void> {
  const a = await activas(ctx, company.id);
  if (!a) {
    await ctx.reply(NO_VER_SONDEO);
    return;
  }
  if (!canEditCentro(ctx.user, company)) {
    await ctx.reply("Esa empresa es de otro vendedor: no puedes responder su sondeo.");
    return;
  }
  const res = await extractSondeo(datos, a.preguntas.map(refOf), { client: configuredLlm() });
  if (res.llmError) ctx.log(`portal: el modelo no armó el sondeo (${res.llmError}); uso reglas.`);
  await showConfirm(ctx, { kind: "sondeo_confirm", companyId: company.id, juego: a.juego, propuestas: res.respuestas, notas: res.notas, texto: datos, ...(voz(ctx) ? { voz: true } : {}) }, a.preguntas, a.faltan);
}

async function saveConfirm(ctx: PortalContext, s: ConfirmData): Promise<void> {
  const company = await ctx.store.getCompany(s.companyId);
  if (!company) {
    await clearPending(ctx.store, ctx.from);
    await ctx.reply("Esa empresa ya no está en el portal.");
    return;
  }
  const origen = s.voz ? "voz" : "bot";
  const g = s.propuestas.length ? await guardarRespuestas(ctx.store, ctx.user, s.companyId, s.propuestas.map((r) => ({ preguntaId: r.preguntaId, valor: r.valor })), origen, { juego: s.juego, at: ctx.now }) : ({ ok: true, guardadas: [], sinCambio: 0, cambioMatch: false } as const);
  if (!g.ok) {
    await ctx.reply(g.error);
    return;
  }
  await clearPending(ctx.store, ctx.from);
  for (const n of s.notas) {
    await ctx.store.addActivity({ companyId: s.companyId, userId: ctx.user.id, tipo: "nota", texto: `Sondeo (sin pregunta): ${n}`, canal: s.voz ? "voz" : "whatsapp", occurredAt: ctx.now, data: { evento: "sondeo_nota", textoOriginal: s.texto } });
  }
  const lines = [`✔ Sondeo de *${shortName(company.razonSocial)}* guardado: ${g.guardadas.length} ${g.guardadas.length === 1 ? "respuesta" : "respuestas"}${g.sinCambio ? ` (${g.sinCambio} ya estaba${g.sinCambio === 1 ? "" : "n"} igual)` : ""}${s.notas.length ? ` y ${s.notas.length} ${s.notas.length === 1 ? "nota" : "notas"}` : ""}.`];
  if (g.cambioMatch) {
    const r = await recalcMatchTrasSondeo(ctx.store, company.id, { cambioMatch: true, now: ctx.now, log: ctx.log });
    if (r) lines.push("📈 Match Venta recalculado con lo confirmado.");
  }
  const v = await cargarSondeo(ctx.store, ctx.user, s.companyId);
  if (v) lines.push(`${v.estado.indicador}${v.estado.faltan.length ? `. Para lo que falta: *sondeo ${shortName(company.razonSocial).toLowerCase()}* y luego *falta*.` : ""}`);
  await ctx.reply(lines.join("\n"));
}

registerPendingHandler("sondeo_confirm", async (ctx, step, raw) => {
  const s = step as ConfirmStep;
  const { createdAt: _c, ...rest } = s;
  const base = rest as ConfirmData;
  const text = await heard(ctx, raw);
  if (text === null) return true;
  if (!text) return false;
  if (isRejection(text)) {
    await clearPending(ctx.store, ctx.from);
    await ctx.reply("Listo, no guardé el sondeo.");
    return true;
  }
  if (CORRECT_WORD.test(text)) {
    await ctx.reply("¿Qué corrijo? Dímelo como lo dirías (p. ej. _no, son 50 al mes_ o _le compran a Llantas del Sur_), o *no* para descartar.");
    return true;
  }
  if (isConfirmation(text)) {
    await saveConfirm(ctx, base);
    return true;
  }
  if (textSignals(text).strongReport) return false;
  const a = await activas(ctx, base.companyId);
  if (!a) return false;
  const res = await extractSondeo(text, a.preguntas.map(refOf), { client: configuredLlm() });
  if (!res.respuestas.length) {
    // no corrige nada del sondeo: si es largo, es otra cosa (se enruta); si no, se pide de nuevo
    // corrida T: si es corto, el "no entendí" con salida lo dice routePortal; si es largo, es otra cosa (se enruta)
    return false;
  }
  const propuestas = mezclarPropuestas(base.propuestas, res.respuestas, a.preguntas.map(refOf));
  await showConfirm(ctx, { ...base, propuestas, texto: `${base.texto}\n${text}` }, a.preguntas, a.faltan, `✏️ Corregí: ${res.respuestas.map((r) => r.pregunta).join(", ")}.`);
  return true;
});

// ── comando ──

async function sondeoFor(ctx: PortalContext, company: Company, datos: string): Promise<void> {
  const d = datos.replace(/^[\s:,;.-]+/, "").trim();
  if (FALTA_RE.test(d)) return startFalta(ctx, company);
  // dos palabras o más que no son "falta": son respuestas
  if (d && d.split(/\s+/).length >= 2) return startDictado(ctx, company, d);
  await showSondeo(ctx, company);
}

registerCompanyAction("sondeo", (ctx, company, args) => sondeoFor(ctx, company, String(args.datos ?? "")));
registerPortalCommand("sondeo", async (ctx, args) => {
  const raw = voz(ctx) ? sondeoText(args) : args;
  const { query, datos } = await companyAndData(ctx, raw);
  const company = await resolveCompany(ctx, query, "sondeo", { datos });
  if (company) await sondeoFor(ctx, company, datos);
});

// ── corrida T: el sondeo una por una y su confirmación se pueden dejar en pausa y retomar ──

const nombreEmpresa = async (ctx: { store: PortalContext["store"] }, id: number) => {
  const c = await ctx.store.getCompany(id).catch(() => null);
  return c ? shortName(c.razonSocial) : "la empresa";
};

registerPausable("sondeo_falta", {
  async describe(ctx, step) {
    const s = step as FaltaStep;
    return { companyId: s.companyId, label: `sondeo de ${await nombreEmpresa(ctx, s.companyId)}`, missing: s.cola.length === 1 ? "falta 1 pregunta" : `faltan ${s.cola.length} preguntas` };
  },
  async resume(ctx, step, prefix) {
    const { createdAt: _c, captureText: _ct, keepText: _kt, ...rest } = step as FaltaStep;
    await askFalta(ctx, rest as FaltaData, prefix);
  },
  async ayuda(ctx, step) {
    const s = step as FaltaStep;
    const p = await ctx.store.getSondeoPregunta(s.cola[0]).catch(() => null);
    const opciones = p?.tipo === "si_no" ? [{ id: "sí", title: "Sí" }, { id: "no", title: "No" }] : (p?.opciones ?? []).slice(0, 6).map((o) => ({ id: o, title: o.slice(0, 20) }));
    return { esperaba: `la respuesta a «${p?.texto ?? "la pregunta"}» (o *saltar* / *listo*)`, ejemplo: p?.tipo === "medida" ? "12R22.5" : p?.tipo === "numero" ? "40" : "saltar", opciones: [...opciones, { id: "saltar", title: "Saltar" }] };
  },
});

registerPausable("sondeo_confirm", {
  async describe(ctx, step) {
    const s = step as ConfirmStep;
    return { companyId: s.companyId, label: `sondeo de ${await nombreEmpresa(ctx, s.companyId)}`, missing: "falta confirmar lo que entendí", confirm: true };
  },
  async resume(ctx, step, prefix) {
    const { createdAt: _c, captureText: _ct, ...rest } = step as ConfirmStep;
    const a = await activas(ctx, rest.companyId);
    if (!a) return;
    await showConfirm(ctx, rest as ConfirmData, a.preguntas, a.faltan, prefix);
  },
  ayuda: () => ({ esperaba: "*sí* para guardar, la corrección o *no*", ejemplo: "no, son 50 al mes", opciones: [{ id: "sí", title: "Sí, guardar" }, { id: "corregir", title: "Corregir" }, { id: "no", title: "No guardar" }] }),
});
