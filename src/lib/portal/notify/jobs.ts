/**
 * Trabajos del cron diario (/api/cron/daily, 8:00 de Lima). El plan Hobby de Vercel permite un cron una vez al día, así
 * que todo lo diario va en esta lista y corre en la misma llamada, en orden; si uno falla, los demás siguen.
 *
 * Corrida S: "Tu día" (correo de la mañana) va antes del resumen de WhatsApp: con la preferencia `whatsappCorto` el
 * resumen se abrevia a una línea si ese correo ya salió (send.ts lo mira en reminder_sends). El semanal del supervisor y
 * del administrador corre aquí y solo envía los lunes. El cierre ("¿Cómo te fue hoy?") tiene su propia tarea diaria
 * (/api/cron/cierre, 18:00 de Lima). Corrida U: el aviso semanal de empresas sin contactar (cartera/aviso-semanal.ts).
 *
 * Punto de extensión: cada trabajo recibe las mismas dependencias y devuelve un informe JSON (sale tal cual en la respuesta de la ruta).
 * Con `dryRun` no debe enviar ni escribir nada.
 */
import type { PortalStore } from "../store/types";
import type { WhatsAppClient } from "../../whatsapp/client";
import { runSurveyInvites } from "../survey/invite";
import { runSemanal, runTuDia } from "../avisos/correos";
import { runDailyDigest } from "./send";
import { runSinContactarSemanal } from "../cartera/aviso-semanal";

export interface DailyJobDeps {
  store: PortalStore;
  /** null solo con dryRun. */
  client: WhatsAppClient | null;
  now: Date;
  dryRun: boolean;
  env: Record<string, string | undefined>;
  log: (msg: string) => void;
}

export interface DailyJob {
  name: string;
  run: (deps: DailyJobDeps) => Promise<unknown>;
}

export const DAILY_JOBS: DailyJob[] = [
  { name: "tu_dia", run: (d) => runTuDia({ store: d.store, now: d.now, dryRun: d.dryRun, env: d.env, log: d.log }) },
  { name: "resumen", run: (d) => runDailyDigest({ store: d.store, client: d.client, now: d.now, dryRun: d.dryRun, env: d.env, log: d.log }) },
  { name: "semanal", run: (d) => runSemanal({ store: d.store, now: d.now, dryRun: d.dryRun, env: d.env, log: d.log }) },
  // corrida U: "Tienes N empresas asignadas sin contactar", a lo más una vez por semana por vendedor
  { name: "sin_contactar", run: (d) => runSinContactarSemanal({ store: d.store, now: d.now, dryRun: d.dryRun, env: d.env, log: d.log }) },
  // invitación a la encuesta de satisfacción: solo con SURVEY_AUTO=1 (si no, informa cuántas serían sin crear ni enviar)
  { name: "encuestas", run: (d) => runSurveyInvites({ store: d.store, client: d.client, now: d.now, dryRun: d.dryRun, env: d.env, log: d.log }) },
];

export type DailyJobsReport = Record<string, { ok: true; report: unknown } | { ok: false; error: string }>;

export async function runDailyJobs(deps: DailyJobDeps, jobs: readonly DailyJob[] = DAILY_JOBS): Promise<DailyJobsReport> {
  const out: DailyJobsReport = {};
  for (const job of jobs) {
    try {
      out[job.name] = { ok: true, report: await job.run(deps) };
    } catch (err) {
      deps.log(`cron diario: ${job.name} falló: ${(err as Error).message}`);
      out[job.name] = { ok: false, error: (err as Error).message };
    }
  }
  return out;
}
