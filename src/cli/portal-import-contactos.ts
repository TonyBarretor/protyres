/**
 * Corrida N: importa contactos de clientes (RUC, razón social, nombre, cargo, correo, celular; los nombres de columna
 * pueden variar) desde un Excel (.xlsx) o CSV. Actualiza sin duplicar: misma empresa y mismo correo, celular o nombre =
 * se completa el contacto guardado. El archivo tiene correos de clientes: va bajo data/ (ignorado por git), nunca en el repo.
 *
 *   npm run portal:import-contactos -- data/contactos-clientes.xlsx              escribe en Postgres (DATABASE_URL) o en data/portal-store.json
 *   npm run portal:import-contactos -- data/contactos-clientes.xlsx --dry-run    solo dice qué haría
 *   npm run portal:import-contactos -- data/contactos.csv --json                  fuerza el store JSON local (igual que PORTAL_STORE=json)
 */
import "./env";
import { guardWrite } from "../lib/db-target";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { getPortalStore } from "../lib/portal/store";
import { importContacts, importSummary, readContactsFile } from "../lib/portal/survey/valor/contacts-import";
import { FUENTE, recordLoadSafely } from "../lib/portal/datos/loads";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    file: { type: "string" },
    "dry-run": { type: "boolean", default: false },
    json: { type: "boolean", default: false },
  },
});

async function main(): Promise<void> {
  const file = values.file ?? positionals[0];
  if (!file) throw new Error("Uso: npm run portal:import-contactos -- <archivo.xlsx|.csv> [--dry-run] [--json]");
  if (!fs.existsSync(file)) throw new Error(`No encuentro ${file}.`);
  if (values.json) process.env.PORTAL_STORE = "json";
  if (!values["dry-run"]) guardWrite({ stores: ["portal"], comando: "portal:import-contactos" });
  const parsed = await readContactsFile(fs.readFileSync(file), path.basename(file));
  if (parsed.error) throw new Error(parsed.error);
  const store = await getPortalStore();
  console.log(`Store: ${process.env.DATABASE_URL && process.env.PORTAL_STORE !== "json" ? "Postgres" : "JSON local"}${values["dry-run"] ? " (--dry-run: no escribe)" : ""}`);
  try {
    const r = await importContacts(store, parsed.rows, { dryRun: values["dry-run"] });
    console.log(importSummary(r));
    for (const d of r.desconocidas.slice(0, 30)) console.log(`  fila ${d.fila}: empresa no está en el portal (${d.ruc ?? d.razon ?? "?"})`);
    if (r.desconocidas.length > 30) console.log(`  … y ${r.desconocidas.length - 30} más`);
    // el motivo puede llevar el correo tal cual: no se muestra entero en la consola
    for (const x of r.invalidas.slice(0, 30)) console.log(`  fila ${x.fila}: ${x.motivo.replace(/\(([^)@]*)@[^)]*\)/, "($1@…)")}`);
    if (r.invalidas.length > 30) console.log(`  … y ${r.invalidas.length - 30} más`);
    if (!values["dry-run"]) {
      await store.flush();
      // corrida O: registro de cargas (Datos del sistema)
      await recordLoadSafely(store, { fuente: FUENTE.contactos, archivo: path.basename(file), filas: r.creados + r.actualizados, canal: "terminal" }, (m) => console.log(m));
    }
  } finally {
    await store.close();
  }
}

main().catch((e) => {
  console.error((e as Error).message ?? e);
  process.exit(1);
});
