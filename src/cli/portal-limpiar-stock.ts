/**
 * Limpieza única del stock propio (ver src/lib/store/stock-cleanup.ts): pone en 0 los productos de stock de archivos
 * anteriores al último PDF (en producción, 23 filas de los PDF del 05/10 y del 17/11) y borra las filas del "proveedor"
 * `es un formato de cotización` (la Cotizacion 443.xlsx cargada como lista el 15/10; 3 filas).
 *
 *   npm run portal:limpiar-stock                                             vista previa: lista y no cambia nada
 *   npm run portal:limpiar-stock -- --aplicar --filas-stock 23 --filas-basura 3
 *
 * --aplicar exige --filas-stock y --filas-basura: si lo que encuentra no coincide (alguien cargó stock entre la vista
 * previa y la ejecución), no cambia nada. Después recalcula Match Venta (apaga con aviso las prioridades que quedan en 0).
 * Usa la base de DATABASE_URL (o el store JSON local sin ella).
 */
import "./env";
import { dbTarget, guardWrite } from "../lib/db-target";
import { parseArgs } from "node:util";
import { getStore } from "../lib/store";
import { recalcMatchAfterStockLoad } from "../lib/portal/match/recalc";
import { getPortalStore } from "../lib/portal/store";
import { stockRowLabel, stockUnitsOf } from "../lib/store/own-stock-load";
import { applyStockCleanup, planStockCleanup } from "../lib/store/stock-cleanup";

const { values } = parseArgs({
  options: { aplicar: { type: "boolean", default: false }, "filas-stock": { type: "string" }, "filas-basura": { type: "string" } },
});

const n = (x: number) => x.toLocaleString("es-PE");
const dmy = (iso: string) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "—");

async function main(): Promise<void> {
  if (values.aplicar) guardWrite({ stores: ["precios", "portal"], comando: "portal:limpiar-stock" });
  const store = await getStore();
  console.log(`Base: ${dbTarget("precios").label}${values.aplicar ? "" : " · vista previa: no cambia nada"}`);
  const plan = planStockCleanup(await store.allRows());
  if (!plan.latest) console.log("\nNo hay stock propio cargado.");
  else console.log(`\nÚltimo PDF de stock: ${plan.latest.sourceRef} (stock del ${dmy(plan.latest.fecha)}, ${n(plan.latest.filas)} filas): no se toca.`);

  const total = plan.viejas.reduce((k, f) => k + f.filas.length, 0);
  console.log(`\n1) Stock de archivos anteriores: ${n(total)} filas (${n(plan.aCero.length)} con stock, ${n(plan.aCero.reduce((k, r) => k + stockUnitsOf(r), 0))} unidades) -> quedan en 0`);
  for (const f of plan.viejas) {
    console.log(`   ${f.sourceRef} (stock del ${dmy(f.fecha)}): ${n(f.filas.length)} filas`);
    for (const r of f.filas) console.log(`     ${stockUnitsOf(r) > 0 ? `${String(stockUnitsOf(r)).padStart(4)} u.` : "  ya 0"}  ${stockRowLabel(r)}`);
  }
  console.log(`\n2) Filas del proveedor «${plan.junkProvider}»: ${n(plan.basura.length)} -> se borran`);
  for (const r of plan.basura) console.log(`     ${r.sourceRef} · ${r.description || stockRowLabel(r)}`);

  if (!values.aplicar) {
    console.log(`\nVista previa: no se cambió nada. Para aplicarlo:\n  npm run portal:limpiar-stock -- --aplicar --filas-stock ${total} --filas-basura ${plan.basura.length}`);
    return;
  }
  const want = { stock: Number(values["filas-stock"]), basura: Number(values["filas-basura"]) };
  if (!values["filas-stock"] || !values["filas-basura"] || !Number.isInteger(want.stock) || !Number.isInteger(want.basura))
    throw new Error("--aplicar necesita --filas-stock y --filas-basura (los números de la vista previa). No cambié nada.");
  if (want.stock !== total || want.basura !== plan.basura.length)
    throw new Error(`Esperaba ${want.stock} filas de stock y ${want.basura} de basura, pero hay ${total} y ${plan.basura.length}. No cambié nada: vuelve a mirar la vista previa.`);

  const r = await applyStockCleanup(store, plan);
  console.log(`\nListo: ${n(r.enCero)} productos quedaron en 0 (sin borrarse) y se borraron ${n(r.borradas)} filas de «${plan.junkProvider}».`);
  const portal = await getPortalStore();
  await recalcMatchAfterStockLoad(portal, store, (m) => console.log(m));
  await portal.flush();
}

main()
  .then(() => process.exit(0))
  .catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
