/**
 * Corrida U — interruptor del aviso semanal "Tienes N empresas asignadas sin contactar" (tipo `sin_contactar`, prefs
 * sinContactar). Solo a quien trabaja cartera (vendedor, supervisor, administrador). Tarjeta aparte para tocar lo mínimo
 * de la página Avisos.
 */
import type { AvisosPrefs } from "@/lib/portal/avisos/config";
import type { PortalUser } from "@/lib/portal/store/types";
import { Flash } from "../_components/bits";
import { guardarSinContactarAction } from "./sin-contactar-actions";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function SinContactarCard({ user, prefs, searchParams }: { user: PortalUser; prefs: AvisosPrefs; searchParams: Record<string, string | string[] | undefined> }) {
  if (user.rol === "tecnico") return null;
  return (
    <section className="pt-card" id="sin-contactar" aria-labelledby="sincontactar-title">
      <h2 id="sincontactar-title">Empresas sin contactar</h2>
      <Flash aviso={one(searchParams.sincontactar_ok)} error={one(searchParams.sincontactar_error)} />
      <form action={guardarSinContactarAction}>
        <label style={{ display: "flex", gap: "0.6rem", alignItems: "flex-start", minHeight: 44, padding: "0.35rem 0" }}>
          <input type="checkbox" name="sinContactar" value="1" defaultChecked={prefs.sinContactar} style={{ width: 22, height: 22, flex: "0 0 auto", marginTop: 2 }} />
          <span>
            Aviso semanal «Tienes N empresas asignadas sin contactar»
            <br />
            <span className="pt-muted pt-small">Una vez por semana, al teléfono o por correo, si tienes empresas asignadas sin ningún contacto.</span>
          </span>
        </label>
        <button type="submit" className="pt-btn" style={{ minHeight: 44 }}>
          Guardar
        </button>
      </form>
    </section>
  );
}
