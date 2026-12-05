/**
 * Corrida P, gestión — GET /portal/tablero/centro/exportar -> Excel con tres hojas: lugares, personas y sondeos. Solo
 * supervisor y administrador (canExportCentro, verificado aquí): vendedor y técnico reciben 403. Sin sesión ->
 * /portal/login. Parámetros: tipo (filtro de tipo de cliente; por defecto todos) y vendedor (id). Lleva nombres y
 * celulares: no se guarda en caché.
 */
import { NextResponse } from "next/server";
import { LOGIN_PATH } from "@/lib/portal/auth/constants";
import { getCurrentUser } from "@/lib/portal/auth/session";
import { canExportCentro } from "@/lib/portal/centro/permisos";
import { buildCentroWorkbook, centroExportFileName } from "@/lib/portal/dashboard/centro-export";
import { parseTipoFiltro } from "@/lib/portal/dashboard/tipo-filtro";
import { getPortalStore } from "@/lib/portal/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL(LOGIN_PATH, req.url));
  if (!canExportCentro(user)) return new Response("Solo el supervisor y el administrador descargan lugares, personas y sondeos.", { status: 403 });
  const params = Object.fromEntries(new URL(req.url).searchParams);
  const vendedor = Number(params.vendedor);
  const buf = await buildCentroWorkbook(await getPortalStore(), {
    filtro: parseTipoFiltro(params, "todos"),
    vendedorId: Number.isSafeInteger(vendedor) && vendedor > 0 ? vendedor : null,
  });
  return new Response(new Uint8Array(buf), {
    status: 200,
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${centroExportFileName(new Date())}"`,
      "content-length": String(buf.length),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
