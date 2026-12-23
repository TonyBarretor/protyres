/**
 * Corrida T (parte C, 2c y 2e) — intérprete con modelo de lenguaje como ÚLTIMO recurso (no es un chat libre). El bot lo
 * llama justo antes de responder "no entendí" (con o sin paso pendiente): `interpretarNoEntendido` devuelve true si
 * atendió el mensaje y false si no pudo (entonces el bot sigue con su "no entendí" de siempre).
 *
 * Orden:
 *  0. Lo enseñado: el vocabulario aprendido (`aprende`, o "enseñar" en /portal/datos) aplicado al texto; si así es un
 *     comando del portal, ese comando, sin modelo.
 *  1. Fuera de tema reconocible (guard/off-topic.ts): la línea fija de siempre, sin modelo.
 *  2. El modelo (modelo.ts: structuredCall con salida cerrada), con el catálogo de comandos que el rol puede usar, el paso
 *     en curso, la última empresa mencionada, las empresas asignadas y el resumen de lo pendiente de ESE vendedor (las
 *     tres capas: lo inyecta el bot con setResumenTresCapas). Devuelve UNA de: un comando del catálogo con argumentos, la
 *     respuesta al paso en curso, una aclaración (≤ 3 opciones), fuera de tema, o "no sé". Todo se valida (validar.ts)
 *     contra el catálogo y los datos; lo que no valida se descarta.
 *       - Comando que escribe: "¿Quieres decir: asignarte *ZBUSS*?" *Sí* / *No* (paso interprete_confirmar, pausable).
 *         El que ya confirma solo (agendar) no se pregunta dos veces. Lecturas: directo, diciendo qué entendió en el
 *         mismo primer mensaje ("🤖 Entendí: ver la ficha de *ZBUSS*.").
 *       - Respuesta al paso: se le pasa al manejador del paso, normalizada (él decide si sirve).
 *       - Aclaración: las opciones válidas, numeradas y con botones (paso interprete_elegir): elegir una es confirmarla.
 *     El modelo nunca redacta lo que ve el vendedor: los textos son del catálogo y los datos salen de los comandos.
 *  3. Sin modelo (apagado, sin clave, tiempo límite vencido, tope del día) o sin nada válido: sin paso en curso, los 2-3
 *     comandos más parecidos (sugerencias.ts) con botones; con paso en curso, false (el bot repite su pregunta con
 *     *Repetir* / *Pausa* / *Cancelar*; `sugerenciasPara` sirve para sumar opciones al segundo intento).
 *
 * Cada mensaje no entendido queda en bot_no_entendidos (texto, vendedor, paso, qué se resolvió, si lo confirmó) para la
 * pantalla del administrador en /portal/datos (aprender.ts).
 */
import { OFF_TOPIC_REPLY, isOffTopic } from "../../../guard/off-topic";
import type { ReplyButton } from "../../../whatsapp/interactive";
import { isConfirmation, isRejection } from "../../report/draft";
import type { Company, NoEntendidoInput } from "../../store/types";
import { applyVocabulary } from "../../voice/vocabulary";
import { mentionedCompanies, shortName } from "../companies";
import { pauseStep, sendPauseReminders } from "../pause";
import { getPausable, getPendingHandler, getPortalCommand, registerPausable, registerPendingHandler, replyButtons, replyList, type DropContext, type PortalContext } from "../registry";
import { parsePortalCommand } from "../router";
import { clearPending, setPending, type PendingStep } from "../state";
import { catalogEntry, catalogFor, type CatalogEntry } from "./catalogo";
import { loadInterpreteConfig, type InterpreteConfig } from "./config";
import { llamarModelo, type ContextoModelo, type SalidaModelo } from "./modelo";
import { pareceTranscripcion } from "./aprender";
import { sugerir } from "./sugerencias";
import { validarComando, validarRespuesta, type ComandoValido, type ValidarCtx } from "./validar";

export interface InterpreteInfo {
  pendiente: PendingStep | null;
  ultimaEmpresa: { id: number; razonSocial: string } | null;
  intento: number;
}

// ── contexto de las tres capas (bot/donde.ts, parte B): inyectado para no depender del orden de los módulos ──

export type ResumenTresCapas = (ctx: PortalContext) => Promise<string>;
let resumenTresCapas: ResumenTresCapas | null = null;

/** El resumen de lo pendiente del vendedor que escribe (resumenTresCapas de bot/donde.ts). null lo quita. */
export function setResumenTresCapas(fn: ResumenTresCapas | null): void {
  resumenTresCapas = fn;
}

// ── textos ──

export const INTERPRETE_CONFIRMAR = "interprete_confirmar";
export const INTERPRETE_ELEGIR = "interprete_elegir";
export const CONFIRM_BUTTONS: ReplyButton[] = [
  { id: "sí", title: "Sí" },
  { id: "no", title: "No" },
];
export const NADA_HECHO = "Listo, no hice nada.";
const entendi = (decir: string) => `🤖 Entendí: ${decir}.`;
const quieresDecir = (decir: string) => `🤖 ¿Quieres decir: ${decir}?`;
const clip = (s: string, max = 80) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

interface ConfirmarStep extends PendingStep {
  kind: typeof INTERPRETE_CONFIRMAR;
  comando: string;
  decir: string;
  companyId: number | null;
  registro: number | null;
  prev: PendingStep | null;
}

interface Opcion {
  comando: string;
  decir: string;
  companyId: number | null;
}

interface ElegirStep extends PendingStep {
  kind: typeof INTERPRETE_ELEGIR;
  opciones: Opcion[];
  registro: number | null;
  prev: PendingStep | null;
}

// ── utilidades ──

/** Registra el no entendido (nunca lanza). */
async function registrar(ctx: PortalContext, input: Omit<NoEntendidoInput, "userId" | "phone" | "at">): Promise<number | null> {
  try {
    const r = await ctx.store.addNoEntendido({ userId: ctx.user.id, phone: ctx.from, at: ctx.now, ...input, texto: input.texto.slice(0, 1000) });
    return r.id;
  } catch (err) {
    ctx.log(`interprete: no pude registrar el no entendido: ${(err as Error).message}`);
    return null;
  }
}

async function confirmar(ctx: PortalContext, id: number | null, ok: boolean): Promise<void> {
  if (id === null) return;
  await ctx.store.setNoEntendidoConfirmado(id, ok).catch((err: Error) => ctx.log(`interprete: no pude guardar la confirmación: ${err.message}`));
}

/**
 * El mismo contexto, pero el PRIMER mensaje que mande lleva delante `prefix` (lo que se entendió): un mensaje menos.
 * `done()` lo manda solo si el comando no respondió nada.
 */
function conPrefijo(ctx: PortalContext, prefix: string): { ctx: PortalContext; done(): Promise<void> } {
  let used = false;
  const first = () => {
    const was = used;
    used = true;
    return !was;
  };
  const wrapped: PortalContext = {
    ...ctx,
    reply: (body) => ctx.reply(first() ? `${prefix}\n\n${body}` : body),
    replyButtons: (body, buttons, opts = {}) => {
      const f = first();
      return replyButtons(ctx, f ? `${prefix}\n\n${body}` : body, buttons, { ...opts, ...(opts.fallback !== undefined && f ? { fallback: `${prefix}\n\n${opts.fallback}` } : {}) });
    },
    replyList: (body, label, rows, opts = {}) => {
      const f = first();
      return replyList(ctx, f ? `${prefix}\n\n${body}` : body, label, rows, { ...opts, ...(opts.fallback !== undefined && f ? { fallback: `${prefix}\n\n${opts.fallback}` } : {}) });
    },
    sendDocument: async (file, name, caption, mime) => {
      if (first()) await ctx.reply(prefix);
      return ctx.sendDocument(file, name, caption, mime);
    },
  };
  return { ctx: wrapped, done: async () => (first() ? ctx.reply(prefix) : undefined) };
}

const dctxOf = (ctx: PortalContext): DropContext => ({ store: ctx.store, from: ctx.from, now: ctx.now, log: ctx.log });

/** Lo que estaba en curso pasa a pausa (si su tipo lo permite) antes de otro comando; devuelve la referencia. */
async function apartar(ctx: PortalContext, step: PendingStep | null): Promise<string | null> {
  if (!step || step.kind === INTERPRETE_CONFIRMAR || step.kind === INTERPRETE_ELEGIR || !getPausable(step.kind)) return null;
  try {
    const p = await pauseStep(dctxOf(ctx), step);
    await clearPending(ctx.store, ctx.from);
    return p?.ref ?? null;
  } catch (err) {
    ctx.log(`interprete: no pude pasar a pausa ${step.kind}: ${(err as Error).message}`);
    return null;
  }
}

/** Corre el comando ya armado (texto del router), con lo que se entendió delante; lo que estaba en curso, a pausa. */
async function correr(ctx: PortalContext, comando: string, decir: string, prev: PendingStep | null): Promise<boolean> {
  const parsed = parsePortalCommand(comando);
  const handler = parsed ? getPortalCommand(parsed.name) : undefined;
  if (!parsed || !handler) return false;
  const ref = await apartar(ctx, prev);
  const p = conPrefijo(ctx, entendi(decir));
  await handler(p.ctx, parsed.args);
  await p.done();
  if (ref) await sendPauseReminders(ctx, ctx.store, ctx.from, [ref], ctx.log);
  return true;
}

/** Un comando válido: lo que escribe se confirma antes con Sí / No; lo demás, directo. */
async function ejecutar(ctx: PortalContext, c: ComandoValido, info: InterpreteInfo, registro: number | null, opts: { preguntar?: boolean } = {}): Promise<boolean> {
  const decir = c.entry.decir(c.args);
  // `preguntar`: el modelo dudaba (aclaración con una sola opción válida): también una lectura se confirma antes
  if ((c.entry.escribe && !c.entry.confirmaSolo) || opts.preguntar) {
    const prev = info.pendiente && info.pendiente.kind !== INTERPRETE_CONFIRMAR && info.pendiente.kind !== INTERPRETE_ELEGIR ? info.pendiente : null;
    const step: Omit<ConfirmarStep, "createdAt"> = { kind: INTERPRETE_CONFIRMAR, comando: c.texto, decir, companyId: c.args.empresa?.id ?? null, registro, prev };
    await setPending(ctx.store, ctx.from, step, ctx.now);
    const body = quieresDecir(decir);
    await replyButtons(ctx, body, CONFIRM_BUTTONS, { fallback: `${body} Responde *sí* o *no*.` });
    return true;
  }
  // lecturas (y lo que confirma solo, como agendar, que pregunta antes de guardar): directo
  return correr(ctx, c.texto, decir, info.pendiente);
}

async function contexto(ctx: PortalContext, info: InterpreteInfo, catalogo: CatalogEntry[], cfg: InterpreteConfig): Promise<ContextoModelo> {
  let paso: string | null = null;
  if (info.pendiente) {
    const pz = getPausable(info.pendiente.kind);
    const d = pz ? await pz.describe(dctxOf(ctx), info.pendiente).catch(() => null) : null;
    paso = d ? `${d.label} (${d.missing})` : info.pendiente.kind;
  }
  const empresas = cfg.maxEmpresas
    ? await ctx.store
        .searchCompanies({ ownerUserId: ctx.user.id, pageSize: cfg.maxEmpresas })
        .then((r) => r.rows.map((c) => shortName(c.razonSocial)))
        .catch(() => [] as string[])
    : [];
  let resumen: string | null = null;
  if (resumenTresCapas && cfg.maxResumen) {
    try {
      const r = (await resumenTresCapas(ctx)).trim();
      resumen = r ? clip(r, cfg.maxResumen) : null;
    } catch (err) {
      ctx.log(`interprete: no pude leer el resumen de lo pendiente: ${(err as Error).message}`);
    }
  }
  return { catalogo, paso, ultimaEmpresa: info.ultimaEmpresa?.razonSocial ?? null, empresas, resumen };
}

async function pedirEleccion(ctx: PortalContext, opciones: ComandoValido[], info: InterpreteInfo, registro: number | null): Promise<boolean> {
  const list: Opcion[] = opciones.slice(0, 3).map((c) => ({ comando: c.texto, decir: c.entry.decir(c.args), companyId: c.args.empresa?.id ?? null }));
  const prev = info.pendiente && info.pendiente.kind !== INTERPRETE_CONFIRMAR && info.pendiente.kind !== INTERPRETE_ELEGIR ? info.pendiente : null;
  const step: Omit<ElegirStep, "createdAt"> = { kind: INTERPRETE_ELEGIR, opciones: list, registro, prev };
  await setPending(ctx.store, ctx.from, step, ctx.now);
  await askElegir(ctx, list, "🤖 No estoy seguro de qué quieres hacer.");
  return true;
}

async function askElegir(ctx: PortalContext, list: Opcion[], head: string): Promise<void> {
  const body = `${head} ¿Cuál es?\n${list.map((o, i) => `*${i + 1}.* ${o.decir}`).join("\n")}`;
  const buttons = list.map((o, i) => ({ id: String(i + 1), title: `${i + 1}. ${optionTitle(o)}`.slice(0, 20) }));
  await replyButtons(ctx, body, buttons, { fallback: `${body}\nResponde con el número, o *no*.` });
}

/** Título corto del botón: la empresa si la hay ("1. ZBUSS"), si no lo entendido. */
function optionTitle(o: Opcion): string {
  const m = /\*([^*]+)\*/.exec(o.decir);
  return (m ? m[1] : o.decir).replace(/\s+/g, " ").trim();
}

/** Aplica la salida del modelo. false = nada válido (se sigue con las sugerencias / el "no entendí"). */
async function aplicar(ctx: PortalContext, text: string, info: InterpreteInfo, salida: SalidaModelo, base: Omit<NoEntendidoInput, "userId" | "phone" | "at" | "resolucion">): Promise<{ handled: boolean; motivo?: string }> {
  const v: ValidarCtx = { store: ctx.store, user: ctx.user, now: ctx.now, original: text, ultimaEmpresa: info.ultimaEmpresa };
  if (salida.tipo === "fuera_de_tema") {
    await registrar(ctx, { ...base, resolucion: "fuera_de_tema" });
    await ctx.reply(OFF_TOPIC_REPLY);
    return { handled: true };
  }
  if (salida.tipo === "respuesta") {
    const pend = info.pendiente;
    const handler = pend ? getPendingHandler(pend.kind) : undefined;
    const r = validarRespuesta(salida.respuesta, text);
    if (!pend || !handler || !r) return { handled: false, motivo: !pend ? "respuesta sin paso en curso" : "respuesta no válida" };
    const p = conPrefijo(ctx, entendi(`tu respuesta «${clip(r)}»`));
    const ok = await handler(p.ctx, pend, r);
    if (!ok) return { handled: false, motivo: `el paso no aceptó la respuesta «${clip(r)}»` };
    await p.done();
    await registrar(ctx, { ...base, resolucion: "respuesta", comando: r });
    return { handled: true };
  }
  if (salida.tipo === "comando" && salida.comando) {
    const val = await validarComando(v, salida.comando);
    if (val.ok) {
      const id = await registrar(ctx, { ...base, resolucion: "comando", comando: val.comando.texto });
      return { handled: await ejecutar(ctx, val.comando, info, id) };
    }
    // la empresa no es una sola: se pregunta entre las parecidas (mismo comando)
    if (val.empresas?.length && val.base) {
      const ops: ComandoValido[] = [];
      for (const e of val.empresas) {
        const o = await validarComando(v, val.base, { empresa: e });
        if (o.ok) ops.push(o.comando);
      }
      if (ops.length >= 2) {
        const id = await registrar(ctx, { ...base, resolucion: "aclaracion", comando: ops.map((o) => o.texto).join(" | "), motivo: val.motivo });
        return { handled: await pedirEleccion(ctx, ops, info, id) };
      }
      if (ops.length === 1) {
        const id = await registrar(ctx, { ...base, resolucion: "comando", comando: ops[0].texto });
        return { handled: await ejecutar(ctx, ops[0], info, id) };
      }
    }
    ctx.log(`interprete: descarté el comando del modelo (${val.motivo})`);
    return { handled: false, motivo: val.motivo };
  }
  if (salida.tipo === "aclaracion") {
    const ops: ComandoValido[] = [];
    const motivos: string[] = [];
    for (const o of salida.opciones ?? []) {
      const val = await validarComando(v, o);
      if (val.ok && !ops.some((x) => x.texto === val.comando.texto)) ops.push(val.comando);
      else if (!val.ok) motivos.push(val.motivo);
    }
    if (ops.length === 1) {
      const id = await registrar(ctx, { ...base, resolucion: "aclaracion", comando: ops[0].texto, motivo: motivos.join("; ") || null });
      return { handled: await ejecutar(ctx, ops[0], info, id, { preguntar: true }) };
    }
    if (ops.length >= 2) {
      const id = await registrar(ctx, { ...base, resolucion: "aclaracion", comando: ops.map((o) => o.texto).join(" | "), motivo: motivos.join("; ") || null });
      return { handled: await pedirEleccion(ctx, ops, info, id) };
    }
    return { handled: false, motivo: motivos.join("; ") || "aclaración sin opciones válidas" };
  }
  return { handled: false, motivo: salida.tipo === "no_se" ? "el modelo no supo" : "salida sin comando" };
}

/** La empresa conocida para las sugerencias: la nombrada en el mensaje o la última mencionada. */
async function empresaConocida(ctx: PortalContext, text: string, info: InterpreteInfo): Promise<Company | null> {
  const named = await mentionedCompanies(ctx.store, text, 8, true).catch(() => [] as Company[]);
  if (named[0]) return named[0];
  return info.ultimaEmpresa ? ctx.store.getCompany(info.ultimaEmpresa.id).catch(() => null) : null;
}

/** Los 2-3 comandos (lecturas) más parecidos al mensaje, como botones (para sumarlos a un "no entendí"). */
export async function sugerenciasPara(ctx: PortalContext, text: string, info: InterpreteInfo, max = 3): Promise<ReplyButton[]> {
  const empresa = await empresaConocida(ctx, text, info);
  return sugerir(text, catalogFor(ctx.user), empresa, max).map((s) => s.button);
}

// ── entrada ──

/**
 * Último recurso antes de "no entendí". true = atendió el mensaje (ya respondió); false = no pudo (el bot sigue con su
 * "no entendí"). Nunca lanza.
 */
export async function interpretarNoEntendido(ctx: PortalContext, text: string, info: InterpreteInfo): Promise<boolean> {
  try {
    return await interpretar(ctx, text, info);
  } catch (err) {
    ctx.log(`interprete: error, sigue el "no entendí": ${(err as Error).message}`);
    return false;
  }
}

async function interpretar(ctx: PortalContext, text: string, info: InterpreteInfo): Promise<boolean> {
  const t = (text ?? "").trim();
  if (!t) return false;
  const voz = ctx.msg?.type === "audio";
  const catalogo = catalogFor(ctx.user);
  const cfg = loadInterpreteConfig();
  const base = { texto: t, voz, paso: info.pendiente?.kind ?? null, intento: info.intento };

  // 0. lo enseñado: el texto con el vocabulario aprendido es un comando del portal
  const learned = await ctx.store.listVocabulary().catch(() => []);
  const bare = (x: string) => x.replace(/^[\s¿¡]+|[\s.!?¡¿]+$/g, "");
  const fixed = learned.length ? bare(applyVocabulary(t, learned, { defaults: false })) : bare(t);
  if (fixed !== bare(t)) {
    const parsed = parsePortalCommand(fixed);
    if (parsed && getPortalCommand(parsed.name)) {
      const entry = catalogEntry(parsed.name);
      if (!entry?.puede || entry.puede(ctx.user)) {
        ctx.log(`interprete: con lo aprendido «${clip(t)}» es «${clip(fixed)}»`);
        const id = await registrar(ctx, { ...base, resolucion: "aprendido", comando: fixed });
        if (entry?.escribe && !entry.confirmaSolo) {
          const prev = info.pendiente && info.pendiente.kind !== INTERPRETE_CONFIRMAR && info.pendiente.kind !== INTERPRETE_ELEGIR ? info.pendiente : null;
          const decir = `*${fixed}*`;
          await setPending(ctx.store, ctx.from, { kind: INTERPRETE_CONFIRMAR, comando: fixed, decir, companyId: null, registro: id, prev }, ctx.now);
          await replyButtons(ctx, quieresDecir(decir), CONFIRM_BUTTONS, { fallback: `${quieresDecir(decir)} Responde *sí* o *no*.` });
          return true;
        }
        return correr(ctx, fixed, `*${fixed}*`, info.pendiente);
      }
    }
  }

  // 1. fuera de tema reconocible: la línea fija, sin modelo
  if (!info.pendiente && isOffTopic(t)) {
    await registrar(ctx, { ...base, resolucion: "fuera_de_tema", motivo: "reglas" });
    await ctx.reply(OFF_TOPIC_REPLY);
    return true;
  }

  // 2. el modelo
  const transcripcion = voz ? await pareceTranscripcion(ctx.store, ctx.user.id, t).catch(() => false) : false;
  const conTx = { ...base, transcripcion };
  const call = await llamarModelo(t, await contexto(ctx, info, catalogo, cfg), cfg);
  let motivo: string;
  if (call.ok) {
    const r = await aplicar(ctx, t, info, call.salida, conTx);
    if (r.handled) return true;
    motivo = r.motivo ?? "nada válido";
  } else {
    motivo = call.detalle ? `${call.motivo}: ${call.detalle}` : call.motivo;
    ctx.log(`interprete: sin modelo (${motivo}), sugerencias por parecido`);
  }

  // 3. sin modelo o nada válido: sin paso en curso, los comandos más parecidos; con paso, el "no entendí" del bot
  if (info.pendiente) {
    await registrar(ctx, { ...conTx, resolucion: "nada", motivo });
    return false;
  }
  const empresa = await empresaConocida(ctx, t, info);
  const sugs = sugerir(t, catalogo, empresa, 3);
  if (!sugs.length) {
    await registrar(ctx, { ...conTx, resolucion: "nada", motivo });
    return false;
  }
  await registrar(ctx, { ...conTx, resolucion: "sugerencias", comando: sugs.map((s) => s.button.id).join(" | "), motivo });
  const body = `No entendí «${clip(t)}». ¿Es alguna de estas? Si no, escribe *ayuda portal* o *en qué estábamos*.`;
  await replyButtons(ctx, body, sugs.map((s) => s.button), { fallback: `${body}\n${sugs.map((s) => `• *${s.button.id}*`).join("\n")}` });
  return true;
}

// ── Sí / No de un comando que escribe, y la elección de una aclaración ──

/** Vuelve a dejar pendiente lo que estaba en curso y repite su pregunta (tras un *No*). */
async function volver(ctx: PortalContext, prev: PendingStep | null, head: string): Promise<void> {
  const pz = prev ? getPausable(prev.kind) : undefined;
  if (prev && pz) {
    const { createdAt: _c, ...rest } = prev;
    await setPending(ctx.store, ctx.from, rest, ctx.now);
    await pz.resume(ctx, { ...rest, createdAt: ctx.now.toISOString() } as PendingStep, head);
    return;
  }
  await ctx.reply(`${head} Escríbeme lo que necesitas (o *ayuda portal*).`);
}

registerPendingHandler(INTERPRETE_CONFIRMAR, async (ctx, step, text) => {
  const s = step as ConfirmarStep;
  if (isConfirmation(text)) {
    await clearPending(ctx.store, ctx.from);
    await confirmar(ctx, s.registro, true);
    const parsed = parsePortalCommand(s.comando);
    const handler = parsed ? getPortalCommand(parsed.name) : undefined;
    if (!parsed || !handler) {
      await ctx.reply("Ya no puedo hacer eso. Escríbemelo de nuevo, por favor.");
      return true;
    }
    const ref = await apartar(ctx, s.prev);
    await handler(ctx, parsed.args);
    if (ref) await sendPauseReminders(ctx, ctx.store, ctx.from, [ref], ctx.log);
    return true;
  }
  if (isRejection(text)) {
    await clearPending(ctx.store, ctx.from);
    await confirmar(ctx, s.registro, false);
    await volver(ctx, s.prev, NADA_HECHO);
    return true;
  }
  return false;
});

registerPausable(INTERPRETE_CONFIRMAR, {
  async describe(_ctx, step) {
    const s = step as ConfirmarStep;
    return { companyId: s.companyId ?? null, label: `confirmar: ${s.decir.replace(/\*/g, "")}`, missing: "falta tu sí o no" };
  },
  async resume(ctx, step, prefix) {
    const s = step as ConfirmarStep;
    const { createdAt: _c, ...rest } = s;
    await setPending(ctx.store, ctx.from, rest, ctx.now);
    const body = `${prefix ? `${prefix}\n\n` : ""}${quieresDecir(s.decir)}`;
    await replyButtons(ctx, body, CONFIRM_BUTTONS, { fallback: `${body} Responde *sí* o *no*.` });
  },
});

/** "2", "la 2", "opción 2", "segunda". */
function eleccion(text: string, n: number): number | null {
  const t = text.trim().toLowerCase().replace(/[.!]+$/, "");
  const ord: Record<string, number> = { primera: 1, primero: 1, segunda: 2, segundo: 2, tercera: 3, tercero: 3 };
  const m = /^(?:(?:la|el|opci[oó]n|n[uú]mero)\s+)?(\d)$/.exec(t);
  const k = m ? Number(m[1]) : (ord[t.replace(/^(?:la|el)\s+/, "")] ?? null);
  return k !== null && k >= 1 && k <= n ? k : null;
}

registerPendingHandler(INTERPRETE_ELEGIR, async (ctx, step, text) => {
  const s = step as ElegirStep;
  const k = eleccion(text, s.opciones.length);
  if (k !== null) {
    const o = s.opciones[k - 1];
    await clearPending(ctx.store, ctx.from);
    // elegir una opción que dice lo que se hará es confirmarla
    await confirmar(ctx, s.registro, true);
    if (!(await correr(ctx, o.comando, o.decir, s.prev))) await ctx.reply("Ya no puedo hacer eso. Escríbemelo de nuevo, por favor.");
    return true;
  }
  if (isRejection(text) || /^(?:ninguna|ninguno|nada)[.!]*$/i.test(text.trim())) {
    await clearPending(ctx.store, ctx.from);
    await confirmar(ctx, s.registro, false);
    await volver(ctx, s.prev, NADA_HECHO);
    return true;
  }
  return false;
});

registerPausable(INTERPRETE_ELEGIR, {
  async describe(_ctx, step) {
    const s = step as ElegirStep;
    return { companyId: s.opciones[0]?.companyId ?? null, label: "elegir qué querías hacer", missing: "falta elegir una opción" };
  },
  async resume(ctx, step, prefix) {
    const s = step as ElegirStep;
    const { createdAt: _c, ...rest } = s;
    await setPending(ctx.store, ctx.from, rest, ctx.now);
    await askElegir(ctx, s.opciones, prefix || "🤖");
  },
});
