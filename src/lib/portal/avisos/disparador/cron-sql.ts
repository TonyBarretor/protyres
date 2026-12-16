/**
 * Corrida S, parte 4 — el SQL que programa /api/cron/avisos cada 5 minutos con el programador de Supabase (pg_cron +
 * pg_net; ambos en el plan gratuito). El secreto (CRON_SECRET) va en Vault, nunca escrito en cron.job.
 * Fuentes: https://supabase.com/docs/guides/cron/install , https://supabase.com/docs/guides/database/extensions/pg_net
 *
 * Lo usa el comando portal:avisos-cron (muestra el SQL; con --produccion lo instala) y queda copiado en PROGRESO.md.
 */

export const CRON_JOB = "protyres-avisos";
export const VAULT_SECRET = "protyres_cron_secret";
export const CRON_SCHEDULE = "*/5 * * * *";

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** URL del disparador a partir de la dirección del portal ("https://portal.ejemplo.pe" → …/api/cron/avisos). */
export function cronUrl(base: string): string {
  return `${base.replace(/\/+$/, "")}/api/cron/avisos`;
}

export interface CronSqlParts {
  extensiones: string[];
  /** Guarda el secreto en Vault (o lo actualiza). `secret` = null: deja un marcador para pegarlo a mano. */
  secreto: string[];
  programar: string;
  verificar: string[];
  quitar: string;
}

export function cronSql(url: string, secret: string | null = null): CronSqlParts {
  const s = secret === null ? "'<secreto del cron>'" : lit(secret);
  return {
    extensiones: ["create extension if not exists pg_cron with schema pg_catalog;", "create extension if not exists pg_net with schema extensions;"],
    secreto: [
      `select vault.create_secret(${s}, ${lit(VAULT_SECRET)}, 'Bearer de /api/cron/avisos (protyres)') where not exists (select 1 from vault.secrets where name = ${lit(VAULT_SECRET)});`,
      `select vault.update_secret(id, ${s}) from vault.secrets where name = ${lit(VAULT_SECRET)};`,
    ],
    // cron.schedule con un nombre que ya existe lo reemplaza (no duplica)
    programar: [
      `select cron.schedule(`,
      `  ${lit(CRON_JOB)},`,
      `  ${lit(CRON_SCHEDULE)},`,
      `  $$`,
      `  select net.http_post(`,
      `    url := ${lit(url)},`,
      `    headers := jsonb_build_object(`,
      `      'Content-Type', 'application/json',`,
      `      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = ${lit(VAULT_SECRET)})`,
      `    ),`,
      `    body := '{}'::jsonb,`,
      `    timeout_milliseconds := 20000`,
      `  ) as request_id;`,
      `  $$`,
      `);`,
    ].join("\n"),
    verificar: [
      `select jobid, jobname, schedule, active from cron.job where jobname = ${lit(CRON_JOB)};`,
      `select status, return_message, start_time from cron.job_run_details where jobid = (select jobid from cron.job where jobname = ${lit(CRON_JOB)}) order by start_time desc limit 10;`,
      `select id, status_code, left(content::text, 200) as respuesta, created from net._http_response order by created desc limit 10;`,
    ],
    quitar: `select cron.unschedule(${lit(CRON_JOB)});`,
  };
}

/** Todo el SQL en el orden en que se pega en el editor SQL de Supabase. */
export function cronSqlTexto(url: string): string {
  const p = cronSql(url);
  return [
    "-- 1) Extensiones (o en Supabase: Integrations → Cron y Database → Extensions → pg_net)",
    ...p.extensiones,
    "",
    "-- 2) El secreto del disparador en Vault (reemplaza <secreto del cron> por el mismo valor del secreto del cron de Vercel)",
    ...p.secreto,
    "",
    "-- 3) Cada 5 minutos",
    `${p.programar}`,
    "",
    "-- Verificar (el trabajo, sus últimas corridas y las respuestas HTTP: 200 = bien, 401 = secreto distinto)",
    ...p.verificar,
    "",
    "-- Quitar",
    p.quitar,
  ].join("\n");
}
