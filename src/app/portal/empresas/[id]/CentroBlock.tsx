/**
 * Corrida P — paso 1 en la ficha: etiqueta de avance (corrida U: "Centro de compra: por ubicar" → "… oficina visitada" →
 * "… ubicado" → "… decisor identificado", en color neutro), tipo de cliente con un toque (el sugerido dice "sugerido" y su motivo) y los lugares de la empresa (el
 * centro principal primero), con "Cómo llegar" al punto exacto si hay coordenadas. Se agrega un lugar desde SUNAT
 * (domicilio fiscal o local anexo), escribiendo la dirección o con "Estoy aquí". Reemplaza a "Agregar / Editar dirección de
 * operación": esa dirección ya es un lugar (origen "operacion") y se edita aquí.
 */
import type { AvanceInfo } from "@/lib/portal/centro/avance";
import { avanceOpcion, LUGAR_LABEL } from "@/lib/portal/centro/avance";
import { TIPO_CLIENTE_LABEL, type TipoClienteInfo } from "@/lib/portal/centro/tipo-cliente";
import { TIPOS_CLIENTE, TIPOS_LUGAR, type CompanyPlace } from "@/lib/portal/store/types";
import { lugarDireccion, lugarMapa, lugarTitulo, ORIGEN_LUGAR } from "@/lib/portal/ui/centro";
import { fmtInt } from "@/lib/portal/ui/labels";
import { formatLimaDateTime } from "@/lib/portal/ui/time";
import { CopyButton } from "../../match/client";
import type { CentroFicha } from "./centro-data";
import { agregarLugarAction, centroLugarAction, centroPrincipalAction, editarLugarAction, fusionarLugaresAction, lugarSunatAction, tipoClienteAction, visitaLugarAction } from "./centro-actions";
import { FusionarCon, RepetidosAviso } from "./Fusionar";
import { lugaresRepetidos } from "@/lib/portal/centro/duplicados";
import { EstoyAqui } from "./EstoyAqui";
import "./centro.css";

/** "Centro de compra: ubicado"; `sinNombre` ("Ubicado") donde "Centro de compra" ya está escrito al lado (el bloque). */
export function AvanceTag({ avance, sinNombre = false }: { avance: AvanceInfo; sinNombre?: boolean }) {
  return (
    <span className={`pc-avance pc-avance-${avance.avance}`} title="Centro de compra: dónde están las unidades y las llantas, y quién decide la compra">
      {sinNombre ? avanceOpcion(avance.avance) : avance.label}
    </span>
  );
}

/** Tipo de cliente: confirmado, o el sugerido con su motivo; confirmar o cambiar con un toque. */
export function TipoClienteBlock({ companyId, tipo, canEdit }: { companyId: number; tipo: TipoClienteInfo; canEdit: boolean }) {
  return (
    <div className="pc-tipo" id="tipo-cliente">
      <span className="pt-small pt-muted">Tipo de cliente:</span> <strong>{tipo.label}</strong>
      {tipo.sugerido && tipo.tipo !== "sin_clasificar" && (
        <>
          {" "}
          <span className="pt-tag pc-tag-sug">sugerido</span>
          {tipo.motivo && <span className="pt-small pt-muted"> ({tipo.motivo})</span>}
        </>
      )}
      {canEdit && (
        <div className="pc-tipo-acts">
          {tipo.sugerido && tipo.tipo !== "sin_clasificar" && (
            <form action={tipoClienteAction}>
              <input type="hidden" name="companyId" value={companyId} />
              <input type="hidden" name="tipo" value={tipo.tipo} />
              <button type="submit" className="pt-btn pt-btn-sm pt-btn-dark">
                Confirmar: {tipo.label}
              </button>
            </form>
          )}
          <details className="pc-inline">
            <summary className="pt-small">{tipo.sugerido ? "Elegir otro" : "Cambiar"}</summary>
            <form action={tipoClienteAction} className="pc-chips">
              <input type="hidden" name="companyId" value={companyId} />
              {TIPOS_CLIENTE.filter((t) => t !== tipo.tipo || tipo.sugerido).map((t) => (
                <button key={t} type="submit" name="tipo" value={t} className="pt-btn pt-btn-sm">
                  {TIPO_CLIENTE_LABEL[t]}
                </button>
              ))}
              {!tipo.sugerido && (
                <button type="submit" name="tipo" value="sin_confirmar" className="pt-btn pt-btn-sm">
                  Volver al sugerido
                </button>
              )}
            </form>
          </details>
        </div>
      )}
    </div>
  );
}

function LugarFields({ p }: { p?: CompanyPlace }) {
  return (
    <>
      <div className="pt-form-grid">
        <label className="pt-field">
          Qué es
          <select name="tipo" defaultValue={p?.tipo ?? "patio"}>
            {TIPOS_LUGAR.map((t) => (
              <option key={t} value={t}>
                {LUGAR_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="pt-field">
          Nombre corto (opcional)
          <input type="text" name="nombre" maxLength={80} defaultValue={p?.nombre ?? ""} placeholder="Base Lurín" />
        </label>
      </div>
      <label className="pt-field">
        Dirección
        <input type="text" name="direccion" maxLength={200} defaultValue={p?.direccion ?? ""} placeholder="Antigua Panamericana Sur km 38" />
      </label>
      <div className="pt-form-grid">
        <label className="pt-field">
          Distrito
          <input type="text" name="distrito" maxLength={80} defaultValue={p?.distrito ?? ""} placeholder="Lurín" />
        </label>
        <label className="pt-field">
          Unidades ahí (opcional)
          <input type="number" name="unidades" min={0} max={100000} inputMode="numeric" defaultValue={p?.unidades ?? ""} />
        </label>
      </div>
      <label className="pt-field">
        Referencia
        <input type="text" name="referencia" maxLength={200} defaultValue={p?.referencia ?? ""} placeholder="Portón azul frente al grifo" />
      </label>
      <EstoyAqui inicial={p ? { lat: p.lat, lng: p.lng } : undefined} />
      <label className="pc-check">
        <input type="checkbox" name="esCentro" value="1" defaultChecked={p?.esCentro ?? false} /> Es centro de compra (ahí están las unidades y las llantas)
      </label>
    </>
  );
}

function Lugar({ p, companyId, canEdit, otros }: { p: CompanyPlace; companyId: number; canEdit: boolean; otros: CompanyPlace[] }) {
  const mapa = lugarMapa(p);
  const dir = lugarDireccion(p);
  return (
    <li id={`lugar-${p.id}`} className={p.centroPrincipal ? "pc-lugar pc-principal" : "pc-lugar"}>
      <div className="pc-lugar-head">
        <strong>{lugarTitulo(p)}</strong>
        {p.centroPrincipal ? <span className="pt-tag pc-tag-centro">Centro de compra principal</span> : p.esCentro ? <span className="pt-tag pc-tag-centro2">Centro de compra</span> : null}
      </div>
      <div>{dir}</div>
      {p.referencia && <div className="pt-small">Referencia: {p.referencia}</div>}
      <div className="pt-small pt-muted">
        {[
          p.unidades !== null ? `${fmtInt(p.unidades)} unidades ahí` : null,
          p.lat !== null ? "ubicación exacta guardada" : null,
          `origen: ${ORIGEN_LUGAR[p.origen]}`,
          p.visitadoAt ? `visitado el ${formatLimaDateTime(p.visitadoAt)}` : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </div>
      <div className="pc-acts">
        {mapa && (
          <a className="pt-btn pt-btn-sm" href={mapa.url} target="_blank" rel="noopener noreferrer" title={mapa.exacto ? "Abre el mapa en el punto exacto que se guardó." : "Abre el mapa con la dirección."}>
            Cómo llegar
          </a>
        )}
        {(p.direccion || p.distrito) && <CopyButton text={[p.direccion, p.distrito].filter(Boolean).join(", ")} label="Copiar" />}
        {canEdit && (
          <form action={visitaLugarAction}>
            <input type="hidden" name="companyId" value={companyId} />
            <input type="hidden" name="placeId" value={p.id} />
            <button type="submit" className="pt-btn pt-btn-sm">
              Registrar visita aquí
            </button>
          </form>
        )}
        {canEdit && !p.centroPrincipal && (
          <form action={centroPrincipalAction}>
            <input type="hidden" name="companyId" value={companyId} />
            <input type="hidden" name="placeId" value={p.id} />
            <button type="submit" className="pt-btn pt-btn-sm pt-btn-dark">
              {p.esCentro ? "Hacerlo el principal" : "Es el centro de compra"}
            </button>
          </form>
        )}
        {canEdit && p.esCentro && (
          <form action={centroLugarAction}>
            <input type="hidden" name="companyId" value={companyId} />
            <input type="hidden" name="placeId" value={p.id} />
            <input type="hidden" name="on" value="0" />
            <button type="submit" className="pt-btn pt-btn-sm">
              No es centro de compra
            </button>
          </form>
        )}
      </div>
      {canEdit && (
        <details className="pc-edit">
          <summary className="pt-small">Editar lugar</summary>
          <form action={editarLugarAction} className="pt-stack" style={{ gap: "0.5rem", marginTop: "0.5rem" }}>
            <input type="hidden" name="companyId" value={companyId} />
            <input type="hidden" name="placeId" value={p.id} />
            <LugarFields p={p} />
            <div className="pt-row">
              <button className="pt-btn pt-btn-sm pt-btn-dark" type="submit">
                Guardar
              </button>
            </div>
          </form>
          <FusionarCon
            action={fusionarLugaresAction}
            companyId={companyId}
            keepId={p.id}
            opciones={otros.map((o) => ({ id: o.id, label: [lugarTitulo(o), lugarDireccion(o)].filter(Boolean).join(" · ") }))}
            ayuda="Une los dos en uno: queda el centro de compra, se completan los datos y las personas pasan al que queda."
          />
        </details>
      )}
    </li>
  );
}

export function LugaresBlock({ data, companyId }: { data: CentroFicha; companyId: number }) {
  const c = data.centro;
  if (!c) return null;
  const { lugares } = c;
  return (
    <section className="pt-card" id="lugares" aria-labelledby="lugares-title">
      <div className="pt-section-head">
        <h2 id="lugares-title" style={{ margin: 0 }}>
          Centro de compra y lugares
        </h2>
        <AvanceTag avance={c.avance} sinNombre />
      </div>
      {c.avance.faltan.length > 0 && (
        <p className="pt-small pt-muted" style={{ marginTop: 0 }}>
          {c.avance.faltan.includes("ubicar_centro")
            ? "Falta ubicar el centro de compra: dónde están las unidades y las llantas (la dirección registrada muchas veces es solo la oficina)."
            : "Falta identificar quién decide la compra."}
        </p>
      )}
      {data.canEdit && (
        <RepetidosAviso
          pares={lugaresRepetidos(lugares).map(({ a, b, motivo }) => {
            const [keep, drop] = b.centroPrincipal || (b.esCentro && !a.esCentro) ? [b, a] : [a, b];
            return { keepId: keep.id, dropId: drop.id, texto: `${lugarTitulo(keep)} y ${lugarTitulo(drop)} parecen el mismo lugar (${motivo}).` };
          })}
          action={fusionarLugaresAction}
          companyId={companyId}
          que="lugares"
        />
      )}
      {lugares.length === 0 ? (
        <p className="pt-muted">Aún no hay lugares.{data.canEdit ? " Agrega la oficina o, mejor, el patio o taller donde están las unidades." : ""}</p>
      ) : (
        <ul className="pt-list">
          {lugares.map((p) => (
            <Lugar key={p.id} p={p} companyId={companyId} canEdit={data.canEdit} otros={lugares.filter((o) => o.id !== p.id)} />
          ))}
        </ul>
      )}
      {data.canEdit && (
        <details className="pc-add" open={lugares.length === 0}>
          <summary>
            <strong>Agregar lugar</strong>
          </summary>
          {data.sunatOpciones.length > 0 && (
            <form action={lugarSunatAction} className="pt-stack pc-sunat" style={{ gap: "0.5rem" }}>
              <input type="hidden" name="companyId" value={companyId} />
              <label className="pt-field">
                Desde SUNAT
                <select name="sunat" defaultValue={data.sunatOpciones[0].value}>
                  {data.sunatOpciones.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.texto}
                    </option>
                  ))}
                </select>
              </label>
              <label className="pc-check">
                <input type="checkbox" name="esCentro" value="1" /> Es centro de compra
              </label>
              <div className="pt-row">
                <button type="submit" className="pt-btn pt-btn-sm">
                  Agregar desde SUNAT
                </button>
              </div>
            </form>
          )}
          <form action={agregarLugarAction} className="pt-stack" style={{ gap: "0.5rem", marginTop: "0.6rem" }}>
            <input type="hidden" name="companyId" value={companyId} />
            <p className="pt-small pt-muted" style={{ margin: 0 }}>
              {data.sunatOpciones.length > 0 ? "O escribe la dirección, o usa «Estoy aquí» si estás en el lugar:" : "Escribe la dirección, o usa «Estoy aquí» si estás en el lugar:"}
            </p>
            <LugarFields />
            <div className="pt-row">
              <button type="submit" className="pt-btn pt-btn-primary">
                Guardar lugar
              </button>
            </div>
          </form>
        </details>
      )}
    </section>
  );
}
