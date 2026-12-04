/**
 * Corrida N — encuesta de valor en el bot (vendedor, supervisor y admin; el vendedor, solo sus empresas):
 *
 *  - `encuesta <empresa>`: el texto de invitación con el enlace personal de la empresa, listo para reenviar (como la
 *    encuesta de entrega: primero un aviso y luego, en un mensaje aparte, el texto para reenviar). Queda registrada la
 *    invitación por WhatsApp (o el recordatorio, si ya le tocaba: uno solo). Si la empresa ya respondió, se da el enlace
 *    igual (sirve para otras personas de la empresa) y no se registra nada.
 *  - `encuestas`: el avance en su alcance (invitados, abrieron, respondieron y tasa de respuesta) y los recordatorios pendientes.
 */
import { portalBaseUrl, PortalAuthConfigError } from "../../auth/tokens";
import type { Company } from "../../store/types";
import { loadValorConfig } from "../../survey/valor/config";
import { fillTemplate, formatMobile, greeting, inviteTemplate, peruMobile, type InviteTipo } from "../../survey/valor/invite-texts";
import { contactCoverage, inScope, inviteProgress, inviteScope, inviteSigner, loadInviteData, markInvited, ESTADO_LABEL } from "../../survey/valor/invites";
import { ensureValueLink } from "../../survey/valor/tokens";
import { resolveCompany, shortName, splitCompany, unusedNote } from "../companies";
import { registerCompanyAction, registerPortalCommand, type PortalContext } from "../registry";

export const ENCUESTA_ROLES_TEXT = "La encuesta de valor la envían el vendedor, el supervisor y el administrador.";
const ENCUESTAS_PATH = "/portal/encuestas";

async function sendSurvey(ctx: PortalContext, company: Company, note = ""): Promise<void> {
  const { store, user, now } = ctx;
  if (!inScope(user, company)) {
    await ctx.reply(`${note ? `${note}\n` : ""}*${shortName(company.razonSocial)}* no es tuya: la encuesta la envía su vendedor (o el supervisor).`);
    return;
  }
  const cfg = loadValorConfig();
  let url: string;
  try {
    url = (await ensureValueLink(store, company.id, { userId: user.id, now, env: ctx.env })).url;
  } catch (err) {
    if (err instanceof PortalAuthConfigError) {
      await ctx.reply("No puedo armar el enlace de la encuesta: falta configurar el secreto del portal. Avísale al administrador.");
      return;
    }
    throw err;
  }
  const data = await loadInviteData(store, user, { now, env: ctx.env, cfg });
  const row = data.rows.find((r) => r.companyId === company.id) ?? null;
  const contacts = row?.contacts ?? (await store.listContacts(company.id)).map((c) => ({ nombre: c.nombre, celular: peruMobile(c.telefono) }));
  const contact = contacts.find((c) => c.celular) ?? contacts[0] ?? null;
  const respondio = row?.estado === "respondio";
  const tipo: InviteTipo = row?.recordatorioPendiente ? "recordatorio" : "invitacion";
  const text = fillTemplate(inviteTemplate(tipo, inviteSigner(user, cfg)), { saludo: greeting(contact?.nombre, company.razonSocial), empresa: company.razonSocial, enlace: url });

  const lines = [`📋 *Encuesta de valor* — ${company.razonSocial}`];
  if (note) lines.push(note);
  const to = contact ? `${contact.nombre}${contact.celular ? ` (${formatMobile(contact.celular)})` : ""}` : "tu contacto de la empresa";
  if (respondio) {
    lines.push(`Ya respondió (${row!.completas} respuesta${row!.completas === 1 ? "" : "s"}). Te dejo su enlace por si otra persona de la empresa quiere responder; no registro otra invitación.`);
  } else {
    lines.push(`Reenvía a ${to} el mensaje que te mando a continuación${tipo === "recordatorio" ? " (es el recordatorio: más corto)" : ""}. El enlace es de la empresa: sirve para varias personas.`);
    // no es un recordatorio que ya se registró: un solo recordatorio por empresa
    const yaInvitada = row ? row.estado !== "sin_invitar" : false;
    if (tipo === "recordatorio" || !yaInvitada) {
      const r = await markInvited(store, user, { companyIds: [company.id], canal: "whatsapp", tipo, now });
      if (r.registradas) lines.push(tipo === "recordatorio" ? "Quedó registrado el recordatorio por WhatsApp (no propongo otro)." : "Quedó registrada como invitada por WhatsApp.");
    } else if (row) lines.push(`Estado: ${ESTADO_LABEL[row.estado]}.`);
  }
  if (!row) lines.push("_No tiene ventas reales registradas: no aparece en la lista de invitaciones del portal._");
  await ctx.reply(lines.join("\n"));
  await ctx.reply(text);
}

registerCompanyAction("encuesta", (ctx, company) => sendSurvey(ctx, company));

registerPortalCommand("encuesta", async (ctx, args) => {
  if (!inviteScope(ctx.user)) {
    await ctx.reply(ENCUESTA_ROLES_TEXT);
    return;
  }
  if (!args.trim()) {
    await ctx.reply("¿Para qué empresa? Escribe *encuesta* y el nombre o el RUC, por ejemplo *encuesta Transportes Alfa*: te doy el mensaje con su enlace personal para que se lo reenvíes. *encuestas* muestra el avance.");
    return;
  }
  const split = await splitCompany(ctx.store, args);
  const note = split ? unusedNote(split.rest) : "";
  const company = await resolveCompany(ctx, split?.query ?? args, "encuesta", {}, { note });
  if (company) await sendSurvey(ctx, company, note);
});

/** Texto del avance (puro sobre los datos ya cargados). */
export function surveyProgressText(p: ReturnType<typeof inviteProgress>, cov: ReturnType<typeof contactCoverage>, all: boolean, portalUrl: string): string {
  const lines = [`📊 *Encuesta de valor* — ${all ? "todos los clientes" : "tus clientes"}`];
  if (!p.clientes) {
    lines.push(all ? "No hay clientes con ventas reales en el portal." : "No tienes clientes con ventas reales asignados.");
    return lines.join("\n");
  }
  lines.push(`Clientes reales: ${p.clientes} (${cov.conContacto} con correo o celular, ${cov.sinContacto} sin ninguno)`);
  lines.push(`Invitados: ${p.invitados} · abrieron: ${p.abrieron} · parciales: ${p.parciales} · respondieron: ${p.respondieron}`);
  lines.push(p.tasa === null ? "Tasa de respuesta: — (aún no hay invitados)" : `Tasa de respuesta: *${p.tasa} %* de los invitados`);
  if (p.clientes > p.invitados) lines.push(`Sin invitar: ${p.clientes - p.invitados}.`);
  if (p.recordatoriosPendientes) lines.push(`Recordatorio pendiente: ${p.recordatoriosPendientes} (escribe *encuesta <empresa>* y te doy el texto corto).`);
  lines.push("", `Lista y envíos: ${portalUrl}`);
  return lines.join("\n");
}

registerPortalCommand("encuestas", async (ctx) => {
  const scope = inviteScope(ctx.user);
  if (!scope) {
    await ctx.reply(ENCUESTA_ROLES_TEXT);
    return;
  }
  const data = await loadInviteData(ctx.store, ctx.user, { now: ctx.now, env: ctx.env });
  await ctx.reply(surveyProgressText(inviteProgress(data.rows), contactCoverage(data.rows), "all" in scope, `${portalBaseUrl(ctx.env)}${ENCUESTAS_PATH}`));
});
