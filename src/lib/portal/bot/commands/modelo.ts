/**
 * Corrida M (sección 12, punto 5) — el modelo del vehículo por el bot, escrito o dictado:
 *  - `modelo de la placa ABC-123: Volkswagen 17.230` (dictado: "modelo de la placa a be ce uno dos tres, Volkswagen
 *    diecisiete doscientos treinta"): el modelo de esa placa (confirmado, origen "dictado") y, como en la ficha, el mismo
 *    como probable en su grupo (marca + clase + año + ejes). Sin modelo, pregunta solo el modelo.
 *  - `los buses Mercedes de ZBUSS son O500`: probable en todos los Mercedes (ómnibus) de la empresa, sin pisar los
 *    confirmados. Sin empresa, pregunta solo la empresa.
 *  - `modelo ZBUSS`: los grupos sin modelo, de mayor a menor, con la placa a consultar y cuántas consultas bastan.
 * El bot nunca consulta SUNARP: dice qué placa consultar y guarda lo que el vendedor encontró.
 */
import { portalBaseUrl } from "../../auth/tokens";
import type { PriceSizesSource } from "../../scoring/recalc";
import type { Company, FleetVehicle } from "../../store/types";
import { placaDisplay } from "../../vehiculo/keys";
import { clasesDeTipo, VEHICLE_BRAND_RE_SOURCE } from "../../vehiculo/marcas";
import { agruparFlota, pct, planMuestreo, planTexto } from "../../vehiculo/muestreo";
import { canEditModelo, guardarModeloMarca, guardarModeloPlaca, NO_EDITA_MODELO, SUNARP_CONSULTA_URL } from "../../vehiculo/service";
import { LETTER_NAMES, readSpokenPlate } from "../../voice/items";
import { spokenToDigits } from "../../voice/dictation";
import { priceSizesSource } from "../../../store/price-sizes";
import { fold } from "../../../tyre/brands";
import { findCompanies, resolveCompany, shortName } from "../companies";
import { transcribeVoice } from "../report";
import { registerCompanyAction, registerPausable, registerPendingHandler, registerPortalCommand, type PortalContext } from "../registry";
import { askAgain } from "../pause";
import { esNoRespuesta } from "../no-entendi";
import { clearPending, setPending, type PendingStep } from "../state";

let deps: { prices?: PriceSizesSource | null } = {};
/** Tests y simulador: el catálogo para el puntaje (null = sin catálogo). */
export function configureModeloBot(d: { prices?: PriceSizesSource | null } | null): void {
  deps = d ?? {};
}
const modeloDeps = (ctx: PortalContext) => ({ prices: deps.prices === undefined ? priceSizesSource : deps.prices, log: ctx.log, now: ctx.now });

const voz = (ctx: PortalContext) => ctx.msg.type === "audio";
const canal = (ctx: PortalContext) => (voz(ctx) ? "voz" : "whatsapp");
const clip = (s: string) => s.replace(/^[\s,.:;¿¡-]+|[\s,.:;?!¿¡]+$/g, "").trim();

/**
 * Dictado: las letras y cifras sueltas van juntas ("o 500" -> "O500", "b 7 r" -> "B7R"); "17 230" o "FH 440" quedan. Si
 * todo son letras dichas por su nombre y cifras ("be siete erre" -> "be 7 erre"), los nombres pasan a letras.
 */
export function compactarDictado(s: string): string {
  let t = s.replace(/[.,;:]+$/g, "").split(/\s+/).filter(Boolean);
  if (t.every((w) => LETTER_NAMES[fold(w)] || /^\d+$/.test(w) || w.length === 1)) t = t.map((w) => LETTER_NAMES[fold(w)] ?? w);
  const out: string[] = [];
  for (let i = 0; i < t.length; i++) {
    if (t[i].length === 1 && /^[\p{L}\d]$/u.test(t[i]) && i + 1 < t.length && /^[\p{L}\d]+$/u.test(t[i + 1])) {
      let run = t[i].toUpperCase();
      while (i + 1 < t.length && /^[\p{L}\d]+$/u.test(t[i + 1]) && (t[i].length === 1 || t[i + 1].length === 1)) run += t[++i].toUpperCase();
      out.push(run);
    } else out.push(t[i]);
  }
  return out.join(" ");
}

const modeloDicho = (ctx: PortalContext, m: string) => (voz(ctx) ? compactarDictado(m) : m);

/** Respuesta a una pregunta (escrita o nota de voz). null = ya se respondió el error de la transcripción. */
async function heard(ctx: PortalContext, text: string): Promise<string | null> {
  if (voz(ctx) && ctx.msg.media) {
    const t = await transcribeVoice(ctx, { id: ctx.msg.media.id, mimeType: ctx.msg.media.mimeType });
    return t === null ? null : t.trim();
  }
  return text.trim();
}

/** "ABC-123: 17.230", "a be ce 1 2 3 Volkswagen 17 230" -> la placa leída (6 caracteres) y lo que sigue. */
export function leerPlaca(text: string): { placa: string; resto: string } | null {
  const t = spokenToDigits(text);
  const { chars, used } = readSpokenPlate(t);
  if (chars.length !== 6) return null;
  const resto = clip(t.slice(used).replace(/^[\s,.:;-]*(?:(?:es|son)\s+)?(?:(?:el|un|del)\s+)?(?:modelo\s+)?/i, ""));
  return { placa: chars, resto };
}

/** "modelo de la placa ABC-123: …" / "modelo ABC-123 …" / "modelo de ZBUSS" -> qué se pidió. */
export function parseModeloArgs(args: string): { kind: "placa"; placa: string | null; modelo: string; dijoPlaca: boolean } | { kind: "empresa"; query: string } {
  let a = clip(args).replace(/^(?:(?:de|del|para|en)\s+)?(?:(?:la|las|el|los)\s+)?/i, "");
  const dijoPlaca = /^(?:placa|placas|plaka|plc)(?![\p{L}\d])/iu.test(a);
  if (dijoPlaca) a = a.replace(/^(?:placa|placas|plaka|plc)\s*(?:n[uú]mero\s+)?[:,]?\s*/iu, "");
  const p = leerPlaca(a);
  if (p) return { kind: "placa", placa: p.placa, modelo: p.resto, dijoPlaca };
  if (dijoPlaca) return { kind: "placa", placa: null, modelo: "", dijoPlaca };
  return { kind: "empresa", query: a.replace(/^(?:(?:la\s+)?empresa\s+)/i, "") };
}

const GRUPO_RE = new RegExp(
  `^(?:(?:y\\s+)?todos\\s+)?(?:los|las)\\s+(?:(?:\\S+)\\s+)?(${VEHICLE_BRAND_RE_SOURCE})(?![a-z0-9])(.*?)\\s(?:son|es)\\s+(?:(?:del?|el)\\s+)?(?:modelo\\s+)?(\\S.*)$`,
);

/** "los buses Mercedes de ZBUSS son O500" -> marca, tipo (clases del padrón), empresa y modelo (el modelo como se dijo). */
export function parseGrupoModelo(raw: string): { marca: string; clases: string[] | null; query: string; modelo: string } | null {
  const text = clip(raw).replace(/\s+/g, " ");
  // el último "son"/"es": lo de la derecha es el modelo tal como se escribió
  const idx = Math.max(text.toLowerCase().lastIndexOf(" son "), text.toLowerCase().lastIndexOf(" es "));
  if (idx < 0) return null;
  const right = text.slice(idx).replace(/^\s+(?:son|es)\s+/i, "").replace(/^(?:(?:del?|el|los|las|unos?|unas?)\s+)?(?:modelo\s+)?/i, "");
  const m = GRUPO_RE.exec(fold(text));
  if (!m) return null;
  const tipoWord = fold(text).replace(/^(?:(?:y\s+)?todos\s+)?(?:los|las)\s+/, "").split(" ")[0];
  const clases = tipoWord && !new RegExp(`^(?:${VEHICLE_BRAND_RE_SOURCE})$`).test(tipoWord) ? clasesDeTipo(tipoWord) : null;
  const query = m[2]
    .replace(/^\s*(?:benz\s+)?/, "")
    .replace(/^(?:de\s+marca\s+)?/, "")
    .replace(/^(?:de|del|en|que\s+tiene|que\s+tienen)\s+/, "")
    .replace(/^(?:la\s+)?(?:empresa\s+)?/, "")
    .trim();
  const modelo = clip(right);
  return modelo ? { marca: m[1], clases, query, modelo } : null;
}

// ── modelo de una placa ──

interface FaltaModeloStep extends PendingStep {
  kind: "modelo_falta_modelo";
  companyId: number;
  placa: string;
}

function vehiculoTxt(v: Pick<FleetVehicle, "marca" | "clase" | "anio">): string {
  return [v.marca, v.clase, v.anio].filter(Boolean).join(" ");
}

async function guardarPlaca(ctx: PortalContext, company: Company, placa: string, modelo: string): Promise<void> {
  const r = await guardarModeloPlaca(ctx.store, ctx.user, company, { placa, modelo: modeloDicho(ctx, modelo), origen: "dictado", aplicarGrupo: true, canal: canal(ctx) }, modeloDeps(ctx));
  await clearPending(ctx.store, ctx.from);
  if (!r.ok) {
    await ctx.reply(r.error);
    return;
  }
  await ctx.reply(`✔ *${shortName(company.razonSocial)}*: ${r.mensaje}`);
}

async function modeloDePlaca(ctx: PortalContext, placa: string | null, modelo: string, dijoPlaca: boolean): Promise<boolean> {
  if (!placa) {
    await ctx.reply("No entendí la placa. Escríbela así: _modelo de la placa ABC-123: 17.230_");
    return true;
  }
  const found = (await ctx.store.findFleetByPlacas([placa])).filter((v) => v.origen !== "manual");
  if (!found.length) {
    if (!dijoPlaca) return false; // "modelo ABC123…" sin la palabra placa: quizá era una empresa
    await ctx.reply(`La placa ${placaDisplay(placa)} no está en el padrón del MTC. Si es de un cliente, cárgala en su ficha (Vehículos cargados a mano) o importa su lista de flota.`);
    return true;
  }
  const v = found[0];
  const company = await ctx.store.getCompany(v.companyId);
  if (!company) return false;
  if (!canEditModelo(ctx.user, company)) {
    await ctx.reply(NO_EDITA_MODELO);
    return true;
  }
  if (!modelo) {
    const step: Omit<FaltaModeloStep, "createdAt"> = { kind: "modelo_falta_modelo", companyId: company.id, placa: v.placa };
    await setPending(ctx.store, ctx.from, step, ctx.now);
    await ctx.reply(`¿Qué modelo es la placa *${placaDisplay(v.placa)}* (${vehiculoTxt(v)}, de ${shortName(company.razonSocial)})? Escríbelo o díctalo: _17.230_`);
    return true;
  }
  await guardarPlaca(ctx, company, v.placa, modelo);
  return true;
}

registerPendingHandler("modelo_falta_modelo", async (ctx, step, raw) => {
  const s = step as FaltaModeloStep;
  const text = await heard(ctx, raw);
  if (text === null) return true;
  const modelo = clip(spokenToDigits(text).replace(/^(?:(?:es|son)\s+)?(?:(?:el|un)\s+)?(?:modelo\s+)?/i, ""));
  // una respuesta es corta: más de 6 palabras ya es otra cosa (un reporte, un pedido); "no sé" no es un modelo (corrida T)
  if (!modelo || modelo.split(/\s+/).length > 6 || esNoRespuesta(modelo)) return false;
  const company = await ctx.store.getCompany(s.companyId);
  if (!company) return false;
  await guardarPlaca(ctx, company, s.placa, modelo);
  return true;
});

// ── "modelo ZBUSS": los grupos sin modelo ──

async function listarGrupos(ctx: PortalContext, company: Company): Promise<void> {
  const name = shortName(company.razonSocial);
  const grupos = agruparFlota(await ctx.store.fleetModelView(company.id));
  const plan = planMuestreo(grupos);
  if (!plan.total) {
    await ctx.reply(`${name} no tiene vehículos en el padrón del MTC.`);
    return;
  }
  const lines = [`🚌 *Modelos de ${name}* — conocidos: ${pct(plan.coberturaActual)} de la flota (${plan.conocidos} de ${plan.total})`];
  const sinModelo = grupos.filter((g) => g.conModelo < g.unidades && g.confirmados === 0);
  if (!sinModelo.length) lines.push("Todos los grupos tienen modelo. ✔");
  else {
    lines.push(planTexto(plan, name), "", "*Sin modelo* (una placa por grupo, de mayor a menor):");
    sinModelo.slice(0, 8).forEach((g, i) => {
      const desc = [g.marca ?? "Sin marca", g.clase, g.anio, g.ejes !== null ? `${g.ejes} ejes` : null].filter(Boolean).join(" · ");
      lines.push(`*${i + 1}.* ${desc} — ${g.unidades} unid. · placa *${placaDisplay(g.placaSugerida ?? g.placas[0])}*`);
    });
    if (sinModelo.length > 8) lines.push(`_…y ${sinModelo.length - 8} grupo${sinModelo.length - 8 === 1 ? "" : "s"} más en la ficha._`);
    const ej = placaDisplay(sinModelo[0].placaSugerida ?? sinModelo[0].placas[0]);
    lines.push("", `Consulta la placa en SUNARP (${SUNARP_CONSULTA_URL}) y respóndeme: _modelo de la placa ${ej}: O500_`);
  }
  lines.push(`Ficha: ${portalBaseUrl(ctx.env)}/portal/empresas/${company.id}#flota-title`);
  await clearPending(ctx.store, ctx.from);
  await ctx.reply(lines.join("\n"));
}

registerCompanyAction("modelo", (ctx, company) => listarGrupos(ctx, company));

registerPortalCommand("modelo", async (ctx, args) => {
  const p = parseModeloArgs(voz(ctx) ? spokenToDigits(args) : args);
  if (p.kind === "placa" && (await modeloDePlaca(ctx, p.placa, p.modelo, p.dijoPlaca))) return;
  const query = p.kind === "empresa" ? p.query : clip(args).replace(/^(?:(?:de|del)\s+)?/i, "");
  if (!query) {
    await ctx.reply("¿De qué empresa o placa? Ejemplos: _modelo ZBUSS_ · _modelo de la placa ABC-123: 17.230_");
    return;
  }
  // "modelo valor 96 …" escrito no es una empresa: sigue al cotizador como siempre
  if (!voz(ctx) && !(await findCompanies(ctx.store, query, 1)).total) {
    await ctx.requote(ctx.msg.text ?? `modelo ${args}`);
    return;
  }
  const company = await resolveCompany(ctx, query, "modelo");
  if (company) await listarGrupos(ctx, company);
});

// ── "los buses Mercedes de ZBUSS son O500" ──

interface FaltaEmpresaStep extends PendingStep {
  kind: "modelo_falta_empresa";
  marca: string;
  clases: string[] | null;
  modelo: string;
}

async function guardarGrupo(ctx: PortalContext, company: Company, marca: string, clases: string[] | null, modelo: string): Promise<void> {
  const r = await guardarModeloMarca(ctx.store, ctx.user, company, { marca, clases, modelo: modeloDicho(ctx, modelo), origen: "dictado", canal: canal(ctx) }, modeloDeps(ctx));
  await clearPending(ctx.store, ctx.from);
  if (!r.ok) {
    const otras = r.marcas?.length ? `\nMarcas de su flota: ${r.marcas.slice(0, 8).join(", ")}.` : "";
    await ctx.reply(`${r.error}${otras}`);
    return;
  }
  await ctx.reply(`✔ *${shortName(company.razonSocial)}*: ${r.mensaje}`);
}

registerCompanyAction("modelo_grupo", (ctx, company, args) => guardarGrupo(ctx, company, String(args.marca ?? ""), (args.clases as string[] | null) ?? null, String(args.modelo ?? "")));

registerPendingHandler("modelo_falta_empresa", async (ctx, step, raw) => {
  const s = step as FaltaEmpresaStep;
  const text = await heard(ctx, raw);
  if (text === null) return true;
  const q = clip(text).replace(/^(?:(?:de|del|son\s+de|es\s+de)\s+)?(?:(?:la\s+)?empresa\s+)?/i, "");
  if (!q || q.split(/\s+/).length > 6 || esNoRespuesta(q)) return false;
  const company = await resolveCompany(ctx, q, "modelo_grupo", { marca: s.marca, clases: s.clases, modelo: s.modelo });
  if (company) await guardarGrupo(ctx, company, s.marca, s.clases, s.modelo);
  return true;
});

registerPortalCommand("modelo_grupo", async (ctx, args) => {
  const p = parseGrupoModelo(voz(ctx) ? spokenToDigits(args) : args);
  if (!p) {
    await ctx.reply("No entendí. Dímelo así: _los buses Mercedes de ZBUSS son O500_");
    return;
  }
  p.modelo = modeloDicho(ctx, p.modelo);
  if (!p.query) {
    const step: Omit<FaltaEmpresaStep, "createdAt"> = { kind: "modelo_falta_empresa", marca: p.marca, clases: p.clases, modelo: p.modelo };
    await setPending(ctx.store, ctx.from, step, ctx.now);
    await ctx.reply(`¿De qué empresa son los ${p.marca.toUpperCase()} ${p.modelo}?`);
    return;
  }
  const company = await resolveCompany(ctx, p.query, "modelo_grupo", { marca: p.marca, clases: p.clases, modelo: p.modelo });
  if (company) await guardarGrupo(ctx, company, p.marca, p.clases, p.modelo);
});

// ── corrida T: las preguntas de `modelo` se pueden dejar en pausa y retomar ──

registerPausable("modelo_falta_modelo", {
  async describe(ctx, step) {
    const s = step as FaltaModeloStep;
    return { companyId: s.companyId, label: `modelo de la placa ${placaDisplay(s.placa)}`, missing: "falta el modelo" };
  },
  async resume(ctx, step, prefix) {
    const s = step as FaltaModeloStep;
    await askAgain(ctx, s, prefix, `¿Qué modelo es la placa *${placaDisplay(s.placa)}*? Escríbelo o díctalo: _17.230_`);
  },
  ayuda: () => ({ esperaba: "el modelo del vehículo (lo dice SUNARP)", ejemplo: "17.230" }),
});

registerPausable("modelo_falta_empresa", {
  async describe(_ctx, step) {
    const s = step as FaltaEmpresaStep;
    return { companyId: null, label: `modelo ${s.marca.toUpperCase()} ${s.modelo}`, missing: "falta la empresa" };
  },
  async resume(ctx, step, prefix) {
    const s = step as FaltaEmpresaStep;
    await askAgain(ctx, s, prefix, `¿De qué empresa son los ${s.marca.toUpperCase()} ${s.modelo}?`);
  },
  ayuda: () => ({ esperaba: "el nombre o el RUC de la empresa", ejemplo: "ZBUSS" }),
});
