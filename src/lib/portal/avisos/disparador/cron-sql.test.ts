/** Corrida S, parte 4 — el SQL del pg_cron (cada 5 minutos, secreto en Vault, nunca escrito en el trabajo). */
import { spawn } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cronSql, cronSqlTexto, cronUrl } from "./cron-sql";

describe("SQL del disparador (pg_cron + pg_net)", () => {
  it("cada 5 minutos, POST con Bearer leído de Vault, y cómo verificar y quitar", () => {
    const url = cronUrl("https://portal.ejemplo.pe/");
    expect(url).toBe("https://portal.ejemplo.pe/api/cron/avisos");
    const t = cronSqlTexto(url);
    expect(t).toContain("create extension if not exists pg_cron with schema pg_catalog;");
    expect(t).toContain("create extension if not exists pg_net with schema extensions;");
    expect(t).toContain("'*/5 * * * *'");
    expect(t).toContain("net.http_post(");
    expect(t).toContain("url := 'https://portal.ejemplo.pe/api/cron/avisos'");
    expect(t).toContain("'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'protyres_cron_secret')");
    expect(t).toContain("select cron.unschedule('protyres-avisos');");
    expect(t).toContain("from cron.job where jobname = 'protyres-avisos'");
    expect(t).toContain("'<secreto del cron>'");
  });

  it("el secreto nunca va en el comando programado (cron.job lo mostraría)", () => {
    const p = cronSql("https://x.example/api/cron/avisos", "s3cr3t'o");
    expect(p.programar).not.toContain("s3cr3t");
    expect(p.secreto[0]).toContain("'s3cr3t''o'");
  });
});

describe("npm run portal:avisos-cron", () => {
  it("sin opciones: imprime el SQL, la alternativa de Vercel Schedules y no se conecta a nada", async () => {
    const out = await new Promise<string>((resolve) => {
      const env: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("VITEST")) env[k] = v;
      const p = spawn(path.resolve("node_modules/.bin/tsx"), ["--tsconfig", "tsconfig.cli.json", "src/cli/portal-avisos-cron.ts"], {
        env: { ...env, PORTAL_BASE_URL: "https://portal.ejemplo.pe", DATABASE_URL: "postgresql://x:y@db-no-existe.supabase.co:6543/postgres" } as unknown as NodeJS.ProcessEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let o = "";
      p.stdout.on("data", (d) => (o += d));
      p.stderr.on("data", (d) => (o += d));
      p.on("close", () => resolve(o));
    });
    expect(out).toContain("select cron.schedule(");
    expect(out).toContain("https://portal.ejemplo.pe/api/cron/avisos");
    expect(out).toContain("Vercel Schedules");
    expect(out).toContain("cuando alguien usa el portal o el bot");
    expect(out).not.toContain("Escribe en:");
  }, 60_000);
});
