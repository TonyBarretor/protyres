/**
 * Corrida R — sesión de medición para `npm run perf:portal` contra la base real SIN escribir en ella (iniciar sesión
 * escribe una fila en portal_sessions). Solo vale si se cumplen las cuatro:
 *  - PORTAL_SOLO_LECTURA=1 (src/lib/store/pg-options.ts rechaza toda escritura antes de salir),
 *  - no es el despliegue de producción de Vercel (VERCEL_ENV distinto de "production"),
 *  - PORTAL_PERF_TOKEN tiene al menos 32 caracteres y la cookie de sesión es exactamente ese valor,
 *  - PORTAL_PERF_USER es el id de un usuario (activo) del portal.
 * Se pone solo en un despliegue de vista previa (`vercel deploy --env ...`, no en las variables del proyecto) o en un
 * servidor local.
 */
import { timingSafeEqual } from "node:crypto";

export function perfSessionUserId(cookieValue: string, env: NodeJS.ProcessEnv = process.env): number | null {
  const token = env.PORTAL_PERF_TOKEN ?? "";
  if (env.PORTAL_SOLO_LECTURA !== "1" || env.VERCEL_ENV === "production" || token.length < 32) return null;
  const a = Buffer.from(cookieValue);
  const b = Buffer.from(token);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const id = Number(env.PORTAL_PERF_USER);
  return Number.isInteger(id) && id > 0 ? id : null;
}
