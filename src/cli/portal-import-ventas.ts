/**
 * Corrida O: carga el reporte de ventas de Odoo (.xlsx) por terminal, con el MISMO importador que "Subir ventas" del
 * portal (src/lib/portal/sales/import.ts): vista previa, guardado por clave de línea (una recarga actualiza sin duplicar
 * y sin tocar el cliente final asignado), historial de la carga, recálculo del puntaje y de Match Venta.
 *
 *   npm run portal:import-ventas -- data/referencia-360tyres/Reporte_Ventas_01-2025_hasta_11-2026.xlsx --dry-run
 *   npm run portal:import-ventas -- <archivo.xlsx> --como "Tony Barreto"      guarda (a nombre de ese usuario del portal)
 *   ... --json                                                                fuerza el store JSON local
 *
 * --dry-run solo lee (vista previa: lo mismo que muestra la pantalla antes de confirmar). Sin --como, la carga queda a
 * nombre del primer administrador activo. Solo el formato de Odoo (el formato simple se sube desde el portal).
 */
import "./env";
import { guardWrite } from "../lib/db-target";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { commitOdooUpload, previewOdooUpload } from "../lib/portal/sales/import";
import { readSalesXlsx } from "../lib/portal/sales/xlsx";
import { getPortalStore } from "../lib/portal/store";
import { priceSizesSource } from "../lib/store/price-sizes";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { "dry-run": { type: "boolean", default: false }, json: { type: "boolean", default: false }, como: { type: "string" } },
});

const n = (x: number) => x.toLocaleString("es-PE");

async function main(): Promise<void> {
  const file = positionals[0];
  if (!file) throw new Error("Uso: npm run portal:import-ventas -- <reporte.xlsx> [--dry-run] [--como \"Nombre\"] [--json]");
  if (!fs.existsSync(file)) throw new Error(`No encuentro ${file}.`);
  if (values.json) process.env.PORTAL_STORE = "json";
  if (!values["dry-run"]) guardWrite({ stores: ["portal"], comando: "portal:import-ventas" });
  const store = await getPortalStore();
  console.log(`Store: ${process.env.DATABASE_URL && process.env.PORTAL_STORE !== "json" ? "Postgres" : "JSON local"}${values["dry-run"] ? " (--dry-run: no escribe)" : ""}`);
  const buf = fs.readFileSync(file);
  const users = await store.listUsers();
  const r = await readSalesXlsx(buf, { users });
  if (r.formato !== "odoo" || !r.odoo) throw new Error("No es un reporte de ventas de Odoo (el formato simple se sube desde el portal).");
  const stats = await previewOdooUpload(store, r.odoo);
  console.log(`${path.basename(file)} · hoja ${r.sheet} · ${n(stats.lineas)} líneas · ${stats.desde} a ${stats.hasta}`);
  console.log(`Neumáticos netos: ${n(stats.neumaticosNetos)} (vendidos ${n(stats.neumaticosVendidos)}, notas de crédito ${n(stats.notasCredito.neumaticos)})`);
  console.log(`Anuladas: ${n(stats.excluidas.lineas)} líneas · clientes RUC ${n(stats.clientes.ruc)}, DNI ${n(stats.clientes.dni)} · en el padrón ${n(stats.empresas.enPadron)}, fuera ${n(stats.empresas.fueraDelPadron)}`);
  console.log(`Líneas nuevas ${n(stats.lineasNuevas)}, ya guardadas ${n(stats.lineasExistentes)} · errores de lectura ${n(r.errors.length)} · advertencias ${n(stats.advertencias.length)}`);
  if (values["dry-run"]) return;
  const como = values.como?.trim().toLowerCase();
  const user = como ? users.find((u) => u.activo && u.nombre.toLowerCase() === como) : users.find((u) => u.activo && u.rol === "admin");
  if (!user) throw new Error(como ? `No hay un usuario activo llamado «${values.como}».` : "No hay un administrador activo a cuyo nombre registrar la carga (usa --como).");
  const hash = createHash("sha256").update(buf).digest("hex");
  const res = await commitOdooUpload({ store, parsed: r.odoo, fileName: path.basename(file), hash, user, stats, prices: priceSizesSource, log: (m) => console.log(m) });
  console.log(`Guardado a nombre de ${user.nombre}: ${n(res.inserted)} líneas nuevas, ${n(res.updated)} actualizadas; puntaje recalculado en ${n(res.empresasRecalculadas)} empresas.`);
}

main()
  .then(() => process.exit(0))
  .catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
