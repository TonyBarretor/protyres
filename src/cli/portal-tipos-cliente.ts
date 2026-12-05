/**
 * Corrida P (2b): cuántas empresas quedan en cada tipo de cliente sugerido (y confirmado), con ejemplos por tipo: todas
 * las del portal y, aparte, las que tienen ventas reales. Solo lee (no escribe nada, por eso no pasa por guardWrite).
 * Funciona también contra una base sin la migración de la corrida P: sin la columna del tipo confirmado, todas cuentan
 * como "sin confirmar".
 *
 *   npm run portal:tipos-cliente                 Postgres (DATABASE_URL) o data/portal-store.json
 *   npm run portal:tipos-cliente -- --json       fuerza el store JSON local
 *   npm run portal:tipos-cliente -- --ejemplos 8 ejemplos por tipo (por defecto 5)
 */
import "./env";
import { parseArgs } from "node:util";
import { contarTipos, formatTipos } from "../lib/portal/match/informes";
import { loadSalesSettings } from "../lib/portal/sales/config";
import { loadSondeoConfig } from "../lib/portal/sondeo/config";
import { getPortalStore } from "../lib/portal/store";
import type { SalesClientRow } from "../lib/portal/store/types";

const { values } = parseArgs({ options: { json: { type: "boolean", default: false }, ejemplos: { type: "string", default: "5" } } });

async function main(): Promise<void> {
  if (values.json) process.env.PORTAL_STORE = "json";
  const store = await getPortalStore();
  try {
    console.log(`Store: ${process.env.DATABASE_URL && process.env.PORTAL_STORE !== "json" ? "Postgres" : "JSON local"} (solo lectura)`);
    const cfg = loadSondeoConfig().tipoCliente;
    const leasingRucs = loadSalesSettings().leasingRucs;
    const ejemplos = Math.max(0, Math.min(50, Number.parseInt(values.ejemplos ?? "5", 10) || 5));
    // matchInputs lee el tipo confirmado sin nombrar la columna: en una base sin la migración nueva sale null
    const [companies, ventasRows] = await Promise.all([store.matchInputs(), store.salesByClient().catch(() => [] as SalesClientRow[])]);
    const ventas = new Map(ventasRows.map((r) => [r.ruc, r]));
    console.log(formatTipos("Todas las empresas del portal", contarTipos(companies, ventas, { leasingRucs, cfg, ejemplos })));
    console.log("");
    const conVentas = companies.filter((c) => (ventas.get(c.ruc)?.lineas ?? 0) > 0);
    console.log(formatTipos("Empresas con ventas reales", contarTipos(conVentas, ventas, { leasingRucs, cfg, ejemplos }), { conEjemplos: ejemplos > 0 }));
    const enPortal = new Set(companies.map((c) => c.ruc));
    const fuera = ventasRows.filter((r) => r.docCliente === "ruc" && r.lineas > 0 && !enPortal.has(r.ruc)).length;
    if (fuera) console.log(`\n${fuera} clientes con ventas (RUC) no están como empresa en el portal: no tienen tipo hasta que se agreguen.`);
    console.log(`\nPor defecto Match Venta, "mejores" y el avance del paso 1 se aplican a: ${cfg.porDefecto.join(", ")}.`);
  } finally {
    await store.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
