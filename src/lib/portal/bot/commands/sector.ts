/**
 * Corrida U (4) — `sector <empresa> <sector>`: confirma o cambia el sector del cliente (rubro), escrito o dictado ("sector
 * de Zeta Bus minería", "cambia el sector de Zeta Bus a construcción", "ponle sector minería a Zeta Bus"). El sector se
 * reconoce exacto o aproximado (sector/sector.ts parseSector, con voice/fuzzy.ts) y la empresa como en los demás
 * comandos (resolveCompany: nombre aproximado o lista para elegir). `sector <empresa>` sin sector muestra el que tiene
 * (confirmado o sugerido con su motivo) y ofrece la lista. Permiso: el del tipo de cliente (su vendedor o el supervisor).
 */
import { canEditSector, confirmarSector } from "../../sector/service";
import { parseSector, sectorCfg, sectorDe, SIN_CLASIFICAR } from "../../sector/sector";
import type { Company } from "../../store/types";
import { resolveCompany, shortName } from "../companies";
import { registerCompanyAction, registerPortalCommand, replyList, type PortalContext } from "../registry";
import { cleanArgs } from "./centro";

const CONECTOR_FIN = /\s+(?:es|como|a|al|en|sector|del\s+sector|de\s+sector|rubro)$/i;
const CONECTOR_INI = /^(?:a|al|para|de|del|en)\s+/i;

/**
 * "zeta bus minería" -> empresa "zeta bus" y sector; el sector va al final (una a tres palabras: "carga general",
 * "courier y distribución") o al principio ("minería a zeta bus"). Sin sector: { query, sector: null }.
 */
export function splitSector(args: string): { query: string; sector: string | null } {
  const text = cleanArgs(args.replace(/[,;:]/g, " ")).replace(/\s+/g, " ");
  const words = text.split(" ").filter(Boolean);
  // solo el sector ("sector minería"): falta la empresa
  const solo = parseSector(text);
  if (solo && words.length <= 3) return { query: "", sector: solo };
  for (let n = Math.min(3, words.length - 1); n >= 1; n--) {
    const s = parseSector(words.slice(-n).join(" "));
    if (s) return { query: words.slice(0, -n).join(" ").replace(CONECTOR_FIN, "").replace(CONECTOR_FIN, "").trim(), sector: s };
  }
  for (let n = Math.min(3, words.length - 1); n >= 1; n--) {
    const s = parseSector(words.slice(0, n).join(" "));
    const rest = words.slice(n).join(" ");
    if (s && CONECTOR_INI.test(rest)) return { query: rest.replace(CONECTOR_INI, "").trim(), sector: s };
  }
  return { query: text, sector: null };
}

const USO = "Escríbelo así: *sector ZBUSS minería* (o dilo en una nota de voz). Sectores: ";

function listaTexto(): string {
  return sectorCfg().lista.map((s) => s.label.toLowerCase()).join(", ");
}

async function setSector(ctx: PortalContext, company: Company, sector: string): Promise<void> {
  const r = await confirmarSector(ctx.store, ctx.user, company.id, sector === SIN_CLASIFICAR ? null : sector, ctx.msg.type === "audio" ? "voz" : "whatsapp", { now: ctx.now });
  if (!r.ok) {
    await ctx.reply(r.error);
    return;
  }
  const s = sectorDe(r.value);
  await ctx.reply(sector === SIN_CLASIFICAR ? `✔ *${shortName(company.razonSocial)}*: sector sin confirmar (se muestra el sugerido: *${s.label}*).` : `✔ *${shortName(company.razonSocial)}* queda en el sector *${s.label}*.`);
}

async function showSector(ctx: PortalContext, company: Company): Promise<void> {
  const s = sectorDe(company);
  const motivo = s.motivo ? `: ${s.motivo}` : "";
  const sugerido = s.sugerido && s.id !== SIN_CLASIFICAR ? ` _(sugerido${motivo})_` : "";
  const head = `*${shortName(company.razonSocial)}*: sector *${s.label}*${sugerido}.`;
  if (!canEditSector(ctx.user, company)) {
    await ctx.reply(`${head}\nSolo su vendedor (o el supervisor) puede cambiarlo.`);
    return;
  }
  const body = `${head}\n¿De qué sector es? Responde *sector ${shortName(company.razonSocial).toLowerCase()} minería* o elige:`;
  // WhatsApp: hasta 10 filas por lista; el texto de respaldo nombra todos
  await replyList(
    ctx,
    body,
    "Sector",
    sectorCfg()
      .lista.slice(0, 10)
      .map((x) => ({ id: `sector ${company.ruc} ${x.id}`, title: x.label })),
    { fallback: `${body}\n${listaTexto()}.` },
  );
}

registerCompanyAction("sector", async (ctx, company, args) => {
  const sector = typeof args.sector === "string" ? parseSector(args.sector) : null;
  if (sector) await setSector(ctx, company, sector);
  else await showSector(ctx, company);
});

registerPortalCommand("sector", async (ctx, args) => {
  const { query, sector } = splitSector(args);
  if (!query) {
    await ctx.reply(`${USO}${listaTexto()}.`);
    return;
  }
  const company = await resolveCompany(ctx, query, "sector", { sector });
  if (!company) return;
  if (sector) await setSector(ctx, company, sector);
  else await showSector(ctx, company);
});
