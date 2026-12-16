/**
 * Corrida S, parte 4 — la Agenda abierta desde un aviso del teléfono (/portal/agenda?tarea=<clave>[&accion=…]): arriba,
 * resaltada, esa tarea con sus acciones a la vista (Hecho, Reprogramar, No fui en visitas) y "Responder por WhatsApp",
 * que abre el chat del bot con el texto ya escrito ("llamé a ZBUSS, "): lo manda el vendedor, sin plantilla ni costo.
 * Los botones de la notificación (Android) llegan como `accion` y abren el panel correspondiente de la tarjeta; tocar no
 * registra nada por sí solo.
 */
import Link from "next/link";
import { botWhatsapp } from "@/lib/portal/auth/access";
import type { ProximaAccionConfig } from "@/lib/portal/agenda/config";
import type { AgendaData } from "@/lib/portal/agenda/load";
import type { AgendaTask } from "@/lib/portal/agenda/select";
import { comoTeFue, pideResultado } from "@/lib/portal/agenda/ui";
import { limaDateKey } from "@/lib/portal/ui/time";
import { TaskCard } from "./TaskCard";
import { toView } from "./views";
import { ScrollFoco } from "./ScrollFoco";
import "./foco.css";

type Panel = "como" | "visita" | "nofui" | "reprogramar" | "fecha" | null;

/** El texto que queda escrito en el chat del bot. */
export function textoWhatsapp(t: Pick<AgendaTask, "tipo" | "titulo" | "razonSocial">): string {
  const emp = t.razonSocial ?? "";
  if (t.tipo === "llamar") return `llamé a ${emp}, `;
  if (t.tipo === "visita") return `visité ${emp}, `;
  if (t.tipo === "whatsapp") return `le escribí a ${emp}, `;
  if (t.tipo === "correo") return `le envié un correo a ${emp}, `;
  return `${t.titulo.toLowerCase()}${emp ? ` ${emp}` : ""}: `;
}

/** wa.me del bot con el texto, o null si no hay número (PORTAL_BOT_WHATSAPP / access.botWhatsapp). */
export function responderWhatsapp(t: Pick<AgendaTask, "tipo" | "titulo" | "razonSocial">, env: Record<string, string | undefined> = process.env): string | null {
  const n = botWhatsapp(env);
  return n.length >= 8 ? `https://wa.me/${n}?text=${encodeURIComponent(textoWhatsapp(t))}` : null;
}

/** Qué panel de la tarjeta se abre según el botón tocado en la notificación. */
export function panelDe(t: Pick<AgendaTask, "tipo">, accion: string | undefined, pide: boolean): Panel {
  const visita = t.tipo === "visita";
  if (accion === "no_fui") return visita ? "nofui" : null;
  if (accion === "reprogramar") return visita ? "reprogramar" : "fecha";
  if (accion === "hecho" || accion === "fui") return visita || pide ? "como" : null;
  return visita ? "visita" : null;
}

export function FocoTarea({ data, clave, accion, cfg, now }: { data: AgendaData; clave: string; accion?: string; cfg: ProximaAccionConfig; now: Date }) {
  const t = data.pendientes.find((x) => x.key === clave) ?? data.hechas.find((x) => x.key === clave) ?? null;
  if (!t) {
    return (
      <p className="pt-notice" role="status" id="foco">
        Esa tarea ya no está pendiente en tu Agenda (se registró, se movió o se reemplazó).
      </p>
    );
  }
  const pide = pideResultado(cfg, t.tipo);
  const cerrada = t.estado !== "pendiente";
  const panel = cerrada ? null : panelDe(t, accion, pide);
  const como = !cerrada && (pide || t.tipo === "visita") ? comoTeFue(cfg, t, now) : null;
  const wa = responderWhatsapp(t);
  const href = (a: string) => `/portal/agenda?tarea=${encodeURIComponent(t.key)}&accion=${a}`;
  return (
    <section className="pt-agenda-sec pt-foco" id="foco" aria-labelledby="foco-title">
      <ScrollFoco />
      <h2 id="foco-title" className="pt-agenda-h">
        Del aviso
      </h2>
      {cerrada && <p className="pt-small pt-muted pt-agenda-sub">Esta tarea ya está registrada.</p>}
      <ul className="pt-tasks">
        <TaskCard key={`${t.key}:${panel ?? ""}`} t={toView(t, cfg, now)} como={como} motivosNoFui={cfg.motivosNoFui} today={limaDateKey(now)} nowIso={now.toISOString()} abierto={panel} />
      </ul>
      {!cerrada && (
        <div className="pt-row pt-foco-acts">
          {(pide || t.tipo === "visita") && (
            <Link className="pt-btn" href={href("hecho")} replace scroll={false}>
              {t.tipo === "visita" ? "Sí, fui" : "Hecho"}
            </Link>
          )}
          <Link className="pt-btn" href={href("reprogramar")} replace scroll={false}>
            Reprogramar
          </Link>
          {t.tipo === "visita" && (
            <Link className="pt-btn" href={href("no_fui")} replace scroll={false}>
              No fui
            </Link>
          )}
          {wa && (
            <a className="pt-btn pt-btn-wa" href={wa} target="_blank" rel="noopener noreferrer">
              Responder por WhatsApp
            </a>
          )}
        </div>
      )}
    </section>
  );
}
