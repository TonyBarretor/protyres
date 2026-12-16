"use client";
/**
 * Corrida S, parte 4 — lo que solo sabe el teléfono: si el portal está instalado (display-mode standalone), el permiso de
 * notificaciones y si este navegador ya está suscrito. Registra el service worker (public/sw.js, alcance /portal) al
 * abrir "Avisos" (no pide nada: el permiso se pide solo al tocar "Activar avisos").
 *
 * Estados: no instalado · instalado sin permiso · activo (y bloqueado, sin soporte, iPhone con iOS < 16.4, apagado en el
 * servidor). Pasos escritos para iPhone y Android; lista de dispositivos con Quitar; "Enviar aviso de prueba".
 */
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { iosVersion, IOS_MIN_PUSH } from "@/lib/portal/avisos/push/subscriptions";
import { enviarPruebaAction, guardarSuscripcionAction, quitarDispositivoAction, type TelefonoRespuesta } from "./telefono-actions";

export interface DispositivoView {
  id: number;
  nombre: string;
  endpoint: string;
  desde: string;
  ultimo: string | null;
  error: string | null;
}

type Estado = "cargando" | "apagado" | "sin_soporte" | "ios_viejo" | "no_instalado" | "sin_permiso" | "bloqueado" | "activo";

const ESTADO_TXT: Record<Estado, { txt: string; clase: string }> = {
  cargando: { txt: "Revisando este teléfono…", clase: "pt-estado-proxima" },
  apagado: { txt: "Aún no configurado en el portal", clase: "pt-estado-no" },
  sin_soporte: { txt: "Este navegador no recibe avisos", clase: "pt-estado-no" },
  ios_viejo: { txt: "Tu iPhone necesita iOS 16.4 o superior", clase: "pt-estado-no" },
  no_instalado: { txt: "No instalado", clase: "pt-estado-atrasada" },
  sin_permiso: { txt: "Instalado: falta activar avisos", clase: "pt-estado-hoy" },
  bloqueado: { txt: "Avisos bloqueados en este teléfono", clase: "pt-estado-atrasada" },
  activo: { txt: "Activo en este teléfono", clase: "pt-estado-hecha" },
};

function b64ToU8(b64: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function standalone(): boolean {
  return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function soportado(): boolean {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

async function registro(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  try {
    await navigator.serviceWorker.register("/sw.js", { scope: "/portal" });
    return await navigator.serviceWorker.ready;
  } catch {
    return null;
  }
}

export function TelefonoCliente({ publicKey, dispositivos }: { publicKey: string | null; dispositivos: DispositivoView[] }) {
  const router = useRouter();
  const [estado, setEstado] = useState<Estado>("cargando");
  const [plataforma, setPlataforma] = useState<"iphone" | "android" | "otro">("otro");
  const [ios, setIos] = useState<number | null>(null);
  const [miEndpoint, setMiEndpoint] = useState<string | null>(null);
  const [msg, setMsg] = useState<TelefonoRespuesta | null>(null);
  const [pending, start] = useTransition();
  const conocidos = dispositivos.map((d) => d.endpoint).join("\n");

  useEffect(() => {
    let vivo = true;
    (async () => {
      const ua = navigator.userAgent;
      const v = iosVersion(ua);
      const plat = v !== null ? "iphone" : /Android/i.test(ua) ? "android" : "otro";
      const reg = soportado() ? await registro() : null;
      const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
      if (sub && Notification.permission === "granted" && publicKey && !conocidos.split("\n").includes(sub.endpoint)) {
        // ya tenía permiso y suscripción, pero el portal no la tiene (la quitó, o se borró por 404/410): se vuelve a guardar
        await guardarSuscripcionAction(sub.toJSON(), ua).catch(() => null);
      }
      if (!vivo) return;
      setPlataforma(plat);
      setIos(v);
      setMiEndpoint(sub?.endpoint ?? null);
      if (!publicKey) return setEstado("apagado");
      if (v !== null && v < IOS_MIN_PUSH) return setEstado("ios_viejo");
      if (v !== null && !standalone()) return setEstado("no_instalado");
      if (!soportado()) return setEstado("sin_soporte");
      if (Notification.permission === "denied") return setEstado("bloqueado");
      if (Notification.permission === "granted" && sub) return setEstado("activo");
      return setEstado(standalone() ? "sin_permiso" : "no_instalado");
    })();
    return () => {
      vivo = false;
    };
  }, [publicKey, conocidos]);

  const activar = () =>
    start(async () => {
      setMsg(null);
      try {
        if (!publicKey || !soportado()) return setMsg({ ok: false, text: "Este navegador no puede recibir avisos." });
        // el permiso se pide aquí, después del toque (iOS lo exige)
        const perm = await Notification.requestPermission();
        if (perm !== "granted") {
          setEstado(perm === "denied" ? "bloqueado" : "sin_permiso");
          return setMsg({ ok: false, text: perm === "denied" ? "Bloqueaste los avisos. Actívalos en los ajustes del teléfono (Notificaciones → 360 Tyres)." : "No se activaron. Vuelve a tocar Activar avisos." });
        }
        const reg = await registro();
        if (!reg) return setMsg({ ok: false, text: "No pude preparar los avisos en este navegador." });
        const key = b64ToU8(publicKey);
        let sub = await reg.pushManager.getSubscription();
        try {
          sub = sub ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
        } catch {
          // suscrito con otra clave (se cambiaron las claves VAPID): se rehace
          await sub?.unsubscribe().catch(() => undefined);
          sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        }
        const r = await guardarSuscripcionAction(sub.toJSON(), navigator.userAgent);
        setMsg(r);
        if (r.ok) {
          setMiEndpoint(sub.endpoint);
          setEstado("activo");
          router.refresh();
        }
      } catch (err) {
        setMsg({ ok: false, text: `No pude activar los avisos: ${(err as Error).message}` });
      }
    });

  const prueba = () =>
    start(async () => {
      setMsg(null);
      setMsg(await enviarPruebaAction());
    });

  const quitar = (d: DispositivoView) =>
    start(async () => {
      setMsg(null);
      if (d.endpoint === miEndpoint) {
        const reg = await registro();
        await (await reg?.pushManager.getSubscription())?.unsubscribe().catch(() => undefined);
        setMiEndpoint(null);
        setEstado(standalone() ? "sin_permiso" : "no_instalado");
      }
      setMsg(await quitarDispositivoAction(d.id));
      router.refresh();
    });

  const e = ESTADO_TXT[estado];
  const puedeActivar = publicKey && estado !== "activo" && estado !== "ios_viejo" && estado !== "sin_soporte" && estado !== "cargando" && !(plataforma === "iphone" && estado === "no_instalado");

  return (
    <div className="av-tel">
      <p className="av-tel-estado">
        <span className={`pt-estado ${e.clase}`}>{e.txt}</span>
      </p>

      {estado === "ios_viejo" && (
        <p className="pt-small">
          Este iPhone tiene iOS {ios !== null ? `${Math.floor(ios)}.${Math.round((ios % 1) * 100)}` : "antiguo"}. Los avisos en el iPhone necesitan <b>iOS 16.4 o superior</b>: actualízalo en Ajustes → General →
          Actualización de software. Mientras tanto, los avisos te llegan por correo.
        </p>
      )}
      {estado === "bloqueado" && <p className="pt-small">Bloqueaste los avisos para el portal. Actívalos en los ajustes del teléfono (Notificaciones → 360 Tyres, o los permisos del sitio en Chrome) y vuelve aquí.</p>}
      {estado === "sin_soporte" && <p className="pt-small">Este navegador no recibe notificaciones. En Android usa Chrome; en iPhone, Safari con el portal añadido a la pantalla de inicio.</p>}
      {estado === "apagado" && <p className="pt-small">Las notificaciones del teléfono aún no están configuradas en el portal. Mientras tanto, los avisos te llegan por correo.</p>}

      {(estado === "no_instalado" || estado === "sin_permiso" || estado === "cargando") && (
        <div className="av-pasos">
          <details open={plataforma !== "android"}>
            <summary>iPhone (iOS 16.4 o superior)</summary>
            <ol>
              <li>Abre el portal en <b>Safari</b>.</li>
              <li>
                Toca <b>Compartir</b> (el cuadrado con la flecha) → <b>Añadir a pantalla de inicio</b> → <b>Añadir</b>.
              </li>
              <li>
                Cierra Safari y abre el portal desde el <b>icono 360 Tyres</b>.
              </li>
              <li>
                Entra a <b>Avisos</b> y toca <b>Activar avisos</b> → <b>Permitir</b>.
              </li>
            </ol>
          </details>
          <details open={plataforma === "android"}>
            <summary>Android</summary>
            <ol>
              <li>
                Abre el portal en <b>Chrome</b>.
              </li>
              <li>
                Menú <b>⋮</b> → <b>Instalar app</b> (o <i>Agregar a la pantalla principal</i>) → <b>Instalar</b>.
              </li>
              <li>
                Toca <b>Activar avisos</b> → <b>Permitir</b>.
              </li>
            </ol>
          </details>
        </div>
      )}

      <div className="pt-row av-tel-acts">
        {puedeActivar && (
          <button type="button" className="pt-btn pt-btn-primary" disabled={pending} onClick={activar}>
            {pending ? "Activando…" : "Activar avisos"}
          </button>
        )}
        {estado === "activo" && (
          <button type="button" className="pt-btn" disabled={pending} onClick={prueba}>
            {pending ? "Enviando…" : "Enviar aviso de prueba"}
          </button>
        )}
      </div>
      {msg && (
        <p className={`pt-notice ${msg.ok ? "pt-success" : "pt-error"}`} role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </p>
      )}

      {dispositivos.length > 0 && (
        <>
          <h3 className="av-h3">Tus dispositivos</h3>
          <ul className="av-dispositivos">
            {dispositivos.map((d) => (
              <li key={d.id}>
                <div>
                  <b>{d.nombre}</b>
                  {d.endpoint === miEndpoint && <span className="pt-tag pt-tag-client">este teléfono</span>}
                  <div className="pt-small pt-muted">
                    Desde {d.desde}
                    {d.ultimo ? ` · último aviso ${d.ultimo}` : ""}
                    {d.error ? ` · falló: ${d.error}` : ""}
                  </div>
                </div>
                <button type="button" className="pt-btn pt-btn-sm" disabled={pending} onClick={() => quitar(d)} aria-label={`Quitar ${d.nombre}`}>
                  Quitar
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
