import "dotenv/config";
import { applyTempBase, takeProductionFlag } from "../lib/db-target";

// --base-temporal <carpeta> (cualquier comando): store JSON en esa carpeta, sin DATABASE_URL. Va después de cargar .env.
const tempBase = applyTempBase();
if (tempBase) console.log(`Base temporal: ${tempBase} (store JSON; DATABASE_URL no se usa)`);
// --produccion (cualquier comando): permiso explícito para escribir en la base de producción (lo pide guardWrite)
takeProductionFlag();

export function fmtTable(rows: Record<string, string | number | null | undefined>[]): string {
  if (rows.length === 0) return "(sin filas)";
  const cols = Object.keys(rows[0]);
  const widths = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c] ?? "").length)));
  const line = (vals: (string | number | null | undefined)[]) => vals.map((v, i) => String(v ?? "").padEnd(widths[i])).join("  ");
  return [line(cols), line(widths.map((w) => "-".repeat(w))), ...rows.map((r) => line(cols.map((c) => r[c])))].join("\n");
}
