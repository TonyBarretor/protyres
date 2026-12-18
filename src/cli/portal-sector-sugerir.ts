/**
 * Corrida U (4): calcula el sector del cliente sugerido de todas las empresas con las reglas de config/portal.json → sector
 * (sondeo > razón social > clase de vehículo del padrón > padrón de pasajeros) y reporta cuántas quedan por sector y
 * cuántas sin clasificar. El confirmado (por alguien en la ficha o el bot) no se toca y manda en el recuento. Solo escribe
 * las que cambian (companies.sector_sugerido y su motivo; hace falta la migración de la corrida U).
 *
 *   npm run portal:sector-sugerir -- --dry-run                       solo calcula y reporta (no escribe; no pide permiso)
 *   npm run portal:sector-sugerir -- --dry-run --base-temporal <dir>  ensayo sobre <dir>/portal-store.json (una copia)
 *   npm run portal:sector-sugerir                                    escribe en Postgres (DATABASE_URL) o data/portal-store.json
 *   npm run portal:sector-sugerir -- --produccion                    escribir en la base de producción (guardWrite)
 *   npm run portal:sector-sugerir -- --ejemplos 5                    ejemplos por sector (por defecto 3)
 */
import "./env";
import { parseArgs } from "node:util";
import { guardWrite } from "../lib/db-target";
import { loadPortalConfig } from "../lib/portal/config";
import { calcularSectores, filasSugeridas, formatSectores } from "../lib/portal/sector/service";
import { getPortalStore } from "../lib/portal/store";

const { values } = parseArgs({
  options: {
    "dry-run": { type: "boolean", default: false },
    ejemplos: { type: "string", default: "3" },
  },
});

async function main(): Promise<void> {
  const dryRun = values["dry-run"];
  if (!dryRun) guardWrite({ stores: ["portal"], comando: "portal:sector-sugerir" });
  const cfg = loadPortalConfig().sector;
  const ejemplos = Math.max(0, Math.min(50, Number.parseInt(values.ejemplos ?? "3", 10) || 0));
  const store = await getPortalStore();
  try {
    console.log(`Store: ${process.env.DATABASE_URL && process.env.PORTAL_STORE !== "json" ? "Postgres" : "JSON local"}${dryRun ? " (solo lectura)" : ""}`);
    const rep = await calcularSectores(store, cfg);
    let escritas = 0;
    if (!dryRun) {
      escritas = await store.setSectoresSugeridos(filasSugeridas(rep));
      await store.flush();
    }
    console.log(formatSectores(rep, { cfg, dryRun, ejemplos, escritas }));
  } finally {
    await store.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
