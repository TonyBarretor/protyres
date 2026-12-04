/**
 * Corrida N: cuántos clientes reales (con ventas reales, sin demo) tienen correo o celular cargado para la encuesta de
 * valor, y cuántos no. Solo lee: no crea enlaces ni escribe nada. Misma lista que la pestaña Invitaciones de
 * /portal/encuestas vista por un supervisor.
 *
 *   npm run portal:encuesta-cobertura            Postgres (DATABASE_URL) o data/portal-store.json
 *   npm run portal:encuesta-cobertura -- --json  fuerza el store JSON local
 */
import "./env";
import { parseArgs } from "node:util";
import { getPortalStore } from "../lib/portal/store";
import type { PortalUser } from "../lib/portal/store/types";
import { contactCoverage, loadInviteData } from "../lib/portal/survey/valor/invites";

const { values } = parseArgs({ options: { json: { type: "boolean", default: false } } });

async function main(): Promise<void> {
  if (values.json) process.env.PORTAL_STORE = "json";
  const store = await getPortalStore();
  console.log(`Store: ${process.env.DATABASE_URL && process.env.PORTAL_STORE !== "json" ? "Postgres" : "JSON local"} (solo lectura)`);
  // supervisor ficticio: ve toda la cartera; sin enlaces (withLinks apagado) no se escribe nada
  const lector: PortalUser = { id: 0, nombre: "cobertura", whatsapp: null, rol: "supervisor", activo: true, createdAt: new Date() };
  const data = await loadInviteData(store, lector, { withLinks: false });
  const c = contactCoverage(data.rows);
  console.log(`Clientes reales en el portal: ${c.clientes}`);
  console.log(`  con correo o celular: ${c.conContacto} (correo ${c.conCorreo}, celular ${c.conCelular})`);
  console.log(`  sin ninguno:          ${c.sinContacto}`);
  console.log(`Clientes con ventas (RUC) que no están como empresa en el portal: ${data.sinEmpresa.length}`);
  console.log(`Clientes con DNI u otro documento (fuera de la encuesta): ${data.otrosDocumentos}`);
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
