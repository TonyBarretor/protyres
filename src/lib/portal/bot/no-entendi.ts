/**
 * Corrida T (2b) — nunca un callejón sin salida. El único lugar donde el bot dice "no entendí" (con o sin paso pendiente):
 *
 *  1. Primero el intérprete con modelo (bot/interprete, parte C): si resuelve el mensaje, ya respondió.
 *  2. Con un paso pendiente: "No entendí «…». Esperaba <qué>. Por ejemplo: _<ejemplo>_." con los botones *Repetir la
 *     pregunta*, *Dejar en pausa* y *Cancelar*. El paso sigue pendiente con lo ya respondido (cuenta los intentos fallidos
 *     seguidos en `fallos`). Al segundo intento fallido seguido ya no se repite el texto: se ofrecen las respuestas válidas
 *     del paso (Pausable.ayuda().opciones) como botones o lista, más *Dejar en pausa* y *Cancelar*.
 *  3. Sin paso pendiente (un texto sin señales de pedido ni de reporte, que el cotizador contestaría con "No encontré
 *     ninguna medida"): qué puede hacer el bot, con ejemplos y los botones *¿En qué estábamos?*, *Mi agenda*, *Ayuda*.
 *
 * *Repetir la pregunta* / *Dejar en pausa* los atiende routePortal con atenderAccion (también escritos: "repite", "pausa").
 */
import type { ListRow, ReplyButton } from "../../whatsapp/interactive";
import { fold } from "../../tyre/brands";
import type { PortalConversation } from "../store/types";
import { ultimaEmpresa } from "./contexto";
import { interpretarNoEntendido } from "./interprete";
import { pauseButtons, pauseStep } from "./pause";
import { getPausable, replyButtons, replyList, type DropContext, type PortalContext, type StepHelp } from "./registry";
import { clearPending, setPending, type PendingStep } from "./state";

export const NO_ENTENDI_BUTTONS: ReplyButton[] = [
  { id: "repetir la pregunta", title: "Repetir la pregunta" },
  { id: "dejar en pausa", title: "Dejar en pausa" },
  { id: "cancelar", title: "Cancelar" },
];

/** Sin paso pendiente: a dónde ir. */
export const SIN_PASO_BUTTONS: ReplyButton[] = [
  { id: "en que estabamos", title: "¿En qué estábamos?" },
  { id: "agenda", title: "Mi agenda" },
  { id: "ayuda portal", title: "Ayuda" },
];

export const ESPERA_LINEA = "👍 Aquí estoy. Cuando quieras: *agenda*, *en qué estábamos* o *ayuda portal*.";

export const SIN_PASO_AYUDA =
  "Puedo ayudarte a *cotizar* (_Fenixway 295/80R22.5 x4 para ZBUSS_), *reportar* una visita o llamada (_visité ZBUSS, hablé con Carlos_), *agendar* (_llamar a ZBUSS mañana a las 10_) o ver *en qué estábamos*.";

/** "repetir la pregunta", "repite", "otra vez la pregunta" / "dejar en pausa", "pausa", "déjalo para después". */
export function parseAccionNoEntendi(text: string): "repetir" | "pausa" | null {
  const t = fold(text ?? "");
  if (/^(?:repetir|repite|repiteme|repetir\s+la\s+pregunta|repite\s+la\s+pregunta|repiteme\s+la\s+pregunta|cual\s+era\s+la\s+pregunta|que\s+me\s+preguntaste)$/.test(t)) return "repetir";
  if (/^(?:dejar\s+en\s+pausa|dejalo\s+en\s+pausa|dejala\s+en\s+pausa|en\s+pausa|pausa|pausar|pausalo|dejalo\s+para\s+despues|despues\s+sigo|luego\s+sigo|lo\s+veo\s+despues)$/.test(t)) return "pausa";
  return null;
}

/**
 * Una "no respuesta": el vendedor no sabe o lo deja para después ("no sé", "ni idea", "luego te digo", "mmm", "espera").
 * No se guarda como dato ni se busca como empresa: es un "no entendí" con salida (o *saltar* donde existe).
 */
export function esNoRespuesta(text: string): boolean {
  const t = fold(text ?? "")
    .replace(/^(?:(?:la\s+verdad|uy|uhm*|hm+|eh+|mmm*|bueno|pues|ahorita|oye)[\s,]*)+/, "")
    // corrida T: "déjame ver un ratito", "espera un momento": la cola de tiempo no cambia que sea una espera
    .replace(/\s+(?:un\s+)?(?:rato|ratito|momento|momentito|toque|segundo)$/, "")
    .trim();
  if (!t) return /\S/.test(text ?? "");
  return /^(?:no\s+(?:se|lo\s+se|sabria|recuerdo|me\s+acuerdo|tengo\s+idea|estoy\s+seguro)(?:\s+(?:cual|cuando|quien|que|como|donde|bien|todavia|aun))?|ni\s+idea(?:\s+(?:de\s+)?(?:eso|cual|del?\s+\S+))?|quien\s+sabe|luego\s+te\s+(?:digo|aviso|confirmo)|despues\s+te\s+(?:digo|aviso|confirmo)|despues|luego|mas\s+tarde|espera(?:\s+un\s+(?:rato|momento|ratito|toque))?|un\s+(?:rato|momento|ratito|toque)|dejame\s+(?:ver|revisar|averiguar|confirmar)|tengo\s+que\s+(?:ver|revisar|averiguar|preguntar)|todavia\s+no(?:\s+se)?|aun\s+no(?:\s+se)?|ya\s+te\s+digo|cuando\s+(?:pueda|tenga\s+tiempo)(?:\s+\S+)?)$/.test(t);
}

/**
 * ¿Parece el nombre de una persona? ("Juan Pérez, gerente general, 987654321" sí; "el que manda", "no sé", "ese" no).
 * Empieza con una palabra que no es artículo, pronombre ni muletilla.
 */
export function pareceNombre(text: string): boolean {
  const first = fold((text ?? "").split(",")[0]).trim();
  if (!first || esNoRespuesta(first)) return false;
  const words = first.split(" ").filter(Boolean);
  if (words.length > 5) return false;
  return !/^(?:el|la|los|las|lo|ese|esa|esos|esas|este|esta|aquel|aquella|que|quien|no|ni|un|una|unos|mi|su|sus|tu|yo|el\s+que|creo|tal|cualquiera|alguien|nadie|todos|ninguno|otro|otra)$/.test(words[0]) && /[a-zñ]/.test(first);
}

const clip = (s: string, max = 60) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

/** Lo que espera el paso: su `ayuda` o, si no la tiene, lo que falta según su recordatorio de pausa. */
export async function ayudaDe(dctx: DropContext, step: PendingStep): Promise<StepHelp> {
  const pz = getPausable(step.kind);
  try {
    const h = pz?.ayuda ? await pz.ayuda(dctx, step) : null;
    if (h) return h;
    const info = pz ? await pz.describe(dctx, step) : null;
    if (info) return { esperaba: info.missing.replace(/^faltan?\s+/i, "") };
  } catch (err) {
    dctx.log(`portal: no pude armar la ayuda del paso ${step.kind}: ${(err as Error).message}`);
  }
  return { esperaba: "la respuesta a mi pregunta" };
}

/** El paso sin la cuenta de intentos (para volver a preguntarlo o pausarlo limpio). */
export function sinFallos(step: PendingStep): PendingStep {
  const { fallos: _f, ...rest } = step;
  return rest as PendingStep;
}

/**
 * "No entendí" del bot. `step` = el paso pendiente que no entendió la respuesta (null = sin paso). Devuelve el intento
 * (1, 2, …). Nunca deja al vendedor sin salida.
 */
export async function noEntendi(ctx: PortalContext, step: PendingStep | null, text: string, conv: PortalConversation | null = null): Promise<number> {
  const intento = step ? (Number(step.fallos) || 0) + 1 : 1;
  if (step) {
    try {
      // el paso sigue pendiente con lo ya respondido; solo suma el intento fallido
      await setPending(ctx.store, ctx.from, { ...step, fallos: intento }, ctx.now);
    } catch (err) {
      ctx.log(`portal: no pude contar el intento fallido: ${(err as Error).message}`);
    }
  }
  const ultima = await ultimaEmpresa(ctx.store, conv ?? (await ctx.store.getPortalConversation(ctx.from).catch(() => null)), ctx.now).catch(() => ({ company: null, duda: [] }));
  // sin paso, una espera ("déjame ver un ratito", "no sé"): una línea, sin intérprete (ni modelo) ni sugerencias
  if (!step && esNoRespuesta(text)) {
    await ctx.reply(ESPERA_LINEA);
    return intento;
  }
  try {
    const info = { pendiente: step ? sinFallos(step) : null, ultimaEmpresa: ultima.company ? { id: ultima.company.id, razonSocial: ultima.company.razonSocial } : null, intento };
    if (await interpretarNoEntendido(ctx, text, info)) return intento;
  } catch (err) {
    ctx.log(`portal: el intérprete falló: ${(err as Error).message}`);
  }
  const heard = clip(text);
  if (!step) {
    const body = `No entendí «${heard}». ${SIN_PASO_AYUDA}`;
    await replyButtons(ctx, body, SIN_PASO_BUTTONS, { fallback: `${body}\nEscribe *en qué estábamos*, *agenda* o *ayuda portal*.` });
    return intento;
  }
  const help = await ayudaDe(ctx, step);
  const ej = help.ejemplo ? ` Por ejemplo: _${help.ejemplo}_.` : "";
  if (intento >= 2 && help.opciones?.length) {
    const body = `Sigo sin entender «${heard}». Esperaba ${help.esperaba}: elige una opción.`;
    const fallback = `${body}\n${help.opciones.map((o, i) => `*${i + 1}.* ${o.title}`).join("\n")}\nO escribe *pausa* o *cancelar*.`;
    if (help.opciones.length + 2 <= 3) {
      await replyButtons(ctx, body, [...help.opciones, ...NO_ENTENDI_BUTTONS.slice(1)].slice(0, 3), { fallback });
      return intento;
    }
    const rows: ListRow[] = [...help.opciones.slice(0, 8), ...NO_ENTENDI_BUTTONS.slice(1)].map((o) => ({ id: o.id, title: o.title.slice(0, 24) }));
    await replyList(ctx, body, "Opciones", rows, { fallback });
    return intento;
  }
  const body = intento >= 2 ? `Sigo sin entender «${heard}». Necesito ${help.esperaba}.${ej || " Escríbelo de otra forma."}` : `No entendí «${heard}». Esperaba ${help.esperaba}.${ej}`;
  await replyButtons(ctx, body, NO_ENTENDI_BUTTONS, { fallback: `${body}\nResponde de nuevo, *repetir*, *pausa* o *cancelar*.` });
  return intento;
}

/**
 * *Repetir la pregunta* / *Dejar en pausa* con un paso pendiente. false = `step` no se puede pausar ni repetir (quien
 * llama sigue como siempre).
 */
export async function atenderAccion(ctx: PortalContext, step: PendingStep, accion: "repetir" | "pausa"): Promise<boolean> {
  const pz = getPausable(step.kind);
  if (!pz) return false;
  const clean = sinFallos(step);
  if (accion === "repetir") {
    await pz.resume(ctx, clean, "");
    return true;
  }
  const dctx: DropContext = { store: ctx.store, from: ctx.from, now: ctx.now, log: ctx.log };
  const p = await pauseStep(dctx, clean);
  await clearPending(ctx.store, ctx.from);
  if (!p) return false;
  const body = `⏸ Lo dejé en pausa: ${p.label} (${p.missing}). Cuando quieras, *continuar*.`;
  await replyButtons(ctx, body, pauseButtons(p), { fallback: `${body} O *descartar ${p.ref}*.` });
  return true;
}
