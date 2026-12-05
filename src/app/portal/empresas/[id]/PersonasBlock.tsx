/**
 * Corrida P — "Personas" de la ficha: los contactos de siempre (no se duplican) con el lugar donde está cada uno, su papel
 * en la compra (Decide · Influye · Usa las llantas · Compra · Paga; varios) y el decisor principal. Llamar y WhatsApp
 * arriba van al decisor principal (o a quien decide / compra). Solo lo ve quien puede ver el centro de compra.
 */
import { PAPEL_LABEL } from "@/lib/portal/centro/avance";
import type { CompanyPlace, Contact } from "@/lib/portal/store/types";
import { contactoPrincipal, lugarTitulo, PAPEL_ORDEN } from "@/lib/portal/ui/centro";
import { phoneLinks } from "@/lib/portal/ui/match";
import { deleteContact } from "../../actions";
import type { CentroFicha } from "./centro-data";
import { decisorAction, fusionarPersonasAction, guardarPersonaAction } from "./centro-actions";
import { DudaPersona, FusionarCon, RepetidosAviso, type PersonaDatos } from "./Fusionar";
import { personasRepetidas } from "@/lib/portal/centro/duplicados";
import "./centro.css";

function PersonaFields({ c, lugares }: { c?: Contact; lugares: CompanyPlace[] }) {
  return (
    <>
      <div className="pt-form-grid">
        <label className="pt-field">
          Nombre *
          <input type="text" name="nombre" required maxLength={120} defaultValue={c?.nombre ?? ""} />
        </label>
        <label className="pt-field">
          Cargo
          <input type="text" name="cargo" maxLength={120} defaultValue={c?.cargo ?? ""} placeholder="Jefe de mantenimiento" />
        </label>
        <label className="pt-field">
          Celular
          <input type="tel" name="telefono" maxLength={40} defaultValue={c?.telefono ?? ""} inputMode="tel" />
        </label>
        <label className="pt-field">
          Correo
          <input type="email" name="email" maxLength={160} defaultValue={c?.email ?? ""} />
        </label>
      </div>
      {lugares.length > 0 && (
        <label className="pt-field">
          Dónde está
          <select name="lugarId" defaultValue={c?.lugarId ?? ""}>
            <option value="">—</option>
            {lugares.map((l) => (
              <option key={l.id} value={l.id}>
                {lugarTitulo(l)}
                {l.direccion ? ` (${l.direccion})` : ""}
              </option>
            ))}
          </select>
        </label>
      )}
      <fieldset className="pt-fieldset">
        <legend>Papel en la compra</legend>
        <div className="pc-chips">
          {PAPEL_ORDEN.map((p) => (
            <label key={p} className="pc-check">
              <input type="checkbox" name="papel" value={p} defaultChecked={c?.papeles?.includes(p) ?? false} /> {PAPEL_LABEL[p]}
            </label>
          ))}
        </div>
        <label className="pc-check">
          <input type="checkbox" name="decisor" value="1" defaultChecked={c?.decisorPrincipal ?? false} /> Es el decisor principal
        </label>
      </fieldset>
      <label className="pt-field">
        Notas
        <textarea name="notas" maxLength={500} defaultValue={c?.notas ?? ""} />
      </label>
    </>
  );
}

export function PersonasBlock({ data, companyId, duda }: { data: CentroFicha; companyId: number; duda?: { candidatoId: number; datos: PersonaDatos } | null }) {
  if (!data.visible) {
    return (
      <section className="pt-card" id="personas" aria-labelledby="contactos-title">
        <h2 id="contactos-title">Personas</h2>
        <p className="pt-muted">Las personas, los lugares y el sondeo de esta empresa los ve su vendedor.</p>
      </section>
    );
  }
  const c = data.centro;
  if (!c) return null;
  const { personas, lugares } = c;
  const principal = contactoPrincipal(personas);
  const lugarDe = new Map(lugares.map((l) => [l.id, l]));
  const candidato = duda ? personas.find((p) => p.id === duda.candidatoId) : undefined;
  // queda la que es decisor principal, si alguna lo es
  const repetidas = data.canEdit
    ? personasRepetidas(personas).map(({ a, b, motivo }) => {
        const [keep, drop] = b.decisorPrincipal && !a.decisorPrincipal ? [b, a] : [a, b];
        return { keepId: keep.id, dropId: drop.id, texto: `${keep.nombre} y ${drop.nombre} parecen la misma persona (${motivo}).` };
      })
    : [];
  return (
    <section className="pt-card" id="personas" aria-labelledby="contactos-title">
      <div className="pt-section-head">
        <h2 id="contactos-title" style={{ margin: 0 }}>
          Personas
        </h2>
        {c.decisor ? <span className="pt-small">Decide: {c.decisor.nombre}</span> : <span className="pt-small pt-muted">Falta saber quién decide</span>}
      </div>
      {data.canEdit && candidato && duda && <DudaPersona action={guardarPersonaAction} companyId={companyId} candidato={candidato} datos={duda.datos} />}
      <RepetidosAviso pares={repetidas} action={fusionarPersonasAction} companyId={companyId} que="personas" />
      {principal && (
        <div className="pc-llamar">
          <a className="pt-btn pt-btn-primary" href={principal.tel}>
            📞 Llamar a {principal.persona.nombre.split(" ")[0]}
          </a>
          {principal.wa && (
            <a className="pt-btn" href={principal.wa} target="_blank" rel="noopener noreferrer">
              WhatsApp
            </a>
          )}
          <span className="pt-small pt-muted">({principal.motivo})</span>
        </div>
      )}
      {personas.length === 0 ? (
        <p className="pt-muted">Sin personas.{data.canEdit ? " Agrega quién ve las llantas y quién aprueba la compra." : ""}</p>
      ) : (
        <ul className="pt-list">
          {personas.map((p) => {
            const ph = phoneLinks(p.telefono);
            const lugar = p.lugarId ? lugarDe.get(p.lugarId) : null;
            return (
              <li key={p.id} id={`persona-${p.id}`}>
                <div className="pc-lugar-head">
                  <strong>{p.nombre}</strong>
                  {p.cargo && <span className="pt-muted">· {p.cargo}</span>}
                  {p.decisorPrincipal && <span className="pt-tag pc-tag-centro">Decisor principal</span>}
                </div>
                {(p.papeles?.length ?? 0) > 0 && (
                  <div className="pc-chips">
                    {PAPEL_ORDEN.filter((x) => p.papeles?.includes(x)).map((x) => (
                      <span key={x} className="pt-tag pc-tag-papel">
                        {PAPEL_LABEL[x]}
                      </span>
                    ))}
                  </div>
                )}
                {lugar && <div className="pt-small pt-muted">En: {lugarTitulo(lugar)}</div>}
                <div className="pt-small">
                  {p.telefono && <span>{p.telefono}</span>}
                  {p.telefono && p.email && " · "}
                  {p.email && <a href={`mailto:${p.email}`}>{p.email}</a>}
                </div>
                {p.notas && <div className="pt-small pt-muted">{p.notas}</div>}
                <div className="pc-acts">
                  {ph && (
                    <a className="pt-btn pt-btn-sm" href={ph.tel}>
                      📞 Llamar
                    </a>
                  )}
                  {ph?.wa && (
                    <a className="pt-btn pt-btn-sm" href={ph.wa} target="_blank" rel="noopener noreferrer">
                      WhatsApp
                    </a>
                  )}
                  {data.canEdit && !p.decisorPrincipal && (
                    <form action={decisorAction}>
                      <input type="hidden" name="companyId" value={companyId} />
                      <input type="hidden" name="contactId" value={p.id} />
                      <button type="submit" className="pt-btn pt-btn-sm pt-btn-dark">
                        Es quien decide
                      </button>
                    </form>
                  )}
                </div>
                {data.canEdit && (
                  <details className="pc-edit">
                    <summary className="pt-small">Editar</summary>
                    <form action={guardarPersonaAction} className="pt-stack" style={{ marginTop: "0.5rem", gap: "0.5rem" }}>
                      <input type="hidden" name="companyId" value={companyId} />
                      <input type="hidden" name="contactId" value={p.id} />
                      <PersonaFields c={p} lugares={lugares} />
                      <div className="pt-row">
                        <button className="pt-btn pt-btn-sm pt-btn-dark" type="submit">
                          Guardar
                        </button>
                      </div>
                    </form>
                    <FusionarCon
                      action={fusionarPersonasAction}
                      companyId={companyId}
                      keepId={p.id}
                      opciones={personas.filter((x) => x.id !== p.id).map((x) => ({ id: x.id, label: [x.nombre, x.cargo, x.telefono].filter(Boolean).join(" · ") }))}
                      ayuda="Une las dos en una: se suman los papeles, queda el cargo más reciente y no se pierde ningún dato."
                    />
                    <form action={deleteContact} style={{ marginTop: "0.4rem" }}>
                      <input type="hidden" name="companyId" value={companyId} />
                      <input type="hidden" name="contactId" value={p.id} />
                      <button className="pt-btn pt-btn-sm pt-btn-danger" type="submit">
                        Eliminar persona
                      </button>
                    </form>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {data.canEdit && (
        <details className="pc-add" open={personas.length === 0}>
          <summary>
            <strong>Agregar persona</strong>
          </summary>
          <form action={guardarPersonaAction} className="pt-stack" style={{ marginTop: "0.5rem", gap: "0.5rem" }}>
            <input type="hidden" name="companyId" value={companyId} />
            <PersonaFields lugares={lugares} />
            <div className="pt-row">
              <button className="pt-btn pt-btn-primary" type="submit">
                Agregar
              </button>
            </div>
          </form>
        </details>
      )}
    </section>
  );
}
