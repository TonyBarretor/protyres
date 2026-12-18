/**
 * Corrida U, sección 6 — aviso semanal al vendedor: "Tienes 6 empresas asignadas sin contactar" (notifyUser, tipo
 * `sin_contactar`: teléfono si lo tiene activo, si no correo; se apaga en "Avisos"). Corre en el cron diario (8:00 de
 * Lima) y sale a lo más UNA vez por semana por vendedor (dedupeKey con el lunes de la semana): la primera mañana de la
 * semana en que tenga empresas sin contactar. Al supervisor le llega en su correo semanal (avisos/correos/semanal.ts).
 */
import { loadPortalConfig } from "../config";
import { portalBaseUrl } from "../auth/tokens";
import { avisosGenerales, limaWeekday, prefsDe } from "../avisos/prefs";
import { enviar, nuevoReporte, type CorreoJobDeps, type CorreoJobReport } from "../avisos/correos/comun";
import { botonAncho, documento, esc, parrafo, plural, primerNombre } from "../avisos/correos/plantilla";
import type { PortalUser } from "../store/types";
import { addDays, limaDateKey, limaStartOfDay } from "../ui/time";
import { cargarSinContacto, porVendedor, sinContactoTexto, type SinContactoEmpresa } from "./sin-contacto";

/** El lunes (Lima) de la semana de `now`, "AAAA-MM-DD". */
export function lunesDe(now: Date): string {
  const dow = limaWeekday(now);
  return limaDateKey(addDays(limaStartOfDay(now), -((dow + 6) % 7)));
}

export const sinContactarKey = (userId: number, now: Date) => `sin_contactar:${userId}:${lunesDe(now)}`;

export function construirAvisoSinContactar(i: { para: Pick<PortalUser, "nombre">; empresas: SinContactoEmpresa[]; env: Record<string, string | undefined> }) {
  const n = i.empresas.length;
  const subject = `Tienes ${plural(n, "empresa asignada", "empresas asignadas")} sin contactar`;
  const agenda = `${portalBaseUrl(i.env)}/portal/agenda#sin-contactar`;
  const lineas = i.empresas.slice(0, 15).map((e) => `${e.razonSocial} · ${sinContactoTexto(e)}`);
  const mas = n > 15 ? `…y ${n - 15} más` : null;
  const text = [`Hola, ${primerNombre(i.para.nombre)}`, "", `${subject}. Agéndales una llamada (en la Agenda, "Agendar varias" las reparte por día).`, "", ...lineas.map((l) => `• ${l}`), ...(mas ? [mas] : []), "", agenda].join("\n");
  const html = documento({
    asunto: subject,
    preheader: "Agéndales una llamada desde la Agenda.",
    saludo: `Hola, ${primerNombre(i.para.nombre)}`,
    subtitulo: subject,
    cuerpo: [parrafo(esc("Agéndales una llamada: en la Agenda, «Agendar varias» las reparte por día.")), parrafo([...lineas.map(esc), ...(mas ? [esc(mas)] : [])].join("<br>")), botonAncho(agenda, "Ver en la Agenda")].join("\n"),
    pie: "Te llega una vez por semana si tienes empresas sin contactar; apágalo en Avisos.",
  });
  return { subject, html, text, push: { title: "Empresas sin contactar", body: `${subject}. Agéndales una llamada.`, url: "/portal/agenda#sin-contactar", tag: "sin_contactar" }, taskKeys: [] as string[] };
}

export async function runSinContactarSemanal(deps: CorreoJobDeps): Promise<CorreoJobReport> {
  const { store, now } = deps;
  const report = nuevoReporte(deps.dryRun);
  const generales = await avisosGenerales(store);
  if (!generales.activo) return { ...report, apagado: true };
  const users = (await store.listUsers()).filter((u) => u.activo && u.rol === "vendedor");
  if (!users.length) return report;
  const por = porVendedor(await cargarSinContacto(store, { now, cfg: loadPortalConfig().cartera.sinContacto }));
  for (const user of users) {
    const s = por.get(user.id);
    if (!s?.total) continue;
    try {
      const prefs = await prefsDe(store, user.id, generales);
      await enviar(deps, report, user, "sin_contactar", sinContactarKey(user.id, now), construirAvisoSinContactar({ para: user, empresas: s.empresas, env: deps.env }), { generales, prefs });
    } catch (err) {
      deps.log(`sin_contactar: ${user.nombre}: ${(err as Error).message}`);
      report.resultados.push({ userId: user.id, nombre: user.nombre, status: "error", error: (err as Error).message });
    }
  }
  return report;
}
