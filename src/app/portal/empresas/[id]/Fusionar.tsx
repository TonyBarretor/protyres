/**
 * Corrida P — personas y lugares repetidos en la ficha: aviso con "Fusionar" para los pares que parecen el mismo
 * (centro/duplicados.ts), "Fusionar con…" en cada uno, y la pregunta "¿Es la misma persona?" cuando al agregar una
 * persona hay otra parecida (el formulario vuelve con sus datos y dos botones).
 */
import type { Contact, PapelCompra } from "@/lib/portal/store/types";

type Action = (formData: FormData) => Promise<void>;

/** Aviso con un botón por par: "Carlos Quispe aparece dos veces (mismo celular). Fusionar". */
export function RepetidosAviso({ pares, action, companyId, que }: { pares: { keepId: number; dropId: number; texto: string }[]; action: Action; companyId: number; que: "personas" | "lugares" }) {
  if (!pares.length) return null;
  return (
    <div className="pc-repetidos" role="note">
      <p className="pt-small" style={{ margin: 0 }}>
        <strong>{que === "personas" ? "Parece que hay personas repetidas:" : "Parece que hay lugares repetidos:"}</strong>
      </p>
      <ul className="pt-small">
        {pares.map((p) => (
          <li key={`${p.keepId}-${p.dropId}`}>
            {p.texto}{" "}
            <form action={action} style={{ display: "inline" }}>
              <input type="hidden" name="companyId" value={companyId} />
              <input type="hidden" name="keepId" value={p.keepId} />
              <input type="hidden" name="dropId" value={p.dropId} />
              <button type="submit" className="pt-btn pt-btn-sm pt-btn-dark">
                Fusionar
              </button>
            </form>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** "Fusionar con…": une este (keepId) con otro elegido de la lista. */
export function FusionarCon({ action, companyId, keepId, opciones, ayuda }: { action: Action; companyId: number; keepId: number; opciones: { id: number; label: string }[]; ayuda: string }) {
  if (!opciones.length) return null;
  return (
    <form action={action} className="pt-stack" style={{ gap: "0.4rem", marginTop: "0.5rem" }}>
      <input type="hidden" name="companyId" value={companyId} />
      <input type="hidden" name="keepId" value={keepId} />
      <label className="pt-field">
        Fusionar con (si es el mismo)
        <select name="dropId" defaultValue="">
          <option value="" disabled>
            Elegir…
          </option>
          {opciones.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <p className="pt-small pt-muted" style={{ margin: 0 }}>
        {ayuda}
      </p>
      <div className="pt-row">
        <button type="submit" className="pt-btn pt-btn-sm">
          Fusionar
        </button>
      </div>
    </form>
  );
}

export interface PersonaDatos {
  nombre: string;
  cargo: string | null;
  telefono: string | null;
  email: string | null;
  notas: string | null;
  lugarId: number | null;
  papeles: PapelCompra[];
  decisorPrincipal: boolean;
}

function Ocultos({ d }: { d: PersonaDatos }) {
  return (
    <>
      <input type="hidden" name="nombre" value={d.nombre} />
      {d.cargo && <input type="hidden" name="cargo" value={d.cargo} />}
      {d.telefono && <input type="hidden" name="telefono" value={d.telefono} />}
      {d.email && <input type="hidden" name="email" value={d.email} />}
      {d.notas && <input type="hidden" name="notas" value={d.notas} />}
      {d.lugarId && <input type="hidden" name="lugarId" value={d.lugarId} />}
      {d.papeles.map((p) => (
        <input key={p} type="hidden" name="papel" value={p} />
      ))}
      {d.decisorPrincipal && <input type="hidden" name="decisor" value="1" />}
    </>
  );
}

/** "¿Es la misma persona que Carlos Quispe?" con lo que se escribió; Sí la actualiza, No crea otra. */
export function DudaPersona({ action, companyId, candidato, datos }: { action: Action; companyId: number; candidato: Contact; datos: PersonaDatos }) {
  const det = [candidato.cargo, candidato.telefono].filter(Boolean).join(", ");
  return (
    <div className="pc-duda" role="alertdialog" aria-labelledby="pc-duda-t">
      <p id="pc-duda-t" style={{ margin: 0 }}>
        <strong>¿Es la misma persona?</strong> Escribiste <strong>{datos.nombre}</strong>
        {datos.cargo ? ` (${datos.cargo})` : ""} y ya está <strong>{candidato.nombre}</strong>
        {det ? ` (${det})` : ""}.
      </p>
      <div className="pt-row" style={{ gap: "0.4rem", marginTop: "0.5rem" }}>
        <form action={action}>
          <input type="hidden" name="companyId" value={companyId} />
          <input type="hidden" name="mismaPersona" value={candidato.id} />
          <Ocultos d={datos} />
          <button type="submit" className="pt-btn pt-btn-sm pt-btn-dark">
            Sí, es la misma
          </button>
        </form>
        <form action={action}>
          <input type="hidden" name="companyId" value={companyId} />
          <input type="hidden" name="mismaPersona" value="no" />
          <Ocultos d={datos} />
          <button type="submit" className="pt-btn pt-btn-sm">
            No, es otra persona
          </button>
        </form>
      </div>
    </div>
  );
}
