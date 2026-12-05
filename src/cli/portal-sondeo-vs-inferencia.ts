/**
 * Corrida P: por cada empresa con medidas confirmadas en el sondeo, las medidas inferidas del padrón frente a las
 * confirmadas, si coinciden y las llantas al año estimadas frente a las declaradas, con el resumen del acierto de la
 * inferencia. Solo lee (no escribe nada, por eso no pasa por guardWrite).
 *
 *   npm run portal:sondeo-vs-inferencia            Postgres (DATABASE_URL) o data/portal-store.json
 *   npm run portal:sondeo-vs-inferencia -- --json  fuerza el store JSON local
 */
import "./env";
import { parseArgs } from "node:util";
import { loadPortalConfig } from "../lib/portal/config";
import { compararSondeoInferencia, formatComparacion } from "../lib/portal/match/informes";
import { sondeoParaMatch } from "../lib/portal/match/sondeo";
import { getPortalStore } from "../lib/portal/store";

const { values } = parseArgs({ options: { json: { type: "boolean", default: false } } });

async function main(): Promise<void> {
  if (values.json) process.env.PORTAL_STORE = "json";
  const store = await getPortalStore();
  try {
    console.log(`Store: ${process.env.DATABASE_URL && process.env.PORTAL_STORE !== "json" ? "Postgres" : "JSON local"} (solo lectura)`);
    const sondeo = await sondeoParaMatch(store);
    const ids = [...sondeo].filter(([, s]) => s.medidas.length).map(([id]) => id);
    const companies = ids.length ? await store.matchInputs(ids) : [];
    console.log(formatComparacion(compararSondeoInferencia(companies, sondeo, loadPortalConfig().match)));
  } finally {
    await store.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
