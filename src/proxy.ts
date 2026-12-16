/**
 * Proxy de Next 16 (antes "middleware"). Comprobación barata y optimista para /portal/**: sin cookie de sesión se va a
 * /portal/login (la entrada con el botón "Pedir enlace por WhatsApp"); con cookie, se renueva su vencimiento. La validación real de la sesión la hace requireUser()
 * (src/lib/portal/auth/session.ts) en el servidor. El resto de la app (webhook, API, home) no pasa por aquí.
 *
 * Corrida E, punto 5: /encuesta/<token> (página pública y el POST de su server action) pasa por surveyGate: límite de
 * intentos por IP y por token, token absurdo y cuerpo enorme, con 429/404/413 de verdad (una página no puede fijar el estado).
 * Corrida N: /encuesta/valor y /encuesta/v/<token> (encuesta de valor) pasan por su puerta (survey/valor/gate.ts, a la
 * que deriva surveyGate) y llevan X-Robots-Tag noindex.
 * Corrida S: /r/<token> (enlace de un toque de los correos de recordatorio) pasa por enlaceGate (avisos/resolver-gate.ts):
 * GET → enlaceView, POST → enlaceSubmit, con 429 de verdad; toda respuesta lleva noindex, no-store y no-referrer, y nunca
 * toca la cookie de sesión (el enlace no da sesión).
 */
import { NextResponse, type NextRequest } from "next/server";
import { LOGIN_PATH, SESSION_COOKIE } from "./lib/portal/auth/constants";
import { sessionTtlMs } from "./lib/portal/auth/access";
import { proxyRateLimitStore } from "./lib/portal/auth/rate-limit";
import { sessionCookie } from "./lib/portal/auth/tokens";
import { surveyGate } from "./lib/portal/survey/gate";
import { enlaceGate, enlaceHeaders, isEnlacePath } from "./lib/portal/avisos/resolver-gate";
import { SURVEY_PATH } from "./lib/portal/survey/tokens";
import { isValueSurveyPath, VALUE_SURVEY_ROBOTS } from "./lib/portal/survey/valor/gate";

/** Corrida R: con PORTAL_PERF, cabecera Server-Timing (lo que cuesta este paso) y la ruta para el registro [perf]. */
function timed(res: Response, t0: number): Response {
  if (process.env.PORTAL_PERF && process.env.PORTAL_PERF !== "0") res.headers.set("server-timing", `proxy;dur=${Math.round((performance.now() - t0) * 10) / 10}`);
  return res;
}

function next(request: NextRequest): NextResponse {
  if (!process.env.PORTAL_PERF || process.env.PORTAL_PERF === "0") return NextResponse.next();
  const headers = new Headers(request.headers);
  headers.set("x-perf-path", request.nextUrl.pathname);
  return NextResponse.next({ request: { headers } });
}

export async function proxy(request: NextRequest) {
  const t0 = performance.now();
  return timed(await route(request), t0);
}

async function route(request: NextRequest): Promise<Response> {
  const { pathname } = request.nextUrl;
  if (pathname.startsWith(`${SURVEY_PATH}/`)) {
    const res = (await surveyGate(request, { store: proxyRateLimitStore })) ?? NextResponse.next();
    // corrida N: la encuesta de valor (enlace general y personal) nunca en buscadores, tampoco sus páginas de error
    if (isValueSurveyPath(pathname)) res.headers.set("x-robots-tag", VALUE_SURVEY_ROBOTS);
    return res;
  }
  if (isEnlacePath(pathname)) return enlaceHeaders((await enlaceGate(request, { store: proxyRateLimitStore })) ?? NextResponse.next());
  if (pathname === LOGIN_PATH || pathname.startsWith(`${LOGIN_PATH}/`)) return next(request);
  const session = request.cookies.get(SESSION_COOKIE)?.value;
  if (session) {
    // hotfix login 2: la cookie se renueva con cada visita (mismo valor y atributos, access.sessionDays desde ahora); la
    // sesión en la base la renueva requireUser(). Si la sesión ya no vale, requireUser lleva a la entrada igual.
    const res = next(request);
    const c = sessionCookie({ cookieValue: session, expiresAt: new Date(Date.now() + sessionTtlMs()) });
    res.cookies.set(c.name, c.value, c.options);
    return res;
  }
  // hotfix login (18/11): sin cookie (el navegador no la guardó o no la mandó): que quede en los registros
  console.log(`[portal] ${pathname} sin cookie de sesión: a la entrada`);
  const url = request.nextUrl.clone();
  url.pathname = LOGIN_PATH;
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/portal", "/portal/:path*", "/encuesta/:path*", "/r/:path*"],
};
