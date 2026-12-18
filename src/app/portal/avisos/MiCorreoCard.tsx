/**
 * Corrida U — "Mi correo": cada usuario edita el suyo (valida el formato). Sin correo, la tarjeta lo pide arriba de todo:
 * es el respaldo cuando un aviso no se confirma en el teléfono.
 */
import type { PortalUser } from "@/lib/portal/store/types";
import { Flash } from "../_components/bits";
import { guardarMiCorreoAction } from "./diagnostico-actions";
import "./avisos-u.css";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function MiCorreoCard({ user, searchParams }: { user: PortalUser; searchParams: Record<string, string | string[] | undefined> }) {
  const email = (user.email ?? "").trim();
  return (
    <section className={`pt-card av-micorreo${email ? "" : " av-micorreo-falta"}`} id="mi-correo" aria-labelledby="mi-correo-title">
      <h2 id="mi-correo-title">Mi correo</h2>
      {email ? (
        <p className="pt-small pt-muted">
          Tus avisos de respaldo, “Tu día” y las invitaciones de calendario llegan a <b>{email}</b>.
        </p>
      ) : (
        <p className="pt-small av-degradado" role="note">
          <b>No tienes correo registrado.</b> Si un aviso no llega a tu teléfono, no hay respaldo por correo. Escríbelo aquí.
        </p>
      )}
      <Flash aviso={one(searchParams.correo_ok)} error={one(searchParams.correo_error)} />
      <form action={guardarMiCorreoAction} className="av-micorreo-form">
        <label htmlFor="mi-correo-email" className="pt-small">
          Correo
        </label>
        <input id="mi-correo-email" name="email" type="email" inputMode="email" autoComplete="email" defaultValue={email} placeholder="nombre@empresa.pe" maxLength={200} className="av-input" />
        <button type="submit" className="pt-btn pt-btn-dark">
          Guardar correo
        </button>
      </form>
    </section>
  );
}
