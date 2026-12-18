/**
 * Corrida U, sección 6 — `sin contactar` (escrito o por voz): al vendedor, sus empresas asignadas sin ningún contacto ni
 * nada agendado (cartera/sin-contacto.ts) y cómo agendarles; al supervisor y al administrador, cuántas por vendedor,
 * las que se sugiere liberar y el enlace a Reparto de cartera. Nunca libera nada.
 */
import { loadPortalConfig } from "../../config";
import { portalBaseUrl } from "../../auth/tokens";
import { canSeeAll } from "../../auth/permissions";
import { cargarSinContacto, porVendedor, sinContactoTexto } from "../../cartera/sin-contacto";
import { shortName } from "../companies";
import { registerPortalCommand } from "../registry";

const MAX_LIST = 10;

registerPortalCommand("sin_contactar", async (ctx) => {
  const cfg = loadPortalConfig().cartera.sinContacto;
  const base = portalBaseUrl(ctx.env);
  if (canSeeAll(ctx.user)) {
    const por = porVendedor(await cargarSinContacto(ctx.store, { now: ctx.now, cfg }));
    if (!por.size) {
      await ctx.reply("👌 Todas las empresas asignadas tienen contacto reciente o algo agendado.");
      return;
    }
    const users = new Map((await ctx.store.listUsers()).map((u) => [u.id, u.nombre]));
    const filas = [...por].sort((a, b) => b[1].total - a[1].total);
    const total = filas.reduce((n, [, f]) => n + f.total, 0);
    const lines = [`📵 *Sin contactar* (${total})`, ...filas.map(([id, f]) => `• ${users.get(id) ?? `#${id}`}: *${f.total}*${f.liberar ? ` · ${f.liberar} con ${cfg.diasSugerirLiberar}+ días (sugerido liberar)` : ""}`)];
    lines.push("", `Cuáles son y liberar con un toque: ${base}/portal/reparto`);
    await ctx.reply(lines.join("\n"));
    return;
  }
  const mias = await cargarSinContacto(ctx.store, { now: ctx.now, cfg, ownerUserId: ctx.user.id });
  if (!mias.length) {
    await ctx.reply("👌 Todas tus empresas tienen contacto reciente o algo agendado.");
    return;
  }
  const first = shortName(mias[0].razonSocial);
  const lines = [`📵 *Sin contactar* (${mias.length})`, ...mias.slice(0, MAX_LIST).map((e) => `• ${shortName(e.razonSocial)} _(${sinContactoTexto(e).toLowerCase()})_`)];
  if (mias.length > MAX_LIST) lines.push(`• …y ${mias.length - MAX_LIST} más`);
  lines.push("", `Agéndales (escrito o por voz): _llamar a ${first} mañana_. En la Agenda, *Agendar varias* las reparte por día:`, `${base}/portal/agenda#sin-contactar`);
  await ctx.reply(lines.join("\n"));
});
