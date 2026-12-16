/**
 * Corrida S, parte 2 — /r/<token>: límite de intentos (en el proxy, con 429 de verdad) para abrir (enlaceView) y confirmar
 * (enlaceSubmit), token con otra forma rechazado sin tocar la base, cuerpo máximo, y cabeceras noindex/no-store/no-referrer
 * en todas las respuestas, también las de error.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { loadPortalConfig } from "../config";
import { JsonPortalStore, __setPortalStoreForTests } from "../store";
import type { PortalStore } from "../store/types";
import { firmarEnlace } from "./enlaces";
import { ENLACE_MAX_BODY, enlaceGate } from "./resolver-gate";
import { proxy } from "@/proxy";

const env = { PORTAL_SESSION_SECRET: "test-secret-0123456789abcdef" };
const cfg = loadPortalConfig().publicInputs;
const BASE = "https://portal.example.pe/r";

let store: JsonPortalStore;
beforeEach(() => {
  store = JsonPortalStore.memory();
});

let n = 0;
const token = () => firmarEnlace({ u: 1, k: `na:${++n}`, a: "hecho", vence: new Date(Date.now() + 3600_000) }, env);
const deps = (s: PortalStore = store) => ({ store: s, env, config: cfg, log: () => undefined });
const view = (t: string, ip = "190.1.1.1") => new Request(`${BASE}/${t}`, { headers: { "x-forwarded-for": ip } });
const submit = (t: string, ip = "190.1.1.1", extra: Record<string, string> = {}) =>
  new Request(`${BASE}/${t}`, { method: "POST", body: "motivo=no_llegue", headers: { "x-forwarded-for": ip, "content-type": "application/x-www-form-urlencoded", ...extra } });

function headersOk(res: Response) {
  expect(res.headers.get("x-robots-tag")).toContain("noindex");
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  expect(res.headers.get("set-cookie")).toBeNull();
}

describe("enlaceGate", () => {
  it("abrir: pasa hasta perToken y luego 429 en español con Retry-After; otro enlace sigue", async () => {
    const t = token();
    const max = cfg.rateLimits.enlaceView.perToken!;
    for (let i = 0; i < max; i++) expect(await enlaceGate(view(t, `190.0.0.${i}`), deps())).toBeNull();
    const res = (await enlaceGate(view(t, "190.0.1.1"), deps()))!;
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
    expect(await res.text()).toContain("Demasiados intentos");
    headersOk(res);
    expect(await enlaceGate(view(token(), "190.0.1.1"), deps())).toBeNull();
  });

  it("confirmar: perToken propio (aparte de abrir)", async () => {
    const t = token();
    const max = cfg.rateLimits.enlaceSubmit.perToken!;
    for (let i = 0; i < max; i++) expect(await enlaceGate(submit(t, `191.0.0.${i}`), deps())).toBeNull();
    expect((await enlaceGate(submit(t, "191.0.1.1"), deps()))?.status).toBe(429);
    expect(await enlaceGate(view(t, "191.0.1.1"), deps())).toBeNull();
  });

  it("por IP: muchos enlaces distintos desde la misma IP se bloquean al pasar perIp", async () => {
    const max = cfg.rateLimits.enlaceView.perIp;
    for (let i = 0; i < max; i++) expect(await enlaceGate(view(token(), "192.0.0.1"), deps())).toBeNull();
    expect((await enlaceGate(view(token(), "192.0.0.1"), deps()))?.status).toBe(429);
    expect(await enlaceGate(view(token(), "192.0.0.2"), deps())).toBeNull();
  });

  it("token con otra forma o enorme: 404 sin tocar la base, con las cabeceras", async () => {
    const calls: string[] = [];
    const spy = { hitRateLimit: async () => (calls.push("hit"), { count: 0 }) } as unknown as PortalStore;
    for (const bad of ["x".repeat(5000), "sinpunto", "a.b.c", "a%3Cb.c", ""]) {
      const res = await enlaceGate(view(bad), deps(spy));
      expect(res?.status, bad).toBe(404);
      headersOk(res!);
    }
    expect(calls).toEqual([]);
  });

  it("POST con cuerpo declarado mayor que el máximo: 413", async () => {
    const res = await enlaceGate(submit(token(), "193.0.0.1", { "content-length": String(ENLACE_MAX_BODY + 1) }), deps());
    expect(res?.status).toBe(413);
  });
});

describe("proxy: /r pasa por la puerta", () => {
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

  it("deja seguir con las cabeceras y sin cookie; al pasar el máximo de confirmaciones, 429 de verdad", async () => {
    const t = token();
    const max = cfg.rateLimits.enlaceSubmit.perToken!;
    for (let i = 0; i < max; i++) {
      const res = await proxy(new NextRequest(`${BASE}/${t}`, { method: "POST", body: "", headers: { "x-forwarded-for": `194.1.0.${i}`, cookie: "portal_session=abc" } }));
      expect(res.status).toBe(200);
      expect(res.headers.get("x-middleware-next")).toBe("1");
      headersOk(res);
    }
    const res = await proxy(new NextRequest(`${BASE}/${t}`, { method: "POST", body: "", headers: { "x-forwarded-for": "194.1.1.1" } }));
    expect(res.status).toBe(429);
    headersOk(res);
  });

  it("GET: 429 al pasar perToken de enlaceView", async () => {
    const t = token();
    const max = cfg.rateLimits.enlaceView.perToken!;
    for (let i = 0; i < max; i++) expect((await proxy(new NextRequest(`${BASE}/${t}`, { headers: { "x-forwarded-for": `194.2.0.${i}` } }))).status).toBe(200);
    expect((await proxy(new NextRequest(`${BASE}/${t}`, { headers: { "x-forwarded-for": "194.2.1.1" } }))).status).toBe(429);
  });

  it("/portal sin cookie sigue yendo al login", async () => {
    const res = await proxy(new NextRequest("https://portal.example.pe/portal/agenda"));
    expect(res.status).toBe(307);
  });
});
