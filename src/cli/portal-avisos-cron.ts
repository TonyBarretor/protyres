/**
 * Corrida S, parte 4 — el disparador de avisos cada 5 minutos con el programador de Supabase (pg_cron + pg_net, plan
 * gratuito): POST a https://<PORTAL_BASE_URL>/api/cron/avisos con `Authorization: Bearer <CRON_SECRET>` guardado en Vault.
 *
 *   npm run portal:avisos-cron                      muestra el SQL exacto (para el editor SQL de Supabase) y cómo verificar
 *   npm run portal:avisos-cron -- --mostrar         lista los trabajos de cron.job (solo lectura)
 *   npm run portal:avisos-cron -- --produccion      lo instala en la base de producción (guardWrite)
 *   npm run portal:avisos-cron -- --instalar        lo instala en la base de DATABASE_URL si NO es producción
 *
 * Instalar necesita DATABASE_URL, CRON_SECRET (el mismo de Vercel) y PORTAL_BASE_URL (https). El secreto nunca se
 * imprime ni queda en cron.job (lo lee de Vault en cada corrida).
 */
import { parseArgs } from "node:util";

// antes de cargar ./env (que quita --produccion de argv y lo anota para guardWrite)
const PRODUCCION = process.argv.includes("--produccion");

async function main(): Promise<void> {
  await import("./env");
  const { guardWrite, ProductionWriteRefused } = await import("../lib/db-target");
  const { cronSql, cronSqlTexto, cronUrl, CRON_JOB, VAULT_SECRET } = await import("../lib/portal/avisos/disparador/cron-sql");
  const { values } = parseArgs({ options: { mostrar: { type: "boolean", default: false }, instalar: { type: "boolean", default: false } } });
  const base = (process.env.PORTAL_BASE_URL ?? "").trim().replace(/\/+$/, "");
  const url = cronUrl(base.startsWith("https://") ? base : "https://<PORTAL_BASE_URL>");

  if (!values.mostrar && !values.instalar && !PRODUCCION) {
    console.log(`Disparador de avisos cada 5 minutos (pg_cron + pg_net de Supabase) → ${url}`);
    console.log("Pega esto en el editor SQL de Supabase (o usa --produccion para instalarlo desde aquí):\n");
    console.log(cronSqlTexto(url));
    console.log(
      [
        "",
        "Notas:",
        "- pg_cron y pg_net están en el plan gratuito de Supabase (https://supabase.com/docs/guides/cron/install).",
        "- Un proyecto gratuito se pausa tras 7 días sin actividad: pausado, no hay disparador.",
        "- Sin este programador, los avisos a la hora salen cuando alguien usa el portal o el bot y en el cron diario (lo dice Avisos).",
        "- Alternativa: Vercel Schedules (beta; en Hobby cada 15 min como mínimo, con hasta 15 min de desfase y 5.000 ejecuciones",
        "  por período). No lo activamos por ser beta; el pg_cron de Supabase es más puntual.",
        `- Comprobar a mano: curl -X POST -H "Authorization: Bearer $CRON_SECRET" "${url}?dry=1"`,
      ].join("\n"),
    );
    return;
  }

  const dbUrl = process.env.DATABASE_URL;
  if (values.mostrar) {
    if (!dbUrl) throw new Error("--mostrar necesita DATABASE_URL (Postgres de Supabase).");
    const postgres = (await import("postgres")).default;
    const sql = postgres(dbUrl, { prepare: false, max: 1, connect_timeout: 20, onnotice: () => undefined });
    try {
      const jobs = await sql`select jobid, jobname, schedule, active from cron.job order by jobid`;
      console.log(jobs.length ? jobs.map((j) => `#${j.jobid}  ${j.jobname}  ${j.schedule}  ${j.active ? "activo" : "inactivo"}`).join("\n") : "(sin trabajos en cron.job)");
      const runs = await sql`select status, return_message, start_time from cron.job_run_details where jobid = (select jobid from cron.job where jobname = ${CRON_JOB}) order by start_time desc limit 5`;
      for (const r of runs) console.log(`  ${new Date(r.start_time as string).toISOString()}  ${r.status}  ${String(r.return_message ?? "").slice(0, 120)}`);
    } finally {
      await sql.end();
    }
    return;
  }

  // instalar: primero el seguro (dice a qué base va; en producción exige --produccion)
  try {
    guardWrite({ stores: ["portal"], produccion: PRODUCCION, comando: "portal:avisos-cron" });
  } catch (err) {
    if (err instanceof ProductionWriteRefused) {
      console.error(err.message);
      process.exitCode = 1;
      return;
    }
    throw err;
  }
  if (!dbUrl) throw new Error("Instalar necesita DATABASE_URL (Postgres de Supabase).");
  const secret = (process.env.CRON_SECRET ?? "").trim();
  if (!secret) throw new Error("Falta CRON_SECRET (el mismo valor que en Vercel).");
  if (!base.startsWith("https://")) throw new Error("Falta PORTAL_BASE_URL con https:// (la dirección pública del portal).");
  const parts = cronSql(url);
  const postgres = (await import("postgres")).default;
  const sql = postgres(dbUrl, { prepare: false, max: 1, connect_timeout: 20, onnotice: () => undefined });
  try {
    for (const s of parts.extensiones) await sql.unsafe(s);
    await sql`select vault.create_secret(${secret}, ${VAULT_SECRET}, 'Bearer de /api/cron/avisos (protyres)') where not exists (select 1 from vault.secrets where name = ${VAULT_SECRET})`;
    await sql`select vault.update_secret(id, ${secret}) from vault.secrets where name = ${VAULT_SECRET}`;
    await sql.unsafe(parts.programar);
    const [job] = await sql`select jobid, jobname, schedule, active from cron.job where jobname = ${CRON_JOB}`;
    console.log(job ? `Listo: #${job.jobid} ${job.jobname} (${job.schedule}) ${job.active ? "activo" : "inactivo"} → ${url}` : "No quedó en cron.job: revisa los permisos de pg_cron.");
    console.log("Verifica en unos minutos con --mostrar, o en Supabase: Integrations → Cron.");
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
