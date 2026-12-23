/**
 * Corrida P — paso 1 (centro de compra) por el bot:
 *  - `centro ZBUSS`: lugares (el centro principal primero, con Cómo llegar), personas con su papel y el avance.
 *  - `lugar ZBUSS [patio, Panamericana Sur km 38, Lurín, portón azul]`: agrega un lugar. Sin datos ofrece el domicilio
 *    fiscal y los locales anexos de SUNAT (si los hay) o pregunta tipo, dirección, distrito y referencia (una cosa a la
 *    vez; todo en una línea también vale). Al guardar pregunta si es el centro de compra (botones).
 *  - `decisor ZBUSS [Juan Pérez, gerente general, 987…]`: elige al decisor principal entre las personas o crea una.
 *  - `tipo vizacon revendedor` (2b): confirma el tipo de cliente; `tipo de cliente vizacon` muestra el actual y ofrece
 *    cambiarlo.
 *  - Ubicación de WhatsApp: compartida después de nombrar la empresa (o con `lugar` abierto) guarda un lugar con sus
 *    coordenadas (origen "whatsapp") y pregunta si es el centro de compra. Con un reporte esperando el *sí*, la ubicación
 *    va con el lugar de ese reporte.
 * Los permisos los verifican los servicios (centro/service.ts): una empresa de otro vendedor no muestra lugares ni personas.
 */
import { AVANCE_LABEL, LUGAR_LABEL, PAPEL_LABEL } from "../../centro/avance";
import { canEditCentro, canEditTipoCliente } from "../../centro/permisos";
import { agregarLugar, cargarCentro, confirmarTipoCliente, editarLugar, guardarPersona, lugarDesdeSunat, marcarCentroPrincipal, marcarDecisor, type CentroView } from "../../centro/service";
import { parseTipoCliente, TIPO_CLIENTE_LABEL, tipoCliente } from "../../centro/tipo-cliente";
import { mapsUrl } from "../../match/company";
import { detectPapeles, detectTelefono, parseLugarLinea, tipoLugarDe } from "../../report/centro";
import { isConfirmation, isRejection, lugarLine, type ReportDraft } from "../../report/draft";
import { loadSalesSettings } from "../../sales/config";
import { foldText } from "../../store/shared";
import { TIPOS_CLIENTE, TIPOS_LUGAR, type Company, type CompanyPlace, type Contact, type PlaceOrigen, type PlaceTipo, type TipoCliente } from "../../store/types";
import { formatLimaShort } from "../../ui/time";
import { normalizeSpoken } from "../../voice/dictation";
import { resolveCompany, shortName, splitCompany } from "../companies";
import { transcribeVoice } from "../report";
import { registerCompanyAction, registerPausable, registerPendingHandler, registerPortalCommand, replyButtons, replyList, type DropContext, type PortalContext } from "../registry";
import { textSignals } from "../router";
import { preguntarMismaPersona } from "../persona-duda";
import { nombrePalabras } from "../../centro/duplicados";
import { clearPending, pendingOf, recentCompanyOf, rememberCompany, setPending, type PendingStep, type ReportDraftStep } from "../state";
import { esNoRespuesta, pareceNombre } from "../no-entendi";

export const NO_VER_CENTRO = "Esa empresa es de otro vendedor: no puedo mostrarte sus lugares ni sus personas.";
const NO_EDITAR = "Esa empresa es de otro vendedor: no puedes cambiar sus lugares ni sus personas.";
export const CENTRO_PREGUNTA = "¿Es el *centro de compra* (donde están las unidades y se ven las llantas)?";
export const CENTRO_BUTTONS = [
  { id: "sí", title: "Sí, es el centro" },
  { id: "no", title: "No" },
];

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** Lo que se escribe antes de la empresa ("de", "a la empresa", "para") y los signos del final. */
export function cleanArgs(args: string): string {
  return (args ?? "")
    .replace(/^[\s¿¡,:;-]+|[\s?¿!¡.]+$/g, "")
    .replace(/^(?:(?:a|al|de|del|para|en)\s+)?(?:(?:la\s+)?empresa\s+)?/i, "")
    .trim();
}

/** "prisma: patio, km 38…" o "prisma patio, km 38…" -> empresa y datos. */
export async function companyAndData(ctx: PortalContext, args: string): Promise<{ query: string; datos: string }> {
  const a = cleanArgs(args);
  const colon = a.indexOf(":");
  if (colon > 0) return { query: a.slice(0, colon).trim(), datos: a.slice(colon + 1).trim() };
  const split = await splitCompany(ctx.store, a);
  return split ? { query: split.query, datos: split.rest } : { query: a, datos: "" };
}

/** Texto de una nota de voz o escrito (con los números dictados en cifras). */
async function heardText(ctx: PortalContext, text: string): Promise<string | null> {
  if (ctx.msg.type === "audio" && ctx.msg.media) {
    const t = await transcribeVoice(ctx, { id: ctx.msg.media.id, mimeType: ctx.msg.media.mimeType });
    return t === null ? null : normalizeSpoken(t);
  }
  return text.trim();
}

// ── Cómo llegar ──

/** Mapas al punto exacto con coordenadas; si no, búsqueda por la dirección. null sin nada. */
export function lugarMapsUrl(p: Pick<CompanyPlace, "lat" | "lng" | "direccion" | "distrito">, company?: Pick<Company, "departamento"> | null): string | null {
  if (p.lat !== null && p.lng !== null) return `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}`;
  const q = [p.direccion, p.distrito, company?.departamento, "Perú"].filter(Boolean).join(", ");
  return p.direccion || p.distrito ? mapsUrl(q) : null;
}

// ── centro ──

function personaLine(p: Contact, lugares: CompanyPlace[]): string {
  const papeles = (p.papeles ?? []).map((x) => PAPEL_LABEL[x]);
  const lugar = p.lugarId ? lugares.find((l) => l.id === p.lugarId) : null;
  const extra = [p.cargo, ...papeles, p.telefono, lugar ? `en ${LUGAR_LABEL[lugar.tipo]}${lugar.distrito ? ` (${lugar.distrito})` : ""}` : null].filter(Boolean);
  return `• ${p.decisorPrincipal ? "⭐ " : ""}*${p.nombre}*${extra.length ? ` — ${extra.join(" · ")}` : ""}${p.decisorPrincipal ? " _(decisor principal)_" : ""}`;
}

export function centroText(v: CentroView): string {
  const name = shortName(v.company.razonSocial);
  const lines = [`🏭 *${name}* — ${AVANCE_LABEL[v.avance.avance]}`];
  if (v.lugares.length) {
    lines.push("", "📍 *Lugares*");
    v.lugares.slice(0, 8).forEach((l, i) => {
      const tag = l.centroPrincipal ? " · *centro de compra principal*" : l.esCentro ? " · centro de compra" : "";
      const visita = l.visitadoAt ? ` · visitado el ${formatLimaShort(l.visitadoAt)}` : "";
      lines.push(`${i + 1}. ${l.centroPrincipal ? "⭐ " : ""}${lugarLine(l)}${l.nombre ? ` «${l.nombre}»` : ""}${tag}${visita}`);
      const url = lugarMapsUrl(l, v.company);
      if (url) lines.push(`   Cómo llegar: ${url}`);
    });
    if (v.lugares.length > 8) lines.push(`…y ${v.lugares.length - 8} más en la ficha del portal.`);
  } else lines.push("", "📍 Sin lugares todavía: agrégalo con *lugar " + name + "* o comparte tu ubicación 📍.");
  if (v.personas.length) {
    lines.push("", "👥 *Personas*");
    const ordered = [...v.personas].sort((a, b) => Number(!!b.decisorPrincipal) - Number(!!a.decisorPrincipal));
    for (const p of ordered.slice(0, 10)) lines.push(personaLine(p, v.lugares));
    if (ordered.length > 10) lines.push(`…y ${ordered.length - 10} más en la ficha del portal.`);
  } else lines.push("", "👥 Sin personas todavía.");
  const falta = v.avance.faltan.map((f) => (f === "ubicar_centro" ? `ubicar el centro de compra (*lugar ${name}*)` : `identificar al decisor (*decisor ${name}*)`));
  if (falta.length) lines.push("", `Falta: ${falta.join(" y ")}.`);
  return lines.join("\n");
}

async function showCentro(ctx: PortalContext, company: Company): Promise<void> {
  const v = await cargarCentro(ctx.store, ctx.user, company.id);
  if (!v) {
    await ctx.reply(NO_VER_CENTRO);
    return;
  }
  const body = centroText(v);
  if (!canEditCentro(ctx.user, company)) {
    await ctx.reply(body);
    return;
  }
  // botones con el comando equivalente (pulsar = escribirlo)
  await replyButtons(
    ctx,
    body,
    [
      { id: `lugar ${company.ruc}`, title: "Agregar lugar" },
      { id: `decisor ${company.ruc}`, title: "Decisor" },
      { id: `sondeo ${company.ruc}`, title: "Sondeo" },
    ],
    { fallback: body },
  );
}

registerCompanyAction("centro", (ctx, company) => showCentro(ctx, company));
registerPortalCommand("centro", async (ctx, args) => {
  const company = await resolveCompany(ctx, cleanArgs(args), "centro");
  if (company) await showCentro(ctx, company);
});

// ── lugar ──

type Fase = "elegir" | "tipo" | "direccion" | "distrito" | "referencia";

interface LugarDatos {
  tipo: PlaceTipo | null;
  direccion: string | null;
  distrito: string | null;
  referencia: string | null;
}

interface LugarOpcion {
  label: string;
  fiscal?: true;
  localId?: number;
  escribir?: true;
}

/** El paso de `lugar` sin su fecha (type: se guarda tal cual como paso pendiente). */
type LugarData = {
  kind: "lugar_nuevo";
  companyId: number;
  fase: Fase;
  datos: LugarDatos;
  opciones?: LugarOpcion[];
  /** Llegó todo en una línea: no se pregunta distrito ni referencia. */
  linea?: boolean;
  voz?: boolean;
};
export type LugarStep = LugarData & PendingStep;

export interface LugarCentroStep extends PendingStep {
  kind: "lugar_centro";
  companyId: number;
  placeId: number;
  voz?: boolean;
}

const TIPO_ROWS = TIPOS_LUGAR.map((t) => ({ id: LUGAR_LABEL[t].toLowerCase(), title: LUGAR_LABEL[t] }));
const SKIP_RE = /^(?:saltar|salta|no\s+s[eé]|ninguna?|nada|sin\s+referencia|no\s+hay|omitir|siguiente|paso)[.!]*$/i;

async function askFase(ctx: PortalContext, s: LugarData, prefix = ""): Promise<void> {
  await setPending(ctx.store, ctx.from, s, ctx.now);
  const head = prefix ? `${prefix}\n` : "";
  const company = await ctx.store.getCompany(s.companyId);
  const name = company ? shortName(company.razonSocial) : "la empresa";
  if (s.fase === "elegir") {
    const ops = s.opciones ?? [];
    const body = `${head}¿Qué lugar agrego a *${name}*? Responde con el número:\n${ops.map((o, i) => `*${i + 1}.* ${o.label}`).join("\n")}\n_También puedes escribirlo en una línea (tipo, dirección, distrito, referencia) o compartir tu ubicación 📍._`;
    await replyList(ctx, body, "Elegir lugar", ops.map((o, i) => ({ id: String(i + 1), title: clip(o.escribir ? "Escribir otra dirección" : o.fiscal ? "Domicilio fiscal" : `Local anexo ${i + 1}`, 24), description: clip(o.label, 72) })), { fallback: body });
    return;
  }
  if (s.fase === "tipo") {
    const body = `${head}¿Qué tipo de lugar es? (*oficina*, *patio*, *taller*, *base* en provincia u *otro*)\n_O escríbelo todo en una línea: *patio, Antigua Panamericana Sur km 38, Lurín, portón azul*._`;
    await replyList(ctx, body, "Tipo de lugar", TIPO_ROWS, { fallback: body });
    return;
  }
  if (s.fase === "direccion") await ctx.reply(`${head}¿Cuál es la dirección? (vía y número o kilómetro; también vale todo en una línea con distrito y referencia, o comparte tu ubicación 📍)`);
  else if (s.fase === "distrito") await ctx.reply(`${head}¿En qué distrito? (o *saltar*)`);
  else await ctx.reply(`${head}¿Alguna referencia para llegar? (p. ej. _portón azul frente al grifo_; o *saltar*)`);
}

/** La siguiente pregunta que falta, o null si ya se puede guardar. */
function nextFase(d: LugarDatos, linea: boolean, from: Fase | null): Fase | null {
  const order: Fase[] = ["tipo", "direccion", "distrito", "referencia"];
  const start = from ? order.indexOf(from as Fase) + 1 : 0;
  for (const f of order.slice(Math.max(0, start))) {
    if (f === "tipo" && !d.tipo) return "tipo";
    if (f === "direccion" && !d.direccion && !d.distrito) return "direccion";
    if (linea) continue;
    if (f === "distrito" && !d.distrito) return "distrito";
    if (f === "referencia" && !d.referencia && d.direccion) return "referencia";
  }
  return null;
}

/** Datos de una línea encima de los que ya había (lo nuevo manda). */
function mergeLinea(d: LugarDatos, text: string): { datos: LugarDatos; partes: number } {
  const p = parseLugarLinea(text);
  const partes = [p.tipo, p.direccion, p.distrito, p.referencia].filter(Boolean).length;
  return { datos: { tipo: p.tipo ?? d.tipo, direccion: p.direccion ?? d.direccion, distrito: p.distrito ?? d.distrito, referencia: p.referencia ?? d.referencia }, partes };
}

async function saveLugar(ctx: PortalContext, s: LugarData): Promise<void> {
  const d = s.datos;
  const origen: PlaceOrigen = s.voz ? "voz" : "escrito";
  const r = await agregarLugar(ctx.store, ctx.user, { companyId: s.companyId, tipo: d.tipo ?? "otro", direccion: d.direccion, distrito: d.distrito, referencia: d.referencia, origen }, s.voz ? "voz" : "whatsapp");
  if (!r.ok) {
    await clearPending(ctx.store, ctx.from);
    await ctx.reply(r.error);
    return;
  }
  await askCentro(ctx, r.value, `✔ Lugar guardado: ${lugarLine(r.value)}.`, !!s.voz);
}

/** "¿Es el centro de compra?" con botones, después de guardar un lugar. */
async function askCentro(ctx: PortalContext, place: CompanyPlace, head: string, voz = false): Promise<void> {
  const step: Omit<LugarCentroStep, "createdAt"> = { kind: "lugar_centro", companyId: place.companyId, placeId: place.id, ...(voz ? { voz } : {}) };
  await setPending(ctx.store, ctx.from, step, ctx.now);
  const body = `${head}\n${CENTRO_PREGUNTA}`;
  await replyButtons(ctx, body, CENTRO_BUTTONS, { fallback: `${body} Responde *sí* o *no*.` });
}

async function lugarOpciones(ctx: PortalContext, company: Company): Promise<LugarOpcion[]> {
  const [sunat, locales, lugares] = await Promise.all([ctx.store.getSunat(company.ruc), ctx.store.listSunatLocales(company.ruc), ctx.store.listPlaces(company.id)]);
  const ops: LugarOpcion[] = [];
  if (sunat?.direccion && !lugares.some((p) => p.origen === "fiscal")) ops.push({ label: `Domicilio fiscal (SUNAT): ${sunat.direccion}`, fiscal: true });
  for (const l of locales) {
    if (ops.length >= 8) break;
    if (!l.direccion || lugares.some((p) => p.origen === "anexo" && p.sunatLocalId === l.id)) continue;
    ops.push({ label: `Local anexo (SUNAT): ${l.direccion}`, localId: l.id });
  }
  if (ops.length) ops.push({ label: "Escribir otra dirección", escribir: true });
  return ops;
}

async function startLugar(ctx: PortalContext, company: Company, datos: string): Promise<void> {
  if (!canEditCentro(ctx.user, company)) {
    await ctx.reply(NO_EDITAR);
    return;
  }
  const voz = ctx.msg.type === "audio";
  const empty: LugarDatos = { tipo: null, direccion: null, distrito: null, referencia: null };
  if (datos.trim()) {
    const { datos: d, partes } = mergeLinea(empty, datos);
    const s: LugarData = { kind: "lugar_nuevo", companyId: company.id, fase: "tipo", datos: d, linea: partes >= 2, ...(voz ? { voz } : {}) };
    const f = nextFase(d, partes >= 2, null);
    if (!f) return saveLugar(ctx, s);
    return askFase(ctx, { ...s, fase: f });
  }
  const opciones = await lugarOpciones(ctx, company);
  if (opciones.length) return askFase(ctx, { kind: "lugar_nuevo", companyId: company.id, fase: "elegir", datos: empty, opciones, ...(voz ? { voz } : {}) });
  await askFase(ctx, { kind: "lugar_nuevo", companyId: company.id, fase: "tipo", datos: empty, ...(voz ? { voz } : {}) });
}

registerCompanyAction("lugar", (ctx, company, args) => startLugar(ctx, company, String(args.datos ?? "")));
registerPortalCommand("lugar", async (ctx, args) => {
  const raw = ctx.msg.type === "audio" ? normalizeSpoken(args) : args;
  const { query, datos } = await companyAndData(ctx, raw);
  const company = await resolveCompany(ctx, query, "lugar", { datos });
  if (company) await startLugar(ctx, company, datos);
});

registerPendingHandler("lugar_nuevo", async (ctx, step, raw) => {
  const s = step as LugarStep;
  const text = await heardText(ctx, raw);
  if (text === null) return true;
  if (!text) return false;
  // un reporte ("visité…", "llamé…") no es la respuesta: se enruta como siempre
  if (textSignals(text).strongReport) return false;
  const { createdAt: _c, ...base } = s;
  const company = await ctx.store.getCompany(s.companyId);
  if (!company) {
    await clearPending(ctx.store, ctx.from);
    await ctx.reply("Esa empresa ya no está en el portal.");
    return true;
  }
  if (s.fase === "elegir") {
    const n = /^(?:(?:la|el|opcion|opción)\s*)?(\d{1,2})\.?$/i.exec(text);
    const ops = s.opciones ?? [];
    if (n) {
      const o = ops[Number(n[1]) - 1];
      if (!o) {
        await ctx.reply(`Responde con un número del 1 al ${ops.length}, o *cancelar*.`);
        return true;
      }
      if (o.escribir) return askFase(ctx, { ...base, fase: "tipo" }).then(() => true);
      const r = await lugarDesdeSunat(ctx.store, ctx.user, company.id, o.fiscal ? { fiscal: true } : { localId: o.localId! });
      if (!r.ok) {
        await clearPending(ctx.store, ctx.from);
        await ctx.reply(r.error);
        return true;
      }
      await askCentro(ctx, r.value, `✔ Lugar guardado: ${lugarLine(r.value)}.`, !!s.voz);
      return true;
    }
    if (/^(?:escribir|otra|otra\s+direcci[oó]n|escribir\s+otra\s+direcci[oó]n)[.!]*$/i.test(text)) return askFase(ctx, { ...base, fase: "tipo" }).then(() => true);
    if (/^(?:fiscal|domicilio\s+fiscal)[.!]*$/i.test(text) && ops.some((o) => o.fiscal)) {
      const r = await lugarDesdeSunat(ctx.store, ctx.user, company.id, { fiscal: true });
      if (r.ok) await askCentro(ctx, r.value, `✔ Lugar guardado: ${lugarLine(r.value)}.`, !!s.voz);
      else {
        await clearPending(ctx.store, ctx.from);
        await ctx.reply(r.error);
      }
      return true;
    }
  }
  let d = { ...s.datos };
  let linea = !!s.linea;
  if (s.fase === "tipo") {
    const n = /^(\d)\.?$/.exec(text);
    const t = n ? (TIPOS_LUGAR[Number(n[1]) - 1] ?? null) : tipoLugarDe(text);
    if (t) d.tipo = t;
    else {
      const m = mergeLinea(d, text);
      // corrida T: el "no entendí" con salida lo dice routePortal (bot/no-entendi.ts)
      if (!m.datos.tipo && m.partes === 0) return false;
      d = m.datos;
      linea = m.partes >= 2;
    }
  } else if (s.fase === "direccion" || s.fase === "elegir") {
    const m = mergeLinea(d, text);
    d = m.datos;
    if (!d.direccion && !d.distrito) d.direccion = text;
    linea = m.partes >= 2;
  } else if (s.fase === "distrito") {
    if (!SKIP_RE.test(text)) d.distrito = text.replace(/^(?:en\s+)?(?:el\s+)?distrito\s+de\s+/i, "").replace(/^en\s+/i, "").trim();
  } else if (s.fase === "referencia") {
    if (!SKIP_RE.test(text)) d.referencia = text;
  }
  const next: LugarData = { ...base, datos: d, linea };
  const f = nextFase(d, linea, s.fase === "elegir" ? null : s.fase);
  if (!f) await saveLugar(ctx, next);
  else await askFase(ctx, { ...next, fase: f });
  return true;
});

registerPendingHandler("lugar_centro", async (ctx, step, raw) => {
  const s = step as LugarCentroStep;
  const text = await heardText(ctx, raw);
  if (text === null) return true;
  const yes = isConfirmation(text) || /^s[ií],?\s+(?:es\s+)?(?:el\s+)?centro/i.test(text) || /^es\s+el\s+centro/i.test(text);
  const no = !yes && (isRejection(text) || /^no,?\s+(?:es|no\s+es)?/i.test(text));
  if (!yes && !no) return false;
  await clearPending(ctx.store, ctx.from);
  const place = await ctx.store.getPlace(s.placeId);
  if (!place) {
    await ctx.reply("Ese lugar ya no está.");
    return true;
  }
  if (no) {
    await ctx.reply(`Listo: queda como ${LUGAR_LABEL[place.tipo].toLowerCase()}, sin ser centro de compra.`);
    return true;
  }
  const canal = s.voz ? "voz" : "whatsapp";
  const lugares = await ctx.store.listPlaces(place.companyId);
  const principal = lugares.find((p) => p.centroPrincipal && p.id !== place.id);
  if (principal) {
    const r = await editarLugar(ctx.store, ctx.user, place.id, { esCentro: true });
    await ctx.reply(r.ok ? `✔ Queda como centro de compra. El principal sigue siendo: ${lugarLine(principal)} (cámbialo en la ficha del portal).` : r.error);
    return true;
  }
  const r = await marcarCentroPrincipal(ctx.store, ctx.user, place.id, canal);
  if (!r.ok) {
    await ctx.reply(r.error);
    return true;
  }
  const url = lugarMapsUrl(r.value);
  await ctx.reply(`✔ *Centro de compra principal*: ${lugarLine(r.value)}.${url ? `\nCómo llegar: ${url}` : ""}`);
  return true;
});

// ── decisor ──

export interface DecisorStep extends PendingStep {
  kind: "decisor_elegir" | "decisor_nuevo";
  companyId: number;
  ids?: number[];
}

/** "Juan Pérez, gerente general, 987654321" -> nombre, cargo, celular. */
export function parsePersonaLinea(text: string): { nombre: string; cargo: string | null; telefono: string | null } {
  const telefono = detectTelefono(text);
  const parts = text
    .split(/\s*,\s*/)
    .map((p) => p.trim())
    .filter((p) => p && !/^(?:\+?51\s*)?9(?:[\s.-]?\d){8}$/.test(p) && !/^(?:cel(?:ular)?|tel(?:[eé]fono)?|n[uú]mero)\b/i.test(p));
  const nombre = (parts.shift() ?? "").replace(/^(?:es\s+|el\s+se[ñn]or\s+|la\s+se[ñn]ora\s+|se\s+llama\s+)/i, "").trim();
  const cargo = parts.length ? parts[0] : null;
  return { nombre, cargo: cargo ? cargo[0].toUpperCase() + cargo.slice(1) : null, telefono };
}

async function createDecisor(ctx: PortalContext, company: Company, text: string): Promise<void> {
  const p = parsePersonaLinea(text);
  if (!p.nombre) {
    await ctx.reply("Escríbeme el nombre (y si puedes, el cargo y el celular): *Juan Pérez, gerente general, 987654321*.");
    return;
  }
  const papeles = [...new Set(["decide" as const, ...detectPapeles(p.cargo)])];
  const input = { nombre: p.nombre, cargo: p.cargo, telefono: p.telefono, papeles, decisorPrincipal: true };
  const r = await guardarPersona(ctx.store, ctx.user, { companyId: company.id, ...input }, ctx.msg.type === "audio" ? "voz" : "whatsapp");
  await clearPending(ctx.store, ctx.from);
  if (!r.ok && r.duda) return preguntarMismaPersona(ctx, company.id, input, r.duda, ctx.msg.type === "audio");
  await ctx.reply(r.ok ? `✔ *${r.value.nombre}* queda como decisor principal de *${shortName(company.razonSocial)}*${r.fusionado ? " (ya estaba: la actualicé)" : ""}.` : r.error);
}

async function startDecisor(ctx: PortalContext, company: Company, datos: string): Promise<void> {
  const v = await cargarCentro(ctx.store, ctx.user, company.id);
  if (!v) {
    await ctx.reply(NO_VER_CENTRO);
    return;
  }
  if (!canEditCentro(ctx.user, company)) {
    await ctx.reply(NO_EDITAR);
    return;
  }
  const name = shortName(company.razonSocial);
  if (datos.trim()) {
    const p = parsePersonaLinea(datos);
    // el mismo nombre: esa persona; uno solo parecido ("Carlos" / "Carlos Quispe") lo pregunta guardarPersona (¿Es la misma?)
    const hit = v.personas.find((x) => nombrePalabras(x.nombre).join(" ") === nombrePalabras(p.nombre).join(" "));
    if (hit) {
      const r = await marcarDecisor(ctx.store, ctx.user, company.id, hit.id, ctx.msg.type === "audio" ? "voz" : "whatsapp");
      await ctx.reply(r.ok ? `✔ *${r.value.nombre}* queda como decisor principal de *${name}*.` : r.error);
      return;
    }
    await createDecisor(ctx, company, datos);
    return;
  }
  if (!v.personas.length) {
    const step: Omit<DecisorStep, "createdAt"> = { kind: "decisor_nuevo", companyId: company.id };
    await setPending(ctx.store, ctx.from, step, ctx.now);
    await ctx.reply(`¿Quién decide la compra de llantas en *${name}*? Escríbeme nombre, cargo y celular (p. ej. *Juan Pérez, gerente general, 987654321*).`);
    return;
  }
  const personas = v.personas.slice(0, 9);
  const step: Omit<DecisorStep, "createdAt"> = { kind: "decisor_elegir", companyId: company.id, ids: personas.map((p) => p.id) };
  await setPending(ctx.store, ctx.from, step, ctx.now);
  const rows = [...personas.map((p, i) => ({ id: String(i + 1), title: clip(p.nombre, 24), description: clip([p.cargo, ...(p.papeles ?? []).map((x) => PAPEL_LABEL[x])].filter(Boolean).join(" · ") || "sin cargo", 72) })), { id: "otra", title: "Otra persona" }];
  const body = `¿Quién es el *decisor principal* de *${name}*? Responde con el número:\n${personas.map((p, i) => `*${i + 1}.* ${p.nombre}${p.cargo ? ` — ${p.cargo}` : ""}${p.decisorPrincipal ? " _(ahora)_" : ""}`).join("\n")}\n_O escribe *otra* (o directamente el nombre, cargo y celular) si es otra persona._`;
  await replyList(ctx, body, "Elegir decisor", rows, { fallback: body });
}

registerCompanyAction("decisor", (ctx, company, args) => startDecisor(ctx, company, String(args.datos ?? "")));
registerPortalCommand("decisor", async (ctx, args) => {
  const { query, datos } = await companyAndData(ctx, args);
  const company = await resolveCompany(ctx, query, "decisor", { datos });
  if (company) await startDecisor(ctx, company, datos);
});

registerPendingHandler("decisor_elegir", async (ctx, step, raw) => {
  const s = step as DecisorStep;
  const text = await heardText(ctx, raw);
  if (text === null) return true;
  if (!text || textSignals(text).strongReport) return false;
  const company = await ctx.store.getCompany(s.companyId);
  if (!company) return false;
  // corrida T: "el que manda", "no sé" no son un nombre: no se guarda una persona con eso
  if (!/^\d{1,2}\.?$/.test(text.trim()) && !/^(?:otra|otro|nueva|nuevo)/i.test(text.trim()) && !pareceNombre(text)) return false;
  if (/^(?:otra(?:\s+persona)?|otro|nueva|nuevo)[.!]*$/i.test(text)) {
    const next: Omit<DecisorStep, "createdAt"> = { kind: "decisor_nuevo", companyId: s.companyId };
    await setPending(ctx.store, ctx.from, next, ctx.now);
    await ctx.reply("Escríbeme nombre, cargo y celular del decisor (p. ej. *Juan Pérez, gerente general, 987654321*).");
    return true;
  }
  const n = /^(?:(?:la|el|opcion|opción)\s*)?(\d{1,2})\.?$/i.exec(text);
  if (n) {
    const id = (s.ids ?? [])[Number(n[1]) - 1];
    if (!id) {
      await ctx.reply(`Responde con un número del 1 al ${(s.ids ?? []).length}, u *otra*.`);
      return true;
    }
    await clearPending(ctx.store, ctx.from);
    const r = await marcarDecisor(ctx.store, ctx.user, s.companyId, id, ctx.msg.type === "audio" ? "voz" : "whatsapp");
    await ctx.reply(r.ok ? `✔ *${r.value.nombre}* queda como decisor principal de *${shortName(company.razonSocial)}*.` : r.error);
    return true;
  }
  // un nombre: el de la lista si coincide; si no, una persona nueva
  await startDecisor(ctx, company, text);
  return true;
});

registerPendingHandler("decisor_nuevo", async (ctx, step, raw) => {
  const s = step as DecisorStep;
  const text = await heardText(ctx, raw);
  if (text === null) return true;
  if (!text || textSignals(text).strongReport || textSignals(text).strongQuote || !pareceNombre(text)) return false;
  const company = await ctx.store.getCompany(s.companyId);
  if (!company) return false;
  await createDecisor(ctx, company, text);
  return true;
});

// ── tipo de cliente (2b) ──

/** "vizacon revendedor" -> empresa "vizacon" y tipo; el tipo va al final (una a tres palabras: "taller o insumos"). */
export function splitTipo(args: string): { query: string; tipo: TipoCliente | null } {
  const words = cleanArgs(args.replace(/^(?:de\s+cliente)\s+/i, "")).split(/\s+/).filter(Boolean);
  for (let n = Math.min(3, words.length - 1); n >= 1; n--) {
    const t = parseTipoCliente(words.slice(-n).join(" "));
    if (t) return { query: words.slice(0, -n).join(" ").replace(/\s+(?:es|como|a)$/i, ""), tipo: t };
  }
  return { query: words.join(" "), tipo: null };
}

async function setTipo(ctx: PortalContext, company: Company, tipo: TipoCliente): Promise<void> {
  const r = await confirmarTipoCliente(ctx.store, ctx.user, company.id, tipo, ctx.msg.type === "audio" ? "voz" : "whatsapp");
  if (!r.ok) {
    await ctx.reply(r.error);
    return;
  }
  const extra = tipo === "revendedor" ? " Su sondeo es el corto de revendedor (marcas que mueve, volumen mensual y zona)." : !["flota", "sin_clasificar"].includes(tipo) ? " No entra por defecto en Match Venta ni en *mejores* (se ve con el filtro)." : "";
  await ctx.reply(`✔ *${shortName(company.razonSocial)}* queda como *${TIPO_CLIENTE_LABEL[tipo]}*.${extra}`);
}

async function showTipo(ctx: PortalContext, company: Company): Promise<void> {
  const ventas = (await ctx.store.salesByClient().catch(() => [])).find((v) => v.ruc === company.ruc) ?? null;
  const info = tipoCliente(company, ventas, { leasingRucs: loadSalesSettings().leasingRucs });
  const head = `*${shortName(company.razonSocial)}*: ${info.label}${info.sugerido ? ` _(sugerido${info.motivo ? `: ${info.motivo}` : ""})_` : ""}.`;
  if (!canEditTipoCliente(ctx.user, company)) {
    await ctx.reply(`${head}\nSolo su vendedor (o el supervisor) puede cambiarlo.`);
    return;
  }
  const body = `${head}\n¿Qué tipo es? Responde *tipo ${shortName(company.razonSocial).toLowerCase()} revendedor* (flota, revendedor, leasing, taller, ocasional) o elige:`;
  await replyList(
    ctx,
    body,
    "Tipo de cliente",
    TIPOS_CLIENTE.map((t) => ({ id: `tipo ${company.ruc} ${TIPO_CLIENTE_LABEL[t].toLowerCase()}`, title: TIPO_CLIENTE_LABEL[t] })),
    { fallback: body },
  );
}

registerCompanyAction("tipo_cliente", async (ctx, company, args) => {
  const tipo = parseTipoCliente(String(args.tipo ?? ""));
  if (tipo) await setTipo(ctx, company, tipo);
  else await showTipo(ctx, company);
});
registerPortalCommand("tipo_cliente", async (ctx, args) => {
  const { query, tipo } = splitTipo(args);
  if (!query) {
    await ctx.reply("Escríbelo así: *tipo VIZACON revendedor* (flota, revendedor, leasing, taller, ocasional o sin clasificar).");
    return;
  }
  const company = await resolveCompany(ctx, query, "tipo_cliente", { tipo });
  if (!company) return;
  if (tipo) await setTipo(ctx, company, tipo);
  else await showTipo(ctx, company);
});

// ── ubicación de WhatsApp ──

export interface UbicacionStep extends PendingStep {
  kind: "ubicacion_empresa";
  lat: number;
  lng: number;
  nombre: string | null;
  direccion: string | null;
}

type Ubicacion = { latitude: number; longitude: number; name?: string; address?: string };

async function saveUbicacion(ctx: PortalContext, company: Company, loc: Ubicacion): Promise<void> {
  if (!canEditCentro(ctx.user, company)) {
    await ctx.reply(NO_EDITAR);
    return;
  }
  // "Patio Lurín", "Taller Zeta": el tipo por la primera palabra del nombre del lugar
  const tipo = tipoLugarDe(loc.name ?? "") ?? tipoLugarDe((loc.name ?? "").split(/\s+/)[0]) ?? "otro";
  const r = await agregarLugar(ctx.store, ctx.user, { companyId: company.id, tipo, nombre: loc.name ?? null, direccion: loc.address ?? null, lat: loc.latitude, lng: loc.longitude, origen: "whatsapp" }, "whatsapp");
  if (!r.ok) {
    await ctx.reply(r.error);
    return;
  }
  await rememberCompany(ctx.store, ctx.from, company.id, ctx.now);
  const where = [loc.name, loc.address].filter(Boolean).join(" — ");
  await askCentro(ctx, r.value, `📍 Guardé tu ubicación como lugar de *${shortName(company.razonSocial)}*${where ? `: ${where}` : ""}.`);
}

/**
 * Ubicación compartida en el chat. A qué empresa va: la del paso en curso (`lugar`, un reporte con su resumen) o la nombrada
 * en la conversación reciente; si no hay, se pregunta (y la respuesta la guarda).
 */
export async function handleLocation(ctx: PortalContext, loc: Ubicacion): Promise<void> {
  const conv = await ctx.store.getPortalConversation(ctx.from);
  const pending = pendingOf(conv, ctx.now);
  if (pending?.kind === "report_draft" && (pending as ReportDraftStep).draft?.companyId) {
    // con un reporte esperando el *sí*: la ubicación va con el lugar del reporte (se guarda al confirmar)
    const s = pending as ReportDraftStep;
    const draft: ReportDraft = { ...s.draft!, ubicacion: { lat: loc.latitude, lng: loc.longitude, nombre: loc.name ?? null, direccion: loc.address ?? null } };
    await setPending(ctx.store, ctx.from, { ...s, draft, createdAt: undefined } as Omit<ReportDraftStep, "createdAt">, ctx.now);
    await ctx.reply(`📍 Ubicación agregada al ${draft.lugar ? "lugar" : "reporte (se guarda como un lugar de la empresa)"}. Responde *sí* para guardar el reporte, o corrige.`);
    return;
  }
  if (pending?.kind === "report_draft") {
    // el reporte todavía no sabe de qué empresa es: primero eso (la ubicación no se pierde: se vuelve a compartir)
    await ctx.reply("📍 Primero dime de qué empresa es el reporte; después vuelve a compartir la ubicación.");
    return;
  }
  const companyId = pending && typeof pending.companyId === "number" && (pending.kind === "lugar_nuevo" || pending.kind === "lugar_centro") ? (pending.companyId as number) : recentCompanyOf(conv, ctx.now);
  const company = companyId !== null ? await ctx.store.getCompany(companyId) : null;
  if (company) {
    if (pending?.kind === "lugar_nuevo") await clearPending(ctx.store, ctx.from);
    await saveUbicacion(ctx, company, loc);
    return;
  }
  const step: Omit<UbicacionStep, "createdAt"> = { kind: "ubicacion_empresa", lat: loc.latitude, lng: loc.longitude, nombre: loc.name ?? null, direccion: loc.address ?? null };
  await setPending(ctx.store, ctx.from, step, ctx.now);
  await ctx.reply("📍 Recibí tu ubicación. ¿De qué empresa es este lugar? Escribe el nombre o el RUC.");
}

const locOf = (s: UbicacionStep): Ubicacion => ({ latitude: s.lat, longitude: s.lng, ...(s.nombre ? { name: s.nombre } : {}), ...(s.direccion ? { address: s.direccion } : {}) });

registerCompanyAction("ubicacion", async (ctx, company, args) => {
  const s = args as unknown as UbicacionStep;
  if (typeof s.lat === "number" && typeof s.lng === "number") await saveUbicacion(ctx, company, locOf(s));
});

registerPendingHandler("ubicacion_empresa", async (ctx, step, raw) => {
  const s = step as UbicacionStep;
  const text = await heardText(ctx, raw);
  if (text === null) return true;
  // una respuesta corta (el nombre o el RUC); otra cosa sigue su camino
  if (!text || esNoRespuesta(text) || text.split(/\s+/).length > 6 || textSignals(text).strongQuote || textSignals(text).strongReport) return false;
  const { createdAt: _c, ...rest } = s;
  const company = await resolveCompany(ctx, cleanArgs(text), "ubicacion", rest as unknown as Record<string, unknown>);
  if (company) await saveUbicacion(ctx, company, locOf(s));
  return true;
});

// ── corrida T: todo paso con preguntas pendientes se puede dejar en pausa y retomar con lo ya respondido ──

const nombreDe = async (ctx: { store: PortalContext["store"] }, id: number) => {
  const c = await ctx.store.getCompany(id).catch(() => null);
  return c ? shortName(c.razonSocial) : "la empresa";
};
const FASE_FALTA: Record<string, string> = { elegir: "falta elegir el lugar", tipo: "falta el tipo de lugar", direccion: "falta la dirección", distrito: "falta el distrito", referencia: "falta la referencia" };

registerPausable("lugar_nuevo", {
  async describe(ctx, step) {
    const s = step as LugarStep;
    return { companyId: s.companyId, label: `lugar nuevo de ${await nombreDe(ctx, s.companyId)}`, missing: FASE_FALTA[s.fase] ?? "faltan datos" };
  },
  async resume(ctx, step, prefix) {
    const { createdAt: _c, ...rest } = step as LugarStep;
    await askFase(ctx, rest as LugarData, prefix);
  },
  ayuda(_ctx, step) {
    const s = step as LugarStep;
    if (s.fase === "tipo") return { esperaba: "el tipo de lugar", ejemplo: "patio", opciones: TIPO_ROWS.map((r) => ({ id: r.id, title: r.title })) };
    if (s.fase === "elegir") return { esperaba: "el número del lugar", ejemplo: "1", opciones: (s.opciones ?? []).map((o, i) => ({ id: String(i + 1), title: clip(o.escribir ? "Escribir otra" : o.fiscal ? "Domicilio fiscal" : `Local anexo ${i + 1}`, 20) })) };
    if (s.fase === "direccion") return { esperaba: "la dirección", ejemplo: "Av. Nicolás Ayllón 2480, Ate" };
    return { esperaba: s.fase === "distrito" ? "el distrito" : "una referencia para llegar", ejemplo: s.fase === "distrito" ? "Ate" : "portón azul frente al grifo", opciones: [{ id: "saltar", title: "Saltar" }] };
  },
});

registerPausable("lugar_centro", {
  async describe(ctx, step) {
    const s = step as LugarCentroStep;
    return { companyId: s.companyId, label: `lugar de ${await nombreDe(ctx, s.companyId)}`, missing: "falta decir si es el centro de compra" };
  },
  async resume(ctx, step, prefix) {
    const s = step as LugarCentroStep;
    const place = await ctx.store.getPlace(s.placeId);
    if (!place) {
      await clearPending(ctx.store, ctx.from);
      await ctx.reply("Ese lugar ya no está.");
      return;
    }
    await askCentro(ctx, place, prefix || `📍 ${lugarLine(place)}`, !!s.voz);
  },
  ayuda: () => ({ esperaba: "*sí* o *no*", ejemplo: "sí", opciones: CENTRO_BUTTONS }),
});

const decisorPausable = {
  async describe(ctx: DropContext, step: PendingStep) {
    const s = step as DecisorStep;
    return { companyId: s.companyId, label: `decisor de ${await nombreDe(ctx, s.companyId)}`, missing: s.kind === "decisor_elegir" ? "falta elegir quién decide" : "falta el nombre del decisor" };
  },
  async resume(ctx: PortalContext, step: PendingStep, prefix: string) {
    const s = step as DecisorStep;
    const company = await ctx.store.getCompany(s.companyId);
    if (!company) return;
    if (prefix) await ctx.reply(prefix);
    await startDecisor(ctx, company, "");
  },
  ayuda(_ctx: DropContext, step: PendingStep) {
    const s = step as DecisorStep;
    return s.kind === "decisor_elegir"
      ? { esperaba: "el número de la persona, *otra* o su nombre", ejemplo: "1", opciones: [...(s.ids ?? []).slice(0, 7).map((_id, i) => ({ id: String(i + 1), title: `Persona ${i + 1}` })), { id: "otra", title: "Otra persona" }] }
      : { esperaba: "el nombre del decisor (con cargo y celular si puedes)", ejemplo: "Juan Pérez, gerente general, 987654321" };
  },
};
registerPausable("decisor_elegir", decisorPausable);
registerPausable("decisor_nuevo", decisorPausable);

registerPausable("ubicacion_empresa", {
  async describe() {
    return { companyId: null, label: "la ubicación que compartiste", missing: "falta de qué empresa es" };
  },
  async resume(ctx, step, prefix) {
    const { createdAt: _c, ...rest } = step as UbicacionStep;
    await setPending(ctx.store, ctx.from, rest, ctx.now);
    await ctx.reply(`${prefix ? `${prefix}\n` : ""}📍 ¿De qué empresa es el lugar que compartiste? Escribe el nombre o el RUC.`);
  },
  ayuda: () => ({ esperaba: "el nombre o el RUC de la empresa", ejemplo: "ZBUSS" }),
});
