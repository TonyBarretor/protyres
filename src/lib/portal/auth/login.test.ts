import { beforeEach, describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store";
import type { PortalUser } from "../store/types";
import { SESSION_COOKIE } from "./constants";
import { isSameOrigin, loginGet, loginPost, logout, logoutMethodNotAllowed } from "./login";
import { createLoginLink, getSessionUser } from "./tokens";

const env = { PORTAL_SESSION_SECRET: "test-secret-0123456789abcdef", PORTAL_BASE_URL: "https://portal.example.pe" };
const BASE = "https://portal.example.pe/portal/login";

let store: JsonPortalStore;
let frank: PortalUser;

beforeEach(async () => {
  store = JsonPortalStore.memory();
  frank = await store.upsertUser({ nombre: "Frank Rodríguez", whatsapp: "51900000001", rol: "vendedor" });
});

const post = (token: string, cookie?: string, extra: Record<string, string> = {}) => {
  const body = new URLSearchParams({ t: token });
  return new Request(BASE, { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded", ...(cookie ? { cookie } : {}), ...extra } });
};

describe("/portal/login", () => {
  it("GET without token: public 'no session' page", async () => {
    const res = await loginGet(new Request(BASE), { env });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("portal");
  });

  it("GET with a valid link does not use it; POST logs in, sets the cookie and redirects to /portal (and again later)", async () => {
    const link = await createLoginLink(store, frank, { env });
    const page = await loginGet(new Request(link.url), { env });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('method="post"');

    const res = await loginPost(post(link.token), store, { env });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://portal.example.pe/portal/agenda");
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${SESSION_COOKIE}=`);
    expect(setCookie.toLowerCase()).toContain("httponly");
    expect(setCookie.toLowerCase()).toContain("samesite=lax");
    const value = decodeURIComponent(setCookie.split(";")[0].split("=")[1]);
    expect((await getSessionUser(store, value))?.id).toBe(frank.id);

    // hotfix login 2 (cambio pedido): el enlace sirve otra vez (otro navegador, o el mismo después de cerrarlo)
    const again = await loginPost(post(link.token), store, { env });
    expect(again.status).toBe(303);
    expect(again.headers.get("set-cookie") ?? "").toContain(`${SESSION_COOKIE}=`);

    // logout removes the session and clears the cookie
    const out = await logout(new Request("https://portal.example.pe/api/portal/logout", { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(value)}` } }), store);
    expect(out.status).toBe(303);
    expect(out.headers.get("location")).toBe(BASE);
    expect(await getSessionUser(store, value)).toBeNull();
  });

  it("tampered token: expired page on GET and POST", async () => {
    const link = await createLoginLink(store, frank, { env });
    const bad = `${link.token}x`;
    expect((await loginGet(new Request(`${BASE}?t=${bad}`), { env })).status).toBe(401);
    expect((await loginPost(post(bad), store, { env })).status).toBe(401);
  });

  it("POST with a foreign Origin is rejected without consuming the token; same origin works", async () => {
    const link = await createLoginLink(store, frank, { env });
    const evil = await loginPost(post(link.token, undefined, { origin: "https://evil.example.com" }), store, { env });
    expect(evil.status).toBe(403);
    expect(evil.headers.get("set-cookie")).toBeNull();
    expect((await loginPost(post(link.token, undefined, { origin: "null" }), store, { env })).status).toBe(403);
    const ok = await loginPost(post(link.token, undefined, { origin: "https://portal.example.pe" }), store, { env });
    expect(ok.status).toBe(303);
  });

  it("isSameOrigin uses x-forwarded-host / host when present", () => {
    const req = (h: Record<string, string>) => new Request("http://localhost:3000/portal/login", { method: "POST", headers: h });
    expect(isSameOrigin(req({}))).toBe(true);
    expect(isSameOrigin(req({ origin: "http://localhost:3000" }))).toBe(true);
    expect(isSameOrigin(req({ origin: "https://portal.example.pe", "x-forwarded-host": "portal.example.pe" }))).toBe(true);
    expect(isSameOrigin(req({ origin: "https://portal.example.pe", host: "portal.example.pe" }))).toBe(true);
    expect(isSameOrigin(req({ origin: "https://otro.pe", host: "portal.example.pe" }))).toBe(false);
  });

  it("GET logout is 405 and does not touch the session", async () => {
    const res = logoutMethodNotAllowed();
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("without secret: clear configuration page", async () => {
    const res = await loginGet(new Request(`${BASE}?t=a.b`), { env: {} });
    expect(res.status).toBe(503);
    // corrida F, punto 3: el nombre de la variable va a la consola del servidor, no a la pantalla
    const html = await res.text();
    expect(html).toContain("Portal no configurado");
    expect(html).toContain("Contacta al administrador");
    expect(html).not.toContain("PORTAL_SESSION_SECRET");
  });
});

describe("/portal/login con destino (corrida G: el aviso de validar el ranking entra directo a su pantalla)", () => {
  const postNext = (token: string, next: string) => new Request(BASE, { method: "POST", body: new URLSearchParams({ t: token, next }), headers: { "content-type": "application/x-www-form-urlencoded" } });

  it("destino de la lista cerrada: el enlace lo lleva, la página lo reenvía y el POST redirige allí", async () => {
    const link = await createLoginLink(store, frank, { env, next: "/portal/validar-ranking" });
    expect(link.url).toContain("&next=%2Fportal%2Fvalidar-ranking");
    const html = await (await loginGet(new Request(link.url), { env })).text();
    expect(html).toContain('name="next" value="/portal/validar-ranking"');
    const res = await loginPost(postNext(link.token, "/portal/validar-ranking"), store, { env });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://portal.example.pe/portal/validar-ranking");
  });

  it("destino fuera de la lista (otro sitio, //, .., otra pantalla): se ignora y entra a la Agenda (corrida M: /portal/agenda)", async () => {
    for (const next of ["https://evil.example.com/", "//evil.example.com", "/portal/../api/x", "/portal/empresas", "/portal/validar-ranking?x=1", " /portal/validar-ranking"]) {
      const link = await createLoginLink(store, frank, { env, next });
      expect(link.url, next).not.toContain("next=");
      const html = await (await loginGet(new Request(`${link.url}&next=${encodeURIComponent(next)}`), { env })).text();
      expect(html, next).not.toContain('name="next"');
      const res = await loginPost(postNext(link.token, next), store, { env });
      expect(res.headers.get("location"), next).toBe("https://portal.example.pe/portal/agenda");
    }
  });
});
