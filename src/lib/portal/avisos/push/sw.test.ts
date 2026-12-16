/**
 * Corrida S, parte 4 — el service worker (public/sw.js) corrido en un sandbox con un `self` simulado: solo atiende
 * navegaciones a pantallas del portal (nunca /portal/login, /encuesta/**, /p/**, /api/**, /r/**, ni POST), nunca guarda
 * pantallas en la caché (solo la página sin conexión), muestra la notificación con sus botones y al tocarla abre el
 * portal en la tarea.
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const SRC = fs.readFileSync(path.resolve("public/sw.js"), "utf8");
const ORIGIN = "https://portal.ejemplo.pe";

type Handler = (e: unknown) => void;

function load() {
  const handlers: Record<string, Handler> = {};
  const puts: string[] = [];
  const added: string[] = [];
  const shown: { title: string; opts: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const navigated: string[] = [];
  let windows: { url: string; focus: () => Promise<unknown>; navigate: (u: string) => Promise<unknown> }[] = [];
  const cache = {
    add: async (r: { url: string } | string) => void added.push(typeof r === "string" ? r : r.url),
    put: async (r: { url: string } | string) => void puts.push(typeof r === "string" ? r : r.url),
  };
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (t: string, h: Handler) => (handlers[t] = h),
    skipWaiting: async () => undefined,
    registration: { showNotification: async (title: string, opts: Record<string, unknown>) => void shown.push({ title, opts }) },
    clients: {
      claim: async () => undefined,
      matchAll: async () => windows,
      openWindow: async (u: string) => void opened.push(u),
    },
  };
  class FakeRequest {
    url: string;
    constructor(u: string) {
      this.url = u;
    }
  }
  class FakeResponse {
    constructor(
      public body: string,
      public init: unknown,
    ) {}
  }
  const ctx = vm.createContext({
    self,
    URL,
    Request: FakeRequest,
    Response: FakeResponse,
    caches: { open: async () => cache, keys: async () => ["protyres-offline-v1", "protyres-viejo"], delete: async () => true, match: async (u: string) => ({ offline: u }) },
    fetch: async () => {
      throw new Error("sin red");
    },
  });
  vm.runInContext(SRC, ctx);
  return {
    handlers,
    puts,
    added,
    shown,
    opened,
    navigated,
    setWindows: (urls: string[]) => (windows = urls.map((url) => ({ url, focus: async () => null, navigate: async (u: string) => void navigated.push(u) }))),
  };
}

function fetchEvent(sw: ReturnType<typeof load>, url: string, method = "GET", mode = "navigate", origin = ORIGIN): Promise<unknown> | null {
  let responded: Promise<unknown> | null = null;
  sw.handlers.fetch({ request: { url: `${origin}${url}`, method, mode }, respondWith: (p: Promise<unknown>) => (responded = p) });
  return responded;
}

async function waited(fn: (waitUntil: (p: Promise<unknown>) => void) => void): Promise<void> {
  let p: Promise<unknown> | null = null;
  fn((x) => (p = x));
  await p;
}

describe("public/sw.js", () => {
  it("atiende solo navegaciones GET a pantallas del portal", () => {
    const sw = load();
    for (const u of ["/portal", "/portal/agenda", "/portal/agenda?tarea=na%3A5", "/portal/avisos"]) expect(fetchEvent(sw, u), u).not.toBeNull();
    for (const u of ["/portal/login", "/portal/login?t=abc", "/encuesta/abc", "/encuesta/v/xyz", "/p/inchcape.html", "/api/health", "/api/portal/logout", "/api/cron/avisos", "/r/token.firma", "/", "/manifest.webmanifest", "/portalx"])
      expect(fetchEvent(sw, u), u).toBeNull();
    expect(fetchEvent(sw, "/portal/agenda", "POST")).toBeNull(); // server actions
    expect(fetchEvent(sw, "/portal/agenda", "GET", "cors")).toBeNull(); // datos (RSC, fetch)
    expect(fetchEvent(sw, "/_next/static/chunk.js", "GET", "no-cors")).toBeNull();
    expect(fetchEvent(sw, "/portal/agenda", "GET", "navigate", "https://otro.example")).toBeNull();
  });

  it("sin red: la página sin conexión; nunca guarda pantallas en la caché", async () => {
    const sw = load();
    await expect(fetchEvent(sw, "/portal/agenda")).resolves.toEqual({ offline: "/offline.html" });
    await waited((w) => sw.handlers.install({ waitUntil: w }));
    expect(sw.added).toEqual(["/offline.html"]);
    expect(sw.puts).toEqual([]);
    expect(SRC).not.toMatch(/\.put\(/);
  });

  it("push: notificación con título, texto, dirección y hasta 2 botones", async () => {
    const sw = load();
    const data = { title: "Llamar a ZBUSS", body: "Hoy a las 10:30 (en 10 min).", url: "/portal/agenda?tarea=na%3A5", tag: "tarea-na:5", actions: [{ action: "hecho", title: "Hecho" }, { action: "reprogramar", title: "Reprogramar" }, { action: "x", title: "X" }] };
    await waited((w) => sw.handlers.push({ data: { json: () => data, text: () => JSON.stringify(data) }, waitUntil: w }));
    expect(sw.shown).toHaveLength(1);
    expect(sw.shown[0].title).toBe("Llamar a ZBUSS");
    expect(sw.shown[0].opts).toMatchObject({ body: data.body, tag: "tarea-na:5", renotify: true, data: { url: data.url } });
    expect((sw.shown[0].opts.actions as unknown[]).length).toBe(2);
  });

  it("push sin etiqueta: sin renotify (el navegador lanzaría)", async () => {
    const sw = load();
    await waited((w) => sw.handlers.push({ data: { json: () => ({ title: "Aviso de prueba", body: "x", url: "/portal/avisos" }) }, waitUntil: w }));
    expect(sw.shown[0].opts.renotify).toBeUndefined();
  });

  it("al tocarla: abre la Agenda en la tarea (con el botón tocado); nunca fuera del portal", async () => {
    const sw = load();
    const click = (url: string, action = "") => waited((w) => sw.handlers.notificationclick({ action, notification: { data: { url }, close: () => undefined }, waitUntil: w }));
    await click("/portal/agenda?tarea=na%3A5", "hecho");
    await click("https://malo.example/x");
    await click("/encuesta/abc");
    expect(sw.opened).toEqual([`${ORIGIN}/portal/agenda?tarea=na%3A5&accion=hecho`, `${ORIGIN}/portal/agenda`, `${ORIGIN}/portal/agenda`]);
    sw.setWindows([`${ORIGIN}/portal/match`]);
    await click("/portal/agenda?tarea=na%3A7");
    expect(sw.navigated).toEqual([`${ORIGIN}/portal/agenda?tarea=na%3A7`]);
  });
});
