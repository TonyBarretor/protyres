/**
 * Corrida S, punto 5 — correo semanal al supervisor y al administrador (lunes, en el cron diario de las 8:00 de Lima).
 * Por vendedor, con la Agenda de cada uno (loadAgenda: mismas reglas que la pantalla): tareas hechas en los últimos 7
 * días, atrasadas hoy, visitas no realizadas en los últimos 7 días y empresas asignadas sin próximo paso. Las tareas con
 * más de `avisos.diasAtrasoEscalar` días de atraso (5 por defecto) salen resaltadas: es el único "escalamiento" (nada
 * de avisos al supervisor por cada tarea). Enlace al Tablero. Solo si hubo actividad (algo hecho, atrasado o no
 * realizado). Sin costos ni márgenes.
 * Corrida U: por vendedor, además, sus empresas asignadas sin contactar (cartera/sin-contacto.ts) y cuántas llevan 60 días
 * o más (se sugiere liberarlas en Reparto de cartera); un vendedor con empresas sin contactar también cuenta como
 * "con movimiento" (el supervisor tiene que verlo).
 */
import { portalBaseUrl } from "../../auth/tokens";
import { loadAgenda, type AgendaData } from "../../agenda/load";
import type { AgendaTask } from "../../agenda/select";
import type { PortalUser } from "../../store/types";
import { formatLimaDay, limaDateKey } from "../../ui/time";
import { avisosGenerales, esDiaSinAvisos, limaWeekday, prefsDe } from "../prefs";
import { enviar, destinatariosAgenda, destinatariosSemanal, nuevoReporte, type CorreoAviso, type CorreoJobDeps, type CorreoJobReport, type Env } from "./comun";
import { botonAncho, COLOR, documento, enumerar, esc, parrafo, plural, primerNombre, tarjeta, titulo } from "./plantilla";
import { empresaDe } from "./tareas";
import { loadPortalConfig } from "../../config";
import { cargarSinContacto, porVendedor } from "../../cartera/sin-contacto";

export interface FilaSemanal {
  user: Pick<PortalUser, "id" | "nombre">;
  hechas: number;
  atrasadas: number;
  noRealizadas: number;
  sinPaso: number;
  /** Atrasadas de más de `diasAtrasoEscalar` días, la más vieja primero. */
  escalar: AgendaTask[];
  /** Corrida U: empresas asignadas sin contactar y, de ellas, las que se sugiere liberar. */
  sinContactar?: number;
  sugerirLiberar?: number;
}

export function filaSemanal(user: Pick<PortalUser, "id" | "nombre">, agenda: AgendaData, diasAtrasoEscalar: number): FilaSemanal {
  return {
    user: { id: user.id, nombre: user.nombre },
    hechas: agenda.hechas.filter((t) => t.estado === "hecha").length,
    atrasadas: agenda.counts.atrasadas,
    noRealizadas: agenda.hechas.filter((t) => t.tipo === "visita" && t.estado === "no_realizada").length,
    sinPaso: agenda.counts.sinProximoPaso,
    escalar: agenda.atrasadas.filter((t) => t.diasAtraso > diasAtrasoEscalar).sort((a, b) => b.diasAtraso - a.diasAtraso),
  };
}

const conMovimiento = (f: FilaSemanal) => f.hechas > 0 || f.atrasadas > 0 || f.noRealizadas > 0 || (f.sinContactar ?? 0) > 0;

export function construirSemanal(i: { para: Pick<PortalUser, "nombre">; filas: FilaSemanal[]; now: Date; env: Env; diasAtrasoEscalar: number }): CorreoAviso | null {
  const activas = i.filas.filter(conMovimiento);
  if (!activas.length) return null;
  const base = portalBaseUrl(i.env);
  const tablero = `${base}/portal/tablero`;
  const tot = (k: "hechas" | "atrasadas" | "noRealizadas") => activas.reduce((n, f) => n + f[k], 0);
  const subject = `Semana del equipo: ${[plural(tot("hechas"), "hecha", "hechas"), plural(tot("atrasadas"), "atrasada", "atrasadas"), plural(tot("noRealizadas"), "visita no realizada", "visitas no realizadas")].join(" · ")}`;
  const html: string[] = [parrafo(esc("Hechas y visitas no realizadas: últimos 7 días. Atrasadas y sin próximo paso: hoy."), { muted: true, size: 14 })];
  const text: string[] = [`Semana del equipo · ${formatLimaDay(i.now)}`, "", "Hechas y visitas no realizadas: últimos 7 días. Atrasadas y sin próximo paso: hoy."];
  const n = i.diasAtrasoEscalar;
  for (const f of activas) {
    const cifra = (label: string, v: number, mal = false) =>
      `<td style="padding:4px 8px 4px 0;vertical-align:top;width:50%"><span style="color:${COLOR.muted};font-size:13px">${esc(label)}</span><br><strong style="font-size:18px;color:${mal && v > 0 ? COLOR.danger : COLOR.ink}">${v}</strong></td>`;
    const partes = [
      `<div style="font-size:16px;font-weight:bold;margin:0 0 4px">${esc(f.user.nombre)}</div>`,
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${cifra("Hechas", f.hechas)}${cifra("Atrasadas", f.atrasadas, true)}</tr><tr>${cifra("Visitas no realizadas", f.noRealizadas, true)}${cifra("Sin próximo paso", f.sinPaso)}</tr></table>`,
    ];
    text.push("", f.user.nombre, `  Hechas ${f.hechas} · Atrasadas ${f.atrasadas} · Visitas no realizadas ${f.noRealizadas} · Sin próximo paso ${f.sinPaso}`);
    if (f.sinContactar) {
      const l = `Sin contactar: ${plural(f.sinContactar, "empresa asignada", "empresas asignadas")}${f.sugerirLiberar ? ` (${f.sugerirLiberar} con 60 días o más: sugerido liberar)` : ""}`;
      partes.push(`<div style="margin:6px 0 0;color:${COLOR.ink};font-size:14px">${esc(l)}</div>`);
      text.push(`  ${l}`);
    }
    if (f.escalar.length) {
      partes.push(
        `<div style="margin:8px 0 0;padding:8px 10px;border-radius:6px;background:${COLOR.dangerBg};color:${COLOR.danger}"><strong>Más de ${n} días de atraso</strong><br>${f.escalar
          .slice(0, 8)
          .map((t) => `${esc(empresaDe(t))} · ${esc(t.titulo)} · ${t.diasAtraso} días`)
          .join("<br>")}${f.escalar.length > 8 ? `<br>…y ${f.escalar.length - 8} más` : ""}</div>`,
      );
      text.push(`  Más de ${n} días de atraso:`, ...f.escalar.slice(0, 8).map((t) => `    ${empresaDe(t)} · ${t.titulo} · ${t.diasAtraso} días`));
    }
    html.push(tarjeta(partes.join(""), f.escalar.length ? COLOR.danger : COLOR.accent));
  }
  const quietos = i.filas.filter((f) => !conMovimiento(f)).map((f) => f.user.nombre);
  if (quietos.length) {
    const l = `Sin movimiento: ${enumerar(quietos)}.`;
    html.push(parrafo(esc(l), { muted: true }));
    text.push("", l);
  }
  html.unshift(titulo("Por vendedor"));
  html.push(botonAncho(tablero, "Ver el Tablero"));
  text.push("", `Ver el Tablero: ${tablero}`);
  if (activas.some((f) => f.sinContactar)) {
    html.push(parrafo(`<a href="${esc(`${base}/portal/reparto`)}" style="color:${COLOR.ink}">Ver las empresas sin contactar en Reparto de cartera</a>`));
    text.push(`Empresas sin contactar: ${base}/portal/reparto`);
  }
  const escalados = activas.reduce((k, f) => k + f.escalar.length, 0);
  return {
    subject,
    html: documento({
      asunto: subject,
      preheader: escalados ? `${plural(escalados, "tarea", "tareas")} con más de ${n} días de atraso` : subject,
      saludo: `Hola, ${primerNombre(i.para.nombre)}`,
      subtitulo: `Resumen semanal del equipo · ${formatLimaDay(i.now)}`,
      cuerpo: html.join("\n"),
      pie: `Te llega los lunes por ser supervisor o administrador; cámbialo en <a href="${esc(`${base}/portal/avisos`)}" style="color:${COLOR.muted}">Avisos</a>.`,
    }),
    text: text.join("\n"),
    push: { title: "Semana del equipo", body: subject.replace(/^Semana del equipo: /, "").slice(0, 160), url: "/portal/tablero", tag: "semanal" },
    taskKeys: [],
  };
}

export const semanalKey = (userId: number, now: Date): string => `semanal:${userId}:${limaDateKey(now)}`;

export interface SemanalReport extends CorreoJobReport {
  noEsLunes?: boolean;
  sinActividad?: boolean;
}

/** Trabajo del cron diario: solo los lunes (Lima). */
export async function runSemanal(deps: CorreoJobDeps): Promise<SemanalReport> {
  const { store, now } = deps;
  const report: SemanalReport = nuevoReporte(deps.dryRun);
  if (limaWeekday(now) !== 1) return { ...report, noEsLunes: true };
  const generales = await avisosGenerales(store);
  if (!generales.activo || !generales.semanal) return { ...report, apagado: true };
  const users = await store.listUsers();
  const para = destinatariosSemanal(users);
  if (!para.length) return report;
  const filas: FilaSemanal[] = [];
  // corrida U: empresas sin contactar de todos, en una lectura
  const sin = porVendedor(await cargarSinContacto(store, { now, cfg: loadPortalConfig().cartera.sinContacto }).catch(() => []));
  for (const u of destinatariosAgenda(users).filter((x) => x.rol !== "admin")) {
    try {
      const s = sin.get(u.id);
      filas.push({ ...filaSemanal(u, await loadAgenda(store, u, { now, sugerencias: false }), generales.diasAtrasoEscalar), ...(s ? { sinContactar: s.total, sugerirLiberar: s.liberar } : {}) });
    } catch (err) {
      deps.log(`semanal: no pude leer la Agenda de ${u.nombre}: ${(err as Error).message}`);
    }
  }
  for (const user of para) {
    const base = { userId: user.id, nombre: user.nombre };
    try {
      const prefs = await prefsDe(store, user.id, generales);
      if (esDiaSinAvisos(prefs, now)) {
        report.resultados.push({ ...base, status: "dia_sin_avisos" });
        continue;
      }
      const c = construirSemanal({ para: user, filas, now, env: deps.env, diasAtrasoEscalar: generales.diasAtrasoEscalar });
      if (!c) return { ...report, sinActividad: true };
      await enviar(deps, report, user, "semanal", semanalKey(user.id, now), c, { generales, prefs });
    } catch (err) {
      deps.log(`semanal: ${user.nombre}: ${(err as Error).message}`);
      report.resultados.push({ ...base, status: "error", error: (err as Error).message });
    }
  }
  return report;
}
