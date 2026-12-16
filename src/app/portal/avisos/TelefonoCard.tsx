/**
 * Corrida S, parte 4 — "Recibir avisos en este teléfono": el portal instalado (PWA) con notificaciones Web Push. Estado
 * real del teléfono, pasos para iPhone y Android, Activar avisos (el permiso se pide solo tras un toque), aviso de prueba
 * y dispositivos con Quitar (TelefonoCliente.tsx); qué avisos van al teléfono y "también por correo" (formulario normal);
 * y, con honestidad, si el disparador de cada 5 minutos no está instalado.
 */
import type { AvisosConfig, AvisosPrefs } from "@/lib/portal/avisos/config";
import { estadoDisparador } from "@/lib/portal/avisos/disparador/core";
import { pushStatus } from "@/lib/portal/avisos/push/channel";
import { nombreDispositivo } from "@/lib/portal/avisos/push/subscriptions";
import { requestStore } from "@/lib/portal/store/request-memo";
import type { PortalUser } from "@/lib/portal/store/types";
import { formatLimaDateTime, formatLimaShort } from "@/lib/portal/ui/time";
import { guardarPrefsTelefonoAction } from "./telefono-actions";
import { TelefonoCliente, type DispositivoView } from "./TelefonoCliente";
import "./telefono.css";

export interface AvisosCardProps {
  user: PortalUser;
  prefs: AvisosPrefs;
  generales: AvisosConfig;
  searchParams: Record<string, string | string[] | undefined>;
}

export async function TelefonoCard({ user, prefs, generales, searchParams }: AvisosCardProps) {
  const store = await requestStore();
  const now = new Date();
  const [subs, disparador] = await Promise.all([store.listPushSubscriptions({ userId: user.id }).catch(() => []), estadoDisparador(store, now)]);
  const status = pushStatus();
  const dispositivos: DispositivoView[] = subs.map((s) => ({
    id: s.id,
    nombre: nombreDispositivo(s.userAgent),
    endpoint: s.endpoint,
    desde: formatLimaShort(s.createdAt),
    ultimo: s.lastOkAt ? formatLimaDateTime(s.lastOkAt) : null,
    error: s.lastError,
  }));
  const admin = user.rol === "admin";
  const p = prefs.push;
  const guardado = searchParams.telefono === "guardado";
  const tipos: { k: keyof typeof p; label: string }[] = [
    { k: "tareaConHora", label: `Tarea con hora: ${generales.minutosAntes} minutos antes (visitas, ${generales.minutosAntesVisita})` },
    { k: "comoTeFue", label: "“¿Cómo te fue?” cuando pasa la hora de una visita o llamada sin registrar" },
    { k: "vencidas", label: "Tareas atrasadas (una vez al día)" },
    { k: "tuDia", label: "“Tu día” por la mañana" },
    { k: "encuesta", label: "Respuesta nueva de una encuesta" },
  ];

  return (
    <section className="pt-card av-telefono" id="telefono" aria-labelledby="telefono-title">
      <h2 id="telefono-title">Recibir avisos en este teléfono</h2>
      <p className="pt-small pt-muted">
        Instala el portal en tu teléfono y los avisos de tu Agenda llegan como notificación, gratis (sin WhatsApp). Si no lo activas, te llegan por correo.
      </p>

      <TelefonoCliente publicKey={status.ready ? status.keys.publicKey : null} dispositivos={dispositivos} />

      {!status.ready && admin && (
        <p className="pt-small pt-muted">
          Administrador: faltan las claves de las notificaciones del teléfono (VAPID) en la configuración del portal en Vercel.
        </p>
      )}

      {!disparador.instalado && (
        <p className="pt-small av-degradado">
          El aviso a la hora todavía no tiene su disparador de cada 5 minutos: por ahora <b>los avisos a la hora salen cuando alguien usa el portal o el bot y en el cron diario</b>, así que pueden
          llegar tarde.
          {admin && (
            <>
              {" "}
              Se instala una vez en Supabase (pg_cron), desde la terminal del proyecto.
            </>
          )}
        </p>
      )}

      <form action={guardarPrefsTelefonoAction} className="av-prefs">
        <fieldset className="pt-fieldset">
          <legend>Qué te avisamos</legend>
          <ul className="pt-check-list">
            {tipos.map((t) => (
              <li key={t.k}>
                <label>
                  <input type="checkbox" name={t.k} defaultChecked={p[t.k]} /> {t.label}
                </label>
              </li>
            ))}
            <li>
              <label>
                <input type="checkbox" name="tambienPorCorreo" defaultChecked={prefs.tambienPorCorreo} /> También por correo lo que ya llegó al teléfono
              </label>
            </li>
          </ul>
          <p className="pt-small pt-muted">
            Entre {generales.desde} y {generales.hasta}, hasta {generales.topePushDia} al día. Sin teléfono activo, el aviso de la tarea con hora llega por correo.
          </p>
        </fieldset>
        <div className="pt-row">
          <button type="submit" className="pt-btn pt-btn-dark">
            Guardar
          </button>
          {guardado && (
            <span className="pt-small pt-ok-text" role="status">
              Guardado.
            </span>
          )}
        </div>
      </form>
    </section>
  );
}
