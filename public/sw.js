/*
 * Corrida S, parte 4 — service worker del portal instalado (PWA "360 Tyres"). Mínimo a propósito:
 *   - push: muestra la notificación (título, texto, a dónde lleva; botones en Android, iOS no los muestra);
 *   - notificationclick: abre (o enfoca) el portal en esa tarea (/portal/agenda?tarea=…; con el botón tocado: &accion=…);
 *   - sin conexión: si una pantalla del portal no carga por falta de red, muestra /offline.html.
 * NO guarda en caché ninguna pantalla con datos (costos, clientes): solo la página sin conexión. No toca /portal/login, ni
 * /encuesta/**, /p/**, /api/**, /r/** (ni nada fuera de /portal), ni lo que no sea una navegación GET.
 * Se registra con alcance /portal desde "Avisos" (src/app/portal/avisos/TelefonoCliente.tsx).
 */
const OFFLINE_CACHE = "protyres-offline-v1";
const OFFLINE_URL = "/offline.html";
const HOME = "/portal/agenda";
const NUNCA = ["/portal/login", "/api/", "/encuesta/", "/p/", "/r/"];

/** ¿Este pedido lo atiende el service worker? Solo navegaciones GET a pantallas del portal (puro: lo prueban). */
function debeAtender(method, mode, href, origin) {
  if (method !== "GET" || mode !== "navigate") return false;
  let u;
  try {
    u = new URL(href);
  } catch (e) {
    return false;
  }
  if (u.origin !== origin) return false;
  const p = u.pathname;
  if (NUNCA.some((n) => p === n.replace(/\/$/, "") || p.startsWith(n.endsWith("/") ? n : n + "/"))) return false;
  return p === "/portal" || p.startsWith("/portal/");
}

/** A dónde lleva tocar la notificación (siempre dentro del portal y del mismo sitio). */
function destino(url, action, origin) {
  let u;
  try {
    u = new URL(url || HOME, origin);
  } catch (e) {
    u = new URL(HOME, origin);
  }
  if (u.origin !== origin || !(u.pathname === "/portal" || u.pathname.startsWith("/portal/"))) u = new URL(HOME, origin);
  if (action) u.searchParams.set("accion", String(action).slice(0, 20));
  return u.href;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(OFFLINE_CACHE)
      .then((c) => c.add(new Request(OFFLINE_URL, { cache: "reload" })))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("protyres-") && k !== OFFLINE_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const r = event.request;
  if (!debeAtender(r.method, r.mode, r.url, self.location.origin)) return;
  // siempre a la red (nada se guarda); solo si no hay red, la página sin conexión
  event.respondWith(fetch(r).catch(() => caches.match(OFFLINE_URL).then((res) => res || new Response("Sin conexión", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } }))));
});

self.addEventListener("push", (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch (e) {
    d = { title: "360 Tyres", body: event.data ? event.data.text() : "" };
  }
  const opts = {
    body: d.body || "",
    data: { url: d.url || HOME },
    icon: "/icons/icon-192.png",
    badge: "/icons/badge-96.png",
    lang: "es-PE",
  };
  if (d.tag) {
    opts.tag = String(d.tag);
    opts.renotify = true;
  }
  if (Array.isArray(d.actions) && d.actions.length) opts.actions = d.actions.slice(0, 2).map((a) => ({ action: String(a.action), title: String(a.title) }));
  event.waitUntil(self.registration.showNotification(d.title || "360 Tyres", opts));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const href = destino(data.url, event.action, self.location.origin);
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.startsWith(self.location.origin + "/portal") && "focus" in c) {
          return c.focus().then((w) => ((w || c).navigate ? (w || c).navigate(href) : null));
        }
      }
      return self.clients.openWindow ? self.clients.openWindow(href) : null;
    }),
  );
});
