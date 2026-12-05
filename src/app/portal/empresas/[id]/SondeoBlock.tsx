/**
 * Corrida P — bloque "Sondeo" de la ficha: cada pregunta activa del juego de la empresa (revendedor: el suyo, corto) con
 * su respuesta, quién y cuándo; el indicador ("Sondeo 6 de 11 · faltan 2 clave"); editar cada respuesta con un toque
 * (formulario según el tipo); lo que el sistema ya sabe, propuesto con su origen para confirmar o corregir; y las
 * respuestas a preguntas desactivadas (o de otro juego), aparte: nunca se pierden.
 */
import Link from "next/link";
import { valorTexto, type SondeoItem } from "@/lib/portal/sondeo/estado";
import type { Propuesta } from "@/lib/portal/sondeo/propuestas";
import type { SondeoPregunta, SondeoRespuesta, SondeoValor } from "@/lib/portal/store/types";
import { JUEGO_LABEL, MEDIDA_FILAS, ORIGEN_RESPUESTA } from "@/lib/portal/ui/centro";
import { formatLimaDateTime } from "@/lib/portal/ui/time";
import type { CentroFicha } from "./centro-data";
import { confirmarPropuestaAction, responderSondeoAction } from "./sondeo-actions";
import "./centro.css";

function Detalle({ p, v }: { p: SondeoPregunta; v: string | null | undefined }) {
  if (!p.detalle) return null;
  return (
    <label className="pt-field">
      {p.detalle}
      <input type="text" name="detalle" maxLength={300} defaultValue={v ?? ""} />
    </label>
  );
}

/** Campos del formulario según el tipo de la pregunta, con la respuesta vigente ya puesta. */
function Campos({ p, v, proveedores }: { p: SondeoPregunta; v: SondeoValor | null; proveedores: string[] }) {
  const listId = `prov-${p.id}`;
  switch (p.tipo) {
    case "texto":
      return (
        <>
          <input type="text" name="texto" maxLength={500} aria-label={p.texto} defaultValue={v?.tipo === "texto" ? v.texto : ""} list={p.clave === "proveedor" && proveedores.length ? listId : undefined} />
          {p.clave === "proveedor" && proveedores.length > 0 && (
            <datalist id={listId}>
              {proveedores.map((x) => (
                <option key={x} value={x} />
              ))}
            </datalist>
          )}
        </>
      );
    case "numero":
      return (
        <>
          <div className="pt-form-grid">
            <label className="pt-field">
              Cantidad
              <input type="number" name="numero" min={0} step="any" inputMode="decimal" defaultValue={v?.tipo === "numero" ? v.numero : ""} />
            </label>
            <label className="pt-field">
              Cada cuánto
              <select name="periodo" defaultValue={v?.tipo === "numero" ? (v.periodo ?? "") : /\bmes\b/i.test(p.unidad ?? "") ? "mes" : "anio"}>
                <option value="mes">al mes</option>
                <option value="anio">al año</option>
                {p.unidad && <option value="">{p.unidad}</option>}
              </select>
            </label>
          </div>
          <Detalle p={p} v={v?.tipo === "numero" ? v.detalle : null} />
        </>
      );
    case "si_no":
      return (
        <>
          <div className="pc-chips">
            <label className="pc-check">
              <input type="radio" name="si" value="1" defaultChecked={v?.tipo === "si_no" && v.si} /> Sí
            </label>
            <label className="pc-check">
              <input type="radio" name="si" value="0" defaultChecked={v?.tipo === "si_no" && !v.si} /> No
            </label>
          </div>
          <Detalle p={p} v={v?.tipo === "si_no" ? v.detalle : null} />
        </>
      );
    case "opcion":
      return (
        <>
          <div className="pc-chips">
            {p.opciones.map((o) => (
              <label key={o} className="pc-check">
                <input type="radio" name="opcion" value={o} defaultChecked={v?.tipo === "opcion" && v.opcion === o} /> {o}
              </label>
            ))}
          </div>
          <Detalle p={p} v={v?.tipo === "opcion" ? v.detalle : null} />
        </>
      );
    case "opciones":
      return (
        <>
          <div className="pc-chips">
            {p.opciones.map((o) => (
              <label key={o} className="pc-check">
                <input type="checkbox" name="opciones" value={o} defaultChecked={v?.tipo === "opciones" && v.opciones.includes(o)} /> {o}
              </label>
            ))}
          </div>
          <Detalle p={p} v={v?.tipo === "opciones" ? v.detalle : null} />
        </>
      );
    case "medida": {
      const actuales = v?.tipo === "medida" ? v.medidas : [];
      const filas = Math.max(MEDIDA_FILAS, actuales.length + 2);
      return (
        <div className="pc-medidas">
          <div className="pc-medida-row pt-small pt-muted">
            <span>Medida</span>
            <span>Unidades (si lo saben)</span>
          </div>
          {Array.from({ length: filas }, (_, i) => (
            <div key={i} className="pc-medida-row">
              <input type="text" name={`medida_${i}`} maxLength={30} placeholder={i === 0 ? "295/80R22.5" : ""} defaultValue={actuales[i]?.medida ?? ""} aria-label={`Medida ${i + 1}`} />
              <input type="number" name={`unidades_${i}`} min={0} inputMode="numeric" defaultValue={actuales[i]?.unidades ?? ""} aria-label={`Unidades de la medida ${i + 1}`} />
            </div>
          ))}
        </div>
      );
    }
    case "marca":
      return <input type="text" name="marcas" maxLength={300} aria-label={p.texto} placeholder="Aeolus, Michelin" defaultValue={v?.tipo === "marca" ? v.marcas.join(", ") : ""} />;
  }
}

function Quien({ r, nombres }: { r: SondeoRespuesta; nombres: Map<number, string> }) {
  const quien = r.userId !== null ? (nombres.get(r.userId) ?? "alguien") : "el sistema";
  return (
    <div className="pt-small pt-muted">
      {quien} · {formatLimaDateTime(r.createdAt)} · {ORIGEN_RESPUESTA[r.origen]}
    </div>
  );
}

function Item({ it, companyId, data, props }: { it: SondeoItem; companyId: number; data: CentroFicha; props: Propuesta[] }) {
  const { pregunta: p, respuesta: r } = it;
  return (
    <li id={`p-${p.id}`} className={r ? "pc-q pc-q-ok" : "pc-q"}>
      <div className="pc-lugar-head">
        <strong>{p.texto}</strong>
        {p.esClave && <span className="pt-tag pc-tag-clave">clave</span>}
      </div>
      {r ? (
        <>
          <div className="pc-resp">{valorTexto(r.valor, p)}</div>
          <Quien r={r} nombres={data.nombres} />
        </>
      ) : (
        <div className="pt-small pt-muted">Sin responder{p.ayuda ? ` · ${p.ayuda}` : ""}</div>
      )}
      {!r &&
        props.map((x, i) => (
          <div key={i} className="pc-prop">
            <div>
              <span className="pt-tag pc-tag-sug">propuesto</span> {valorTexto(x.valor, p)}
            </div>
            <div className="pt-small pt-muted">{x.origen}</div>
            {data.canEdit && (
              <form action={confirmarPropuestaAction}>
                <input type="hidden" name="companyId" value={companyId} />
                <input type="hidden" name="preguntaId" value={p.id} />
                <input type="hidden" name="idx" value={i} />
                <button type="submit" className="pt-btn pt-btn-sm pt-btn-dark">
                  Confirmar
                </button>
              </form>
            )}
          </div>
        ))}
      {data.canEdit && (
        <details className="pc-edit">
          <summary className="pt-small">{r ? "Editar" : props.length ? "Corregir / responder" : "Responder"}</summary>
          <form action={responderSondeoAction} className="pt-stack" style={{ gap: "0.5rem", marginTop: "0.5rem" }}>
            <input type="hidden" name="companyId" value={companyId} />
            <input type="hidden" name="preguntaId" value={p.id} />
            <Campos p={p} v={r?.valor ?? null} proveedores={data.proveedores} />
            <div className="pt-row">
              <button type="submit" className="pt-btn pt-btn-sm pt-btn-primary">
                Guardar
              </button>
            </div>
          </form>
        </details>
      )}
    </li>
  );
}

export function SondeoBlock({ data, companyId }: { data: CentroFicha; companyId: number }) {
  const s = data.sondeo;
  if (!data.visible || !s) return null;
  const { estado } = s;
  return (
    <section className="pt-card" id="sondeo" aria-labelledby="sondeo-title">
      <div className="pt-section-head">
        <h2 id="sondeo-title" style={{ margin: 0 }}>
          Sondeo{s.juego === "revendedor" ? " (revendedor)" : ""}
        </h2>
        <span className={`pc-indicador${estado.clavesCompletas ? " pc-indicador-ok" : ""}`}>{estado.indicador}</span>
      </div>
      {s.juego !== "principal" && <p className="pt-small pt-muted" style={{ marginTop: 0 }}>Usa el juego «{JUEGO_LABEL[s.juego]}» por su tipo de cliente.</p>}
      {s.juego === "principal" && data.tipo.sugerido && data.tipo.tipo === "revendedor" && (
        <p className="pt-small pt-muted" style={{ marginTop: 0 }}>
          Parece revendedor: confirma el tipo de cliente arriba para usar su sondeo corto.
        </p>
      )}
      {estado.items.length === 0 ? (
        <p className="pt-muted">No hay preguntas activas en este sondeo.</p>
      ) : (
        <ul className="pt-list">
          {estado.items.map((it) => (
            <Item key={it.pregunta.id} it={it} companyId={companyId} data={data} props={data.propuestas.get(it.pregunta.id) ?? []} />
          ))}
        </ul>
      )}
      {data.inactivas.length > 0 && (
        <details className="pc-edit" style={{ marginTop: "0.8rem" }}>
          <summary className="pt-small">Otras respuestas guardadas ({data.inactivas.length}): preguntas desactivadas o de otro juego</summary>
          <ul className="pt-list" style={{ marginTop: "0.5rem" }}>
            {data.inactivas.map((it) => (
              <li key={it.pregunta.id}>
                <div>
                  <strong>{it.pregunta.texto}</strong> <span className="pt-small pt-muted">({it.pregunta.activa ? JUEGO_LABEL[it.pregunta.juego] : "desactivada"})</span>
                </div>
                <div className="pc-resp">{valorTexto(it.respuesta!.valor, it.pregunta)}</div>
                <Quien r={it.respuesta!} nombres={data.nombres} />
              </li>
            ))}
          </ul>
        </details>
      )}
      {data.canPreguntas && (
        <p className="pt-small" style={{ margin: "0.8rem 0 0" }}>
          <Link href="/portal/sondeo/preguntas">Editar las preguntas del sondeo</Link>
        </p>
      )}
    </section>
  );
}
