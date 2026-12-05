/**
 * POST /portal/encuestas/invitaciones/exportar -> Excel (.xlsx) o CSV para combinar correspondencia: una fila por contacto de los
 * clientes marcados, con razón social, contacto, correo, celular, enlace personal (el mismo de ensureValueLink) y saludo.
 * Formulario: ids (separados por coma) y formato (xlsx | csv). Solo clientes del alcance del usuario (el vendedor, los
 * suyos); sin sesión -> /portal/login. Lleva correos de clientes: no se guarda en caché.
 * Corrida P: los datos de personas no salen en las exportaciones del vendedor: para él, una fila por cliente con su enlace
 * personal y el saludo general, con Contacto, Correo y Celular vacíos. En pantalla sigue invitando por contacto igual.
 */
import { NextResponse } from "next/server";
import { LOGIN_PATH } from "@/lib/portal/auth/constants";
import { getCurrentUser } from "@/lib/portal/auth/session";
import { PortalAuthConfigError } from "@/lib/portal/auth/tokens";
import { getPortalStore } from "@/lib/portal/store";
import { canUseValueInvites, loadInviteData, mergeCsv, mergeRows, mergeXlsx } from "@/lib/portal/survey/valor/invites";
import { canExportCentro } from "@/lib/portal/centro/permisos";
import { limaDateKey } from "@/lib/portal/ui/time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL(LOGIN_PATH, req.url), 303);
  if (!canUseValueInvites(user)) return new Response("Tu rol no envía la encuesta.", { status: 403 });
  const form = await req.formData();
  const wanted = new Set(
    String(form.get("ids") ?? "")
      .split(",")
      .map(Number)
      .filter((n) => Number.isSafeInteger(n) && n > 0),
  );
  if (!wanted.size) return new Response("Marque al menos un cliente.", { status: 400 });
  const csv = form.get("formato") === "csv";
  let rows;
  try {
    rows = (await loadInviteData(await getPortalStore(), user, { withLinks: true })).rows.filter((r) => wanted.has(r.companyId));
  } catch (err) {
    if (err instanceof PortalAuthConfigError) return new Response(err.message, { status: 500 });
    throw err;
  }
  const merge = mergeRows(canExportCentro(user) ? rows : rows.map((r) => ({ ...r, contacts: [] })));
  const name = `encuesta-valor-invitaciones-${limaDateKey(new Date())}.${csv ? "csv" : "xlsx"}`;
  const body = csv ? new TextEncoder().encode(mergeCsv(merge)) : new Uint8Array(await mergeXlsx(merge));
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": csv ? "text/csv; charset=utf-8" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${name}"`,
      "content-length": String(body.length),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
