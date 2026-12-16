/**
 * Corrida S, parte 2 — puerta del enlace de un toque (/r/<token>). La llama src/proxy.ts antes de la ruta (GET y el POST
 * del botón), así puede responder 429/413/404 de verdad. Mismo patrón que la encuesta (survey/gate.ts):
 *
 *   token con otra forma (no "<payload>.<firma>" base64url o muy largo) -> 404 "Enlace no válido", sin tocar la base
 *   POST con Content-Length > MAX_BODY -> 413
 *   GET/HEAD -> cuenta en rateLimits.enlaceView; POST -> en rateLimits.enlaceSubmit (por IP y por token) -> 429
 *
 * Toda respuesta de /r lleva X-Robots-Tag noindex, Cache-Control no-store y Referrer-Policy no-referrer (ENLACE_HEADERS).
 * no-referrer sí sirve aquí (a diferencia del login y la encuesta, TOKEN_PAGE_REFERRER_POLICY): el botón es un formulario
 * normal a un route handler que no mira la cabecera Origin (el token firmado es la credencial), así que el `Origin: null`
 * que manda el navegador con esa política no rompe nada, y el token no sale ni en el Referer de "Abrir mi Agenda".
 */
import { page } from "../auth/pages";
import { checkRateLimit, clientIp, publicInputsConfig, retryText, type RateLimitDeps } from "../auth/rate-limit";
import { ENLACE_PATH } from "./enlaces";

/** El formulario más grande (No fui con fecha y hora) pesa menos de 200 bytes. */
export const ENLACE_MAX_BODY = 4096;
const MAX_TOKEN = 400;
const SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** Cabeceras de toda respuesta de /r (la página y las de la puerta). */
export const ENLACE_HEADERS: Readonly<Record<string, string>> = { "x-robots-tag": "noindex, nofollow", "cache-control": "no-store", "referrer-policy": "no-referrer" };

export function enlaceHeaders<R extends Response>(res: R): R {
  for (const [k, v] of Object.entries(ENLACE_HEADERS)) res.headers.set(k, v);
  return res;
}

export function isEnlacePath(pathname: string): boolean {
  return pathname === ENLACE_PATH || pathname.startsWith(`${ENLACE_PATH}/`);
}

const NOT_VALID = `<h1>Enlace no válido</h1><p>Revisa que el enlace esté completo, o abre tu <a href="/portal/agenda">Agenda</a>.</p>`;

export async function enlaceGate(req: Request, deps: RateLimitDeps): Promise<Response | null> {
  const cfg = deps.config ?? publicInputsConfig();
  const { pathname } = new URL(req.url);
  if (!pathname.startsWith(`${ENLACE_PATH}/`)) return null;
  const rest = pathname.slice(ENLACE_PATH.length + 1).replace(/\/$/, "");
  if (!rest || rest.length > MAX_TOKEN || !SHAPE.test(rest)) return page("Enlace no válido", NOT_VALID, 404, { ...ENLACE_HEADERS });
  const isPost = req.method === "POST";
  if (isPost) {
    const len = Number(req.headers.get("content-length") ?? "");
    if (Number.isFinite(len) && len > ENLACE_MAX_BODY) return page("Solicitud demasiado grande", `<h1>Solicitud demasiado grande</h1><p>Vuelve a abrir el enlace del correo.</p>`, 413, { ...ENLACE_HEADERS });
  }
  const r = await checkRateLimit({ ...deps, config: cfg }, isPost ? "enlaceSubmit" : "enlaceView", { ip: clientIp(req.headers), token: rest });
  if (r.ok) return null;
  return page(
    "Demasiados intentos",
    `<h1>Demasiados intentos</h1><p>Recibimos muchas solicitudes con este enlace o desde esta conexión. Vuelve a intentarlo en unos ${retryText(r.retryAfterSec)}, o abre tu <a href="/portal/agenda">Agenda</a>.</p>`,
    429,
    { ...ENLACE_HEADERS, "retry-after": String(r.retryAfterSec) },
  );
}
