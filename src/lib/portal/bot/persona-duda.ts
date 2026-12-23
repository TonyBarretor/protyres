/**
 * Corrida P — "¿Es la misma persona?" en el bot. Al guardar una persona (reporte por voz o escrito, `decisor`, `contacto`)
 * que se parece a otra de la empresa sin ser segura (mismo nombre con otro celular, "Carlos" / "Carlos Quispe"), se
 * pregunta con botones: *Sí, es la misma* la actualiza (suma papeles, cargo más reciente); *No, es otra* la crea aparte.
 */
import { PAPEL_LABEL } from "../centro/avance";
import { guardarPersona, type PersonaInput } from "../centro/service";
import { isConfirmation, isRejection } from "../report/draft";
import type { Contact } from "../store/types";
import { registerPausable, registerPendingHandler, replyButtons, type PortalContext } from "./registry";
import { clearPending, setPending, type PendingStep } from "./state";

export interface PersonaDudaStep extends PendingStep {
  kind: "persona_duda";
  companyId: number;
  candidatoId: number;
  input: Omit<PersonaInput, "companyId" | "mismaPersona" | "contactId">;
  voz?: boolean;
}

export const MISMA_BUTTONS = [
  { id: "sí", title: "Sí, es la misma" },
  { id: "no", title: "No, es otra" },
];

export async function preguntarMismaPersona(ctx: PortalContext, companyId: number, input: PersonaDudaStep["input"], candidato: Contact, voz = false): Promise<void> {
  const step: Omit<PersonaDudaStep, "createdAt"> = { kind: "persona_duda", companyId, candidatoId: candidato.id, input, ...(voz ? { voz } : {}) };
  await setPending(ctx.store, ctx.from, step, ctx.now);
  const det = [candidato.cargo, candidato.telefono].filter(Boolean).join(", ");
  const nuevo = [input.cargo, input.telefono].filter(Boolean).join(", ");
  const body = `¿*${input.nombre}*${nuevo ? ` (${nuevo})` : ""} es la misma persona que *${candidato.nombre}*${det ? ` (${det})` : ""}?`;
  await replyButtons(ctx, body, MISMA_BUTTONS, { fallback: `${body} Responde *sí* o *no*.` });
}

const papeles = (c: Contact) => (c.papeles?.length ? ` · ${c.papeles.map((p) => PAPEL_LABEL[p]).join(", ")}` : "");

registerPendingHandler("persona_duda", async (ctx, step, raw) => {
  const s = step as PersonaDudaStep;
  const text = raw.trim();
  const yes = isConfirmation(text) || /^s[ií],?\s+(?:es\s+)?(?:la\s+)?misma/i.test(text);
  const no = !yes && (isRejection(text) || /^no,?\s+(?:es\s+)?otra/i.test(text));
  if (!yes && !no) return false;
  await clearPending(ctx.store, ctx.from);
  const r = await guardarPersona(ctx.store, ctx.user, { ...s.input, companyId: s.companyId, mismaPersona: yes ? s.candidatoId : false }, s.voz ? "voz" : "whatsapp");
  if (!r.ok) {
    await ctx.reply(r.error);
    return true;
  }
  await ctx.reply(yes ? `✔ Actualicé a *${r.value.nombre}*${papeles(r.value)}.` : `✔ Guardé a *${r.value.nombre}* como otra persona${papeles(r.value)}.`);
  return true;
});

// corrida T: "¿Es la misma persona?" se puede dejar en pausa y retomar
registerPausable("persona_duda", {
  async describe(ctx, step) {
    const s = step as PersonaDudaStep;
    return { companyId: s.companyId, label: `guardar a ${s.input.nombre}`, missing: "falta decir si es la misma persona" };
  },
  async resume(ctx, step, prefix) {
    const s = step as PersonaDudaStep;
    const candidato = await ctx.store.getContact(s.candidatoId);
    if (!candidato) {
      await clearPending(ctx.store, ctx.from);
      await ctx.reply("Esa persona ya no está; vuelve a dármela.");
      return;
    }
    if (prefix) await ctx.reply(prefix);
    await preguntarMismaPersona(ctx, s.companyId, s.input, candidato, !!s.voz);
  },
  ayuda: () => ({ esperaba: "*sí* (es la misma) o *no* (es otra)", ejemplo: "sí", opciones: MISMA_BUTTONS }),
});
