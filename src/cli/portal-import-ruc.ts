/**
 * Corrida J (administrador): importa del padrón MTC (data/mtc/*.csv, los mismos CSV que `npm run portal:import-mtc`)
 * una o varias empresas puntuales por RUC, aunque tengan menos de 10 unidades (el import completo las deja fuera).
 * Trae la empresa con su flota vigente, llantas (dato MTC) y medida probable; si ya existía (creada a mano o de un
 * import anterior) se actualiza sin perder dueño, contactos, actividad, oportunidades ni vehículos cargados a mano.
 * Recalcula el puntaje solo de esas empresas.
 *
 *   npm run portal:import-ruc -- 20123456789                 escribe en Postgres (DATABASE_URL) o en data/portal-store.json
 *   npm run portal:import-ruc -- 20123456789 20987654321     varias
 *   npm run portal:import-ruc -- 20123456789 --dry-run       solo dice qué encontró
 *   npm run portal:import-ruc -- 20123456789 --json          fuerza el store JSON local (igual que PORTAL_STORE=json)
 *
 * Clientes con ventas reales que no están en el portal (from-sales.ts):
 *   npm run portal:import-ruc -- --desde-ventas --dry-run                    RUC de las ventas guardadas en la base
 *   npm run portal:import-ruc -- --ventas <reporte Odoo.xlsx> --dry-run     RUC del reporte de ventas (sin guardarlo)
 *   ... --crear-manuales [--como "Nombre"]   las que el MTC no trae se crean a mano (RUC y razón social, sin flota ni
 *                                            dueño; creadas a nombre de --como o del primer administrador activo)
 * En la base de producción, escribir exige --produccion (src/lib/db-target.ts).
 */
import "./env";
import { dbTarget, guardWrite } from "../lib/db-target";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadPortalConfig } from "../lib/portal/config";
import { formatImportSummary, importMtc } from "../lib/portal/mtc/import";
import { loadTyreRules } from "../lib/portal/mtc/inference";
import { recalcScoresSafely } from "../lib/portal/scoring/recalc";
import { recalcMatchSafely } from "../lib/portal/match/recalc";
import { getPortalStore } from "../lib/portal/store";
import type { PortalStore, PortalUser } from "../lib/portal/store/types";
import { getStore } from "../lib/store";
import { createSalesClients, planSalesClients, salesClients, type SalesClient } from "../lib/portal/companies/from-sales";
import { readSalesXlsx } from "../lib/portal/sales/xlsx";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "dry-run": { type: "boolean", default: false },
    json: { type: "boolean", default: false },
    "desde-ventas": { type: "boolean", default: false },
    ventas: { type: "string" },
    "crear-manuales": { type: "boolean", default: false },
    como: { type: "string" },
  },
});

const n = (x: number) => x.toLocaleString("es-PE");

async function main(): Promise<void> {
  let rucs = positionals.flatMap((p) => p.split(/[,\s]+/)).map((p) => p.replace(/\D/g, "")).filter(Boolean);
  const fromSales = values["desde-ventas"] || !!values.ventas;
  if (values.ventas && !fs.existsSync(values.ventas)) throw new Error(`No encuentro ${values.ventas}.`);
  if (!rucs.length && !fromSales) throw new Error("Uso: npm run portal:import-ruc -- <RUC> [<RUC> …] [--dry-run] [--json]  ·  o --desde-ventas / --ventas <reporte.xlsx>");
  const bad = rucs.filter((r) => r.length !== 11);
  if (bad.length) throw new Error(`RUC inválido (11 dígitos): ${bad.join(", ")}`);
  if (values.json) process.env.PORTAL_STORE = "json";
  if (!values["dry-run"]) guardWrite({ stores: ["portal"], comando: "portal:import-ruc" });
  const cfg = loadPortalConfig();
  const dir = path.resolve(process.cwd(), cfg.import.dir);
  if (!fs.existsSync(dir)) throw new Error(`No existe la carpeta del padrón: ${dir}`);
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith(".csv"))
    .sort()
    .map((f) => path.join(dir, f));
  if (!files.length) throw new Error(`No hay CSV del padrón en ${dir}`);

  const dryRun = values["dry-run"];
  // con --desde-ventas / --ventas hace falta leer el portal (qué empresas ya están) también en la vista previa
  const reader = fromSales || !dryRun ? await getPortalStore() : null;
  const store = dryRun ? null : reader;
  if (reader) console.log(`Base: ${dbTarget("portal").label}${dryRun ? " (vista previa: solo lee)" : ""}`);
  const t0 = Date.now();
  try {
    let pendientes: Map<string, SalesClient> | null = null;
    if (fromSales && reader) {
      const sales = values.ventas ? await salesFromXlsx(values.ventas, reader) : await reader.querySales({});
      const clientes = salesClients(sales);
      if (!clientes.length) throw new Error(values.ventas ? "El reporte no trae ventas reales con RUC." : "No hay ventas reales con RUC en la base (cárgalas antes o usa --ventas <reporte.xlsx>).");
      const plan = await planSalesClients(reader, clientes);
      console.log(`\nClientes con ventas reales (RUC de 11 dígitos, sin demo ni anuladas): ${n(clientes.length)} — fuente: ${values.ventas ? path.basename(values.ventas) : "ventas guardadas en la base"}`);
      console.log(`  ya están en el portal: ${n(plan.enPortal.length)}`);
      console.log(`  no están en el portal: ${n(plan.aImportar.length + plan.invalidos.length)}${plan.invalidos.length ? ` (${n(plan.invalidos.length)} con RUC inválido, no se importan)` : ""}`);
      for (const i of plan.invalidos) console.log(`    ✗ ${i.cliente.ruc} ${i.cliente.razonSocial}: ${i.problema}`);
      pendientes = new Map(plan.aImportar.map((c) => [c.ruc, c]));
      rucs = plan.aImportar.map((c) => c.ruc);
      if (!rucs.length) {
        console.log("\nNada que importar.");
        return;
      }
    }
    const summary = await importMtc({ files, config: cfg.import, rules: loadTyreRules(), store, dryRun, onlyRucs: rucs, log: (m) => console.log(m) });
    console.log("");
    console.log(formatImportSummary(summary));
    let creadas: number[] = [];
    if (pendientes) {
      const faltan = summary.faltantes.map((r) => pendientes!.get(r)!).filter(Boolean);
      console.log(`\nResultado: de ${n(rucs.length)} empresas con ventas que no están en el portal, ${n(rucs.length - faltan.length)} están en el padrón del MTC (data/mtc/) y ${n(faltan.length)} no.`);
      if (faltan.length) {
        console.log(`${values["crear-manuales"] ? (dryRun ? "Se crearían a mano" : "Se crean a mano") : "No están en el MTC (con --crear-manuales se crean a mano)"}: RUC y razón social, sin flota ni dueño`);
        for (const c of faltan) console.log(`    ${c.ruc} ${c.razonSocial || "(sin razón social: no se puede crear)"} · ${n(c.lineas)} líneas de venta`);
      }
      if (values["crear-manuales"] && store && faltan.length) {
        const user = await adminUser(store);
        const r = await createSalesClients(store, faltan, user.id);
        creadas = r.creadas.map((c) => c.id);
        console.log(`Creadas a mano: ${n(r.creadas.length)} (a nombre de ${user.nombre}, sin dueño)${r.yaExistian ? `; ya existían ${n(r.yaExistian)}` : ""}${r.sinNombre.length ? `; sin razón social, no creadas: ${r.sinNombre.map((c) => c.ruc).join(", ")}` : ""}`);
        summary.faltantes = summary.faltantes.filter((x) => !r.creadas.some((c) => c.ruc === x));
      }
    }
    if (store && (summary.empresas > 0 || creadas.length)) {
      const found = await store.getCompaniesByRucs(rucs);
      const prices = await getStore();
      await recalcScoresSafely(store, cfg.scoring, { companyIds: found.map((c) => c.id), prices, why: "import por RUC", log: (m) => console.log(m) });
      await recalcMatchSafely({ store, prices, why: "import por RUC", log: (m) => console.log(m) });
      await prices.close();
      if (found.length <= 30) for (const c of found) console.log(`${c.ruc} ${c.razonSocial}: ${c.unidades} unidades, ${c.llantasPiso} llantas en piso — /portal/empresas/${c.id}`);
      else console.log(`${n(found.length)} empresas en el portal ahora.`);
      await store.flush();
    }
    console.log(`\nListo en ${((Date.now() - t0) / 1000).toFixed(1)} s.`);
    if (summary.faltantes.length) process.exitCode = 2;
  } finally {
    await reader?.close();
  }
}

async function salesFromXlsx(file: string, store: PortalStore) {
  const r = await readSalesXlsx(fs.readFileSync(file), { users: await store.listUsers() });
  if (r.formato !== "odoo" || !r.odoo) throw new Error("No es un reporte de ventas de Odoo.");
  return r.odoo.rows;
}

async function adminUser(store: PortalStore): Promise<PortalUser> {
  const users = await store.listUsers();
  const como = values.como?.trim().toLowerCase();
  const user = como ? users.find((u) => u.activo && u.nombre.toLowerCase() === como) : users.find((u) => u.activo && u.rol === "admin");
  if (!user) throw new Error(como ? `No hay un usuario activo llamado «${values.como}».` : "No hay un administrador activo a cuyo nombre crear las empresas (usa --como).");
  return user;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
