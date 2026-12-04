/**
 * Corrida N — puerta de la encuesta de valor, hermana de la de entrega (../gate.ts, que le pasa estas rutas). La llama
 * src/proxy.ts antes de la página y de su server action (cada pregunta es un POST a la misma URL):
 *
 *   /encuesta/v/<token>  enlace personal: token con otra forma (no 43 caracteres base64url), /encuesta/v sola o una
 *                        subruta -> 404 sin tocar la base; límites por IP y por token
 *   /encuesta/valor      enlace general: límites solo por IP (no hay token); una subruta -> 404
 *   POST con Content-Length > publicInputs.maxValorBodyBytes -> 413
 *   GET/HEAD -> rateLimits.valorView; POST -> rateLimits.valorSubmit (buckets propios: no gasta los de la de entrega)
 *
 * La cabecera X-Robots-Tag la pone el proxy (también en estos rechazos). Nada aquí llama al modelo ni a Deepgram.
 *
 * Con JavaScript, el envío es una server action (cabecera next-action) que espera la respuesta de la acción, no HTML: el
 * 429/413 lleva además x-action-redirect a la misma pantalla con ?error=limite o ?error=tamano (Next navega ahí y la
 * persona ve el aviso junto a la pregunta; sin esto veía "An unexpected response was received from the server").
 */
import { page } from "../../auth/pages";
import { checkRateLimit, clientIp, publicInputsConfig, retryText, type RateLimitDeps } from "../../auth/rate-limit";
import { isSurveyTokenShape } from "../tokens";
import { GENERAL_SURVEY_PATH, VALUE_SURVEY_PATH } from "./tokens";

export const VALUE_SURVEY_ROBOTS = "noindex, nofollow";

const NOT_VALID = `<h1>Enlace no válido</h1><p>Revise que el enlace esté completo. Si el problema sigue, pida uno nuevo a su ejecutivo de 360 Tyres.</p>`;

/** true para /encuesta/valor(/...) y /encuesta/v(/...): las atiende esta puerta, no la de la encuesta de entrega. */
export function isValueSurveyPath(pathname: string): boolean {
  return pathname === GENERAL_SURVEY_PATH || pathname.startsWith(`${GENERAL_SURVEY_PATH}/`) || pathname === VALUE_SURVEY_PATH || pathname.startsWith(`${VALUE_SURVEY_PATH}/`);
}

/** La misma pantalla (ruta + ?p= y ?prueba=) con ?error=<code>, para x-action-redirect. */
function backWithError(url: URL, code: "limite" | "tamano"): string {
  const sp = new URLSearchParams(url.search);
  sp.set("error", code);
  return `${url.pathname}?${sp.toString()}`;
}

function isServerAction(req: Request): boolean {
  return req.method === "POST" && req.headers.has("next-action");
}

export async function valueSurveyGate(req: Request, deps: RateLimitDeps): Promise<Response | null> {
  const cfg = deps.config ?? publicInputsConfig();
  const url = new URL(req.url);
  const { pathname } = url;
  if (!isValueSurveyPath(pathname)) return null;
  let token: string | null = null;
  if (pathname.startsWith(GENERAL_SURVEY_PATH)) {
    if (pathname.replace(/\/$/, "") !== GENERAL_SURVEY_PATH) return page("Enlace no válido", NOT_VALID, 404);
  } else {
    const rest = pathname.slice(VALUE_SURVEY_PATH.length + 1).replace(/\/$/, "");
    // el token va crudo en la URL ([A-Za-z0-9_-]); cualquier otra cosa (larga, codificada, con "/") no es un enlace nuestro
    if (!rest || rest.length > cfg.maxTokenChars || !isSurveyTokenShape(rest)) return page("Enlace no válido", NOT_VALID, 404);
    token = rest;
  }
  const isPost = req.method === "POST";
  if (isPost) {
    const len = Number(req.headers.get("content-length") ?? "");
    if (Number.isFinite(len) && len > cfg.maxValorBodyBytes) {
      const extra: Record<string, string> = isServerAction(req) ? { "x-action-redirect": backWithError(url, "tamano") } : {};
      return page("Respuesta demasiado grande", `<h1>Respuesta demasiado grande</h1><p>Acorte su comentario y vuelva a enviarla.</p>`, 413, extra);
    }
  }
  const r = await checkRateLimit({ ...deps, config: cfg }, isPost ? "valorSubmit" : "valorView", { ip: clientIp(req.headers), token });
  if (r.ok) return null;
  return page(
    "Demasiados intentos",
    `<h1>Demasiados intentos</h1><p>Recibimos muchas solicitudes con este enlace o desde esta conexión. Sus respuestas ya guardadas no se pierden: vuelva a intentarlo en unos ${retryText(r.retryAfterSec)}.</p>`,
    429,
    { "retry-after": String(r.retryAfterSec), ...(isServerAction(req) ? { "x-action-redirect": backWithError(url, "limite") } : {}) },
  );
}
