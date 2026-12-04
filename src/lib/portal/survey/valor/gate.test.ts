/**
 * Corrida N — puerta de la encuesta de valor: /encuesta/v/<token> (enlace personal) y /encuesta/valor (enlace general).
 * Forma del token (404 sin tocar la base), cuerpo máximo (413), límites por IP y por token (429) con buckets propios,
 * X-Robots-Tag noindex; la encuesta de entrega (/encuesta/<token>) sigue con su puerta y sus límites.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { loadPortalConfig } from "../../config";
import { JsonPortalStore, __setPortalStoreForTests } from "../../store";
import type { PortalStore } from "../../store/types";
import { surveyGate } from "../gate";
import { newSurveyToken } from "../tokens";
import { isValueSurveyPath, valueSurveyGate } from "./gate";
import { proxy } from "@/proxy";

const env = { PORTAL_SESSION_SECRET: "test-secret-0123456789abcdef" };
const cfg = loadPortalConfig().publicInputs;
const ORIGIN = "https://portal.example.pe";

let store: JsonPortalStore;
beforeEach(() => {
  store = JsonPortalStore.memory();
});

const deps = (s: PortalStore = store) => ({ store: s, env, config: cfg, log: () => undefined });
const get = (path: string, ip = "190.1.1.1") => new Request(`${ORIGIN}${path}`, { headers: { "x-forwarded-for": ip } });
const post = (path: string, ip = "190.1.1.1", body = "op=paso", extra: Record<string, string> = {}) =>
  new Request(`${ORIGIN}${path}`, { method: "POST", body, headers: { "x-forwarded-for": ip, "content-type": "application/x-www-form-urlencoded", ...extra } });

function countingStore(inner: PortalStore): { store: PortalStore; calls: string[] } {
  const calls: string[] = [];
  const s = new Proxy(inner, {
    get(t, p, r) {
      const v = Reflect.get(t, p, r);
      if (typeof v !== "function") return v;
      return (...args: unknown[]) => {
        calls.push(String(p));
        return (v as (...a: unknown[]) => unknown).apply(t, args);
      };
    },
  });
  return { store: s, calls };
}

describe("isValueSurveyPath", () => {
  it("reconoce las rutas de la encuesta de valor y no las de entrega", () => {
    expect(isValueSurveyPath("/encuesta/valor")).toBe(true);
    expect(isValueSurveyPath("/encuesta/valor/")).toBe(true);
    expect(isValueSurveyPath("/encuesta/v/abc")).toBe(true);
    expect(isValueSurveyPath("/encuesta/v")).toBe(true);
    expect(isValueSurveyPath(`/encuesta/${newSurveyToken().token}`)).toBe(false);
    expect(isValueSurveyPath("/encuesta/valores")).toBe(false);
    expect(isValueSurveyPath("/portal")).toBe(false);
  });
});

describe("valueSurveyGate", () => {
  it("enlace general y personal con forma válida: pasan", async () => {
    expect(await valueSurveyGate(get("/encuesta/valor"), deps())).toBeNull();
    expect(await valueSurveyGate(post("/encuesta/valor"), deps())).toBeNull();
    expect(await valueSurveyGate(get(`/encuesta/v/${newSurveyToken().token}`), deps())).toBeNull();
  });

  it("token personal con otra forma, /encuesta/v sola o subrutas: 404 sin tocar la base", async () => {
    const { store: s, calls } = countingStore(store);
    for (const p of ["/encuesta/v/corto", `/encuesta/v/${"x".repeat(5000)}`, `/encuesta/v/${"a".repeat(42)}%3C`, "/encuesta/v", "/encuesta/v/", `/encuesta/v/${newSurveyToken().token}/otra`, "/encuesta/valor/x"]) {
      const res = await valueSurveyGate(get(p), deps(s));
      expect(res?.status, p).toBe(404);
    }
    expect(calls).toEqual([]);
  });

  it("cuerpo declarado mayor que maxValorBodyBytes: 413 sin tocar la base (personal y general)", async () => {
    const { store: s, calls } = countingStore(store);
    const body = "extranaria=" + "a".repeat(cfg.maxValorBodyBytes + 1);
    for (const p of ["/encuesta/valor", `/encuesta/v/${newSurveyToken().token}`]) {
      const res = await valueSurveyGate(post(p, "193.0.0.1", body, { "content-length": String(body.length) }), deps(s));
      expect(res?.status).toBe(413);
    }
    expect(calls).toEqual([]);
  });

  it("envíos por token: perToken de valorSubmit y luego 429; vistas cuentan aparte", async () => {
    const { token } = newSurveyToken();
    const max = cfg.rateLimits.valorSubmit.perToken!;
    for (let i = 0; i < max; i++) expect(await valueSurveyGate(post(`/encuesta/v/${token}`, `10.0.${Math.floor(i / 200)}.${i % 200}`), deps())).toBeNull();
    const res = await valueSurveyGate(post(`/encuesta/v/${token}`, "10.9.9.9"), deps());
    expect(res?.status).toBe(429);
    expect(res?.headers.get("retry-after")).toBeTruthy();
    expect(await res!.text()).toContain("Demasiados intentos");
    expect(await valueSurveyGate(get(`/encuesta/v/${token}`, "10.9.9.9"), deps())).toBeNull();
    expect(await valueSurveyGate(post(`/encuesta/v/${newSurveyToken().token}`, "10.9.9.9"), deps())).toBeNull();
  });

  it("vistas por IP en el enlace general: perIp de valorView y luego 429; otra IP sigue", async () => {
    const max = cfg.rateLimits.valorView.perIp;
    for (let i = 0; i < max; i++) expect(await valueSurveyGate(get("/encuesta/valor", "11.0.0.1"), deps())).toBeNull();
    expect((await valueSurveyGate(get("/encuesta/valor", "11.0.0.1"), deps()))?.status).toBe(429);
    expect(await valueSurveyGate(get("/encuesta/valor", "11.0.0.2"), deps())).toBeNull();
  });

  it("envíos por IP en el enlace general: perIp de valorSubmit", async () => {
    const max = cfg.rateLimits.valorSubmit.perIp;
    for (let i = 0; i < max; i++) expect(await valueSurveyGate(post("/encuesta/valor", "12.0.0.1"), deps())).toBeNull();
    expect((await valueSurveyGate(post("/encuesta/valor", "12.0.0.1"), deps()))?.status).toBe(429);
  });

  it("los límites alcanzan para una empresa: 8 personas tras la misma IP responden todo (15 envíos y 30 vistas cada una)", async () => {
    const { token } = newSurveyToken();
    for (let person = 0; person < 8; person++) {
      for (let i = 0; i < 15; i++) expect(await valueSurveyGate(post(`/encuesta/v/${token}`, "13.0.0.1"), deps())).toBeNull();
      for (let i = 0; i < 30; i++) expect(await valueSurveyGate(get(`/encuesta/v/${token}`, "13.0.0.1"), deps())).toBeNull();
    }
  });

  it("con JavaScript (server action, cabecera next-action) el 429 y el 413 llevan x-action-redirect a la misma pantalla con el error", async () => {
    // sin esto, el navegador con JS recibe HTML donde espera la respuesta de la acción y muestra "An unexpected response..."
    const { token } = newSurveyToken();
    const path = `/encuesta/v/${token}?p=3`;
    const max = cfg.rateLimits.valorSubmit.perToken!;
    for (let i = 0; i < max; i++) await valueSurveyGate(post(path, `16.0.${Math.floor(i / 200)}.${i % 200}`), deps());
    const res = await valueSurveyGate(post(path, "16.9.9.9", "op=paso", { "next-action": "abc123" }), deps());
    expect(res?.status).toBe(429);
    expect(res?.headers.get("x-action-redirect")).toBe(`/encuesta/v/${token}?p=3&error=limite`);
    const html = await valueSurveyGate(post(path, "16.9.9.9"), deps());
    expect(html?.headers.get("x-action-redirect")).toBeNull();
    expect(await html!.text()).toContain("Demasiados intentos");

    const body = "extranaria=" + "a".repeat(cfg.maxValorBodyBytes + 1);
    const big = await valueSurveyGate(post("/encuesta/valor?p=10&error=nps", "16.8.8.8", body, { "content-length": String(body.length), "next-action": "abc123" }), deps());
    expect(big?.status).toBe(413);
    expect(big?.headers.get("x-action-redirect")).toBe("/encuesta/valor?p=10&error=tamano");
  });

  it("la encuesta de valor no gasta los contadores de la de entrega (otros buckets)", async () => {
    for (let i = 0; i < cfg.rateLimits.surveyView.perIp + 5; i++) await valueSurveyGate(get("/encuesta/valor", "14.0.0.1"), deps());
    expect(await surveyGate(get(`/encuesta/${newSurveyToken().token}`, "14.0.0.1"), deps())).toBeNull();
  });
});

describe("surveyGate (entrega) deja pasar la encuesta de valor a su propia puerta", () => {
  it("/encuesta/valor y /encuesta/v/<token> ya no son 404 de la encuesta de entrega", async () => {
    expect(await surveyGate(get("/encuesta/valor"), deps())).toBeNull();
    expect(await surveyGate(get(`/encuesta/v/${newSurveyToken().token}`), deps())).toBeNull();
    expect((await surveyGate(get("/encuesta/v/corto"), deps()))?.status).toBe(404);
  });

  it("/encuesta/<token> de entrega: misma puerta (token absurdo 404, token válido pasa)", async () => {
    expect((await surveyGate(get("/encuesta/invalido"), deps()))?.status).toBe(404);
    expect(await surveyGate(get(`/encuesta/${newSurveyToken().token}`), deps())).toBeNull();
  });
});

describe("proxy", () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.PORTAL_SESSION_SECRET;
    process.env.PORTAL_SESSION_SECRET = env.PORTAL_SESSION_SECRET;
    __setPortalStoreForTests(store);
  });
  afterEach(() => {
    __setPortalStoreForTests(null);
    if (saved === undefined) delete process.env.PORTAL_SESSION_SECRET;
    else process.env.PORTAL_SESSION_SECRET = saved;
  });

  it("/encuesta/valor y /encuesta/v/<token>: siguen a la página con X-Robots-Tag noindex", async () => {
    for (const p of ["/encuesta/valor", `/encuesta/v/${newSurveyToken().token}`]) {
      const res = await proxy(new NextRequest(`${ORIGIN}${p}`, { headers: { "x-forwarded-for": "15.0.0.1" } }));
      expect(res.status, p).toBe(200);
      expect(res.headers.get("x-middleware-next")).toBe("1");
      expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    }
  });

  it("los rechazos de la puerta también llevan noindex", async () => {
    const res = await proxy(new NextRequest(`${ORIGIN}/encuesta/v/corto`, { headers: { "x-forwarded-for": "15.0.0.2" } }));
    expect(res.status).toBe(404);
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it("/encuesta/<token> de entrega sigue pasando como antes", async () => {
    const res = await proxy(new NextRequest(`${ORIGIN}/encuesta/${newSurveyToken().token}`, { headers: { "x-forwarded-for": "15.0.0.3" } }));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });
});
