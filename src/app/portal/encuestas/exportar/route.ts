/**
 * GET /portal/encuestas/exportar -> Excel con las respuestas de la encuesta de valor (una fila por persona). Sin sesión ->
 * /portal/login. Alcance por rol (supervisor y administrador: todo; vendedor: sus clientes), los mismos filtros de segmento
 * que la pestaña Resultados (parámetros de la URL) y nunca las respuestas de prueba.
 * Corrida P: los datos de personas no salen en las exportaciones del vendedor: para él, las columnas "Nombre (inspección)" y
 * "Celular (inspección)" van vacías (en pantalla los sigue viendo para coordinar la inspección).
 */
import { NextResponse } from "next/server";
import { LOGIN_PATH } from "@/lib/portal/auth/constants";
import { getCurrentUser } from "@/lib/portal/auth/session";
import { getPortalStore } from "@/lib/portal/store";
import { loadValorConfig } from "@/lib/portal/survey/valor/config";
import { loadValorDataset } from "@/lib/portal/survey/valor/dataset";
import { canUseValueInvites } from "@/lib/portal/survey/valor/invites";
import { canExportCentro } from "@/lib/portal/centro/permisos";
import type { ValorItem } from "@/lib/portal/survey/valor/dataset";
import { buildValorWorkbook, valorExportFileName } from "@/lib/portal/survey/valor/export";
import { applySegment, parseSegment } from "@/lib/portal/survey/valor/segments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL(LOGIN_PATH, req.url));
  if (!canUseValueInvites(user)) return new Response("Tu rol no ve la encuesta de valor.", { status: 403 });
  const store = await getPortalStore();
  const cfg = loadValorConfig();
  const ds = await loadValorDataset(store, user);
  const seg = parseSegment(Object.fromEntries(new URL(req.url).searchParams));
  if (ds.scope === "propio") delete seg.vendedor;
  const items = applySegment(ds.items, seg);
  // corrida M: la atención del asesor solo en el Excel del supervisor y del administrador
  const buf = await buildValorWorkbook(canExportCentro(user) ? items : items.map(sinPersonas), cfg, ds.users, { atencion: ds.scope === "todo" });
  return new Response(new Uint8Array(buf), {
    status: 200,
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${valorExportFileName(new Date())}"`,
      "content-length": String(buf.length),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

/** La respuesta sin el nombre ni el celular que dejó para la inspección (exportación del vendedor). */
function sinPersonas(it: ValorItem): ValorItem {
  const { inspeccionNombre: _n, inspeccionCelular: _c, ...answers } = it.r.answers;
  return { ...it, r: { ...it.r, answers } };
}
