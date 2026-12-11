/**
 * Corrida M (sección 12, puntos 3 y 7) — bloque "Flota por marca" de la ficha: la tabla (en el teléfono, tarjetas) gana la
 * columna Modelo (el del grupo o "varios") y el indicador "Modelos conocidos: 62% de la flota"; debajo, el asistente de
 * consulta (un grupo por tarjeta, del más grande al más chico, con la placa sugerida, "Consultar en SUNARP" y el campo del
 * modelo con sugerencias, aplicado a todo el grupo por defecto) y la importación de la lista de flota del cliente.
 * Los datos llegan en la ronda principal de la ficha (fleetByBrand, fleetModelView y modelSuggestions a la vez).
 */
import Link from "next/link";
import type { Company, FleetModelVehicle, ModelSuggestion } from "@/lib/portal/store/types";
import type { BrandBlock } from "@/lib/portal/ui/fleet";
import { yearRange } from "@/lib/portal/ui/fleet";
import { confianzaLabel, fmtInt } from "@/lib/portal/ui/labels";
import { placaDisplay, textKey } from "@/lib/portal/vehiculo/keys";
import { agruparFlota, modelosPorFila, pct, planMuestreo, planTexto, type GrupoFlota } from "@/lib/portal/vehiculo/muestreo";
import { InferidaTag, MtcTag } from "../../_components/bits";
import { guardarModeloAction } from "./modelo-actions";
import { ListaFlotaImport } from "./ListaFlotaImport";
import { SunarpButton } from "./SunarpButton";
import "./vehiculo.css";

const MAX_GRUPOS = 8;
/** Grupos a la vista (los más grandes); el resto, en "Ver N grupos más". */
const VISIBLES = 3;

const grupoTitulo = (g: GrupoFlota) => [g.marca ?? "Sin marca", g.clase ?? "Sin clase", g.anio ?? "año —", g.ejes !== null ? `${g.ejes} ejes` : null].filter(Boolean).join(" · ");
const dlId = (marca: string | null) => `vh-dl-${textKey(marca) || "X"}`;

function ModeloCell({ modelo }: { modelo: string | null | undefined }) {
  if (!modelo) return <span className="pt-muted">—</span>;
  return modelo === "varios" ? <span className="pt-muted">varios</span> : <span className="pt-mono">{modelo}</span>;
}

function GrupoCard({ g, companyId, sugerencias }: { g: GrupoFlota; companyId: number; sugerencias: boolean }) {
  const placa = placaDisplay(g.placaSugerida ?? g.placas[0]);
  return (
    <li className="pt-card vh-grupo">
      <div className="vh-grupo-head">
        <strong>{grupoTitulo(g)}</strong>
        <span className="vh-grupo-n">
          {fmtInt(g.unidades)} unid.{g.conModelo ? ` · ${fmtInt(g.conModelo)} con modelo probable` : ""}
        </span>
      </div>
      <div className="vh-grupo-placa">
        <span className="pt-muted pt-small">Placa sugerida</span> <strong className="pt-mono">{placa}</strong>
      </div>
      <SunarpButton placa={placa} />
      <form action={guardarModeloAction} className="vh-form">
        <input type="hidden" name="companyId" value={companyId} />
        <input type="hidden" name="placa" value={placa} />
        <label className="pt-field">
          Modelo que viste
          <input type="text" name="modelo" required maxLength={60} placeholder="17.230, O500, FH 460" autoComplete="off" list={sugerencias ? dlId(g.marca) : undefined} />
        </label>
        <label className="vh-check">
          <input type="checkbox" name="aplicarGrupo" defaultChecked />
          <span>Aplicar a todo el grupo ({fmtInt(g.unidades)} unid.) como modelo probable</span>
        </label>
        <label className="pt-field vh-origen">
          Dónde lo viste
          <select name="origen" defaultValue="sunarp_usuario">
            <option value="sunarp_usuario">Consulta SUNARP</option>
            <option value="inspeccion">Inspección</option>
          </select>
        </label>
        <button type="submit" className="pt-btn pt-btn-primary">
          Guardar modelo
        </button>
      </form>
    </li>
  );
}

export function FlotaBlock({
  company,
  brands,
  vehicles,
  sugerencias,
  canEdit,
  canTabla,
}: {
  company: Company;
  brands: BrandBlock[];
  vehicles: FleetModelVehicle[];
  sugerencias: ModelSuggestion[];
  canEdit: boolean;
  canTabla: boolean;
}) {
  const manual = company.origen === "manual";
  const grupos = agruparFlota(vehicles);
  const plan = planMuestreo(grupos);
  const filas = modelosPorFila(vehicles);
  const pendientes = plan.pendientes.slice(0, MAX_GRUPOS);
  const porMarca = new Map<string, string[]>();
  for (const s of sugerencias) porMarca.set(s.marcaKey, [...(porMarca.get(s.marcaKey) ?? []), s.modelo]);
  const marcasPendientes = [...new Set(pendientes.map((g) => g.marca))];
  const empresa = company.razonSocial;

  return (
    <section className="pt-card" id="flota" aria-labelledby="flota-title">
      <div className="pt-section-head">
        <h2 id="flota-title">Flota por marca</h2>
        <span className="pt-muted pt-small">
          {brands.length} marca{brands.length === 1 ? "" : "s"}
        </span>
      </div>
      {brands.length === 0 ? (
        <p className="pt-muted">{manual ? "Sin vehículos del padrón: la flota de esta empresa no viene del MTC." : "Sin vehículos en el padrón."}</p>
      ) : (
        <>
          {plan.total > 0 && (
            <div className="vh-kpi" aria-label={`Modelos conocidos: ${pct(plan.coberturaActual)} de la flota`}>
              <div className="vh-kpi-num">{pct(plan.coberturaActual)}</div>
              <div className="vh-kpi-text">
                <div className="vh-kpi-label">Modelos conocidos</div>
                <div className="pt-small pt-muted">
                  {fmtInt(plan.conocidos)} de {fmtInt(plan.total)} unidades de la flota
                </div>
                <div className="vh-bar" aria-hidden="true">
                  <span style={{ width: pct(plan.coberturaActual) }} />
                </div>
                {plan.consultas.length > 0 && <div className="pt-small vh-plan">{planTexto(plan, empresa)}</div>}
              </div>
            </div>
          )}

          <div className="pt-table-wrap vh-table">
            <table className="pt-table">
              <thead>
                <tr>
                  <th>Marca / clase</th>
                  <th>Modelo</th>
                  <th>Años</th>
                  <th className="pt-num">Unidades</th>
                  <th className="pt-num">
                    Llantas <MtcTag label="dato MTC" />
                  </th>
                  <th>
                    Medida probable <InferidaTag />
                  </th>
                </tr>
              </thead>
              <tbody>
                {brands.map((b) => [
                  <tr className="pt-brand-row" key={b.marca}>
                    <td>{b.marca}</td>
                    <td>
                      <ModeloCell modelo={filas.get(b.marca)} />
                    </td>
                    <td>{yearRange(b.anioMin, b.anioMax)}</td>
                    <td className="pt-num">{fmtInt(b.unidades)}</td>
                    <td className="pt-num">{fmtInt(b.llantas)}</td>
                    <td />
                  </tr>,
                  ...b.clases.map((g) => (
                    <tr key={`${b.marca}|${g.clase ?? ""}`}>
                      <td style={{ paddingLeft: "1.4rem" }}>{g.clase ?? "Sin clase"}</td>
                      <td>
                        <ModeloCell modelo={filas.get(`${b.marca}|${g.clase ?? ""}`)} />
                      </td>
                      <td>{yearRange(g.anioMin, g.anioMax)}</td>
                      <td className="pt-num">{fmtInt(g.unidades)}</td>
                      <td className="pt-num">
                        {fmtInt(g.llantas)}
                        {g.unidadesConLlantas < g.unidades && <div className="pt-muted pt-small">{fmtInt(g.unidadesConLlantas)} con dato</div>}
                      </td>
                      <td>
                        <span className="pt-mono">{g.medidaProbable ?? "—"}</span>
                        {g.medidaProbable && <div className="pt-muted pt-small">confianza {confianzaLabel(g.confianza)}</div>}
                      </td>
                    </tr>
                  )),
                ])}
              </tbody>
            </table>
          </div>

          {/* teléfono: una tarjeta por marca, sin tabla ni desplazamiento lateral */}
          <ul className="vh-cards" aria-label="Flota por marca">
            {brands.map((b) => (
              <li key={b.marca} className="vh-brand">
                <div className="vh-brand-head">
                  <strong>{b.marca}</strong>
                  <span>{fmtInt(b.unidades)} unid.</span>
                </div>
                <ul className="vh-clases">
                  {b.clases.map((g) => {
                    const modelo = filas.get(`${b.marca}|${g.clase ?? ""}`);
                    return (
                      <li key={`${b.marca}|${g.clase ?? ""}`}>
                        <div className="vh-clase-line">
                          <span>{g.clase ?? "Sin clase"}</span>
                          <span className="pt-muted">
                            {fmtInt(g.unidades)} unid. · {yearRange(g.anioMin, g.anioMax)}
                          </span>
                        </div>
                        <div className="pt-small">
                          Modelo: <ModeloCell modelo={modelo} /> · Medida: <span className="pt-mono">{g.medidaProbable ?? "—"}</span>{" "}
                          <span className="pt-muted">({confianzaLabel(g.confianza)})</span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>

          {canEdit && pendientes.length > 0 && (
            <details className="vh-asistente" open>
              <summary>
                <strong>Consultar modelos</strong>{" "}
                <span className="pt-muted pt-small">
                  {fmtInt(plan.pendientes.length)} grupo{plan.pendientes.length === 1 ? "" : "s"} sin consultar
                </span>
              </summary>
              <p className="pt-small pt-muted">
                Una placa por grupo (marca, clase, año y ejes), del más grande al más chico. El botón copia la placa y abre SUNARP en otra pestaña; al volver, escribe el
                modelo que viste.
              </p>
              <ul className="vh-grupos">
                {pendientes.slice(0, VISIBLES).map((g) => (
                  <GrupoCard key={g.key} g={g} companyId={company.id} sugerencias={(porMarca.get(textKey(g.marca)) ?? []).length > 0} />
                ))}
              </ul>
              {pendientes.length > VISIBLES && (
                <details className="vh-mas">
                  <summary>
                    Ver {fmtInt(pendientes.length - VISIBLES)} grupo{pendientes.length - VISIBLES === 1 ? "" : "s"} más
                  </summary>
                  <ul className="vh-grupos">
                    {pendientes.slice(VISIBLES).map((g) => (
                      <GrupoCard key={g.key} g={g} companyId={company.id} sugerencias={(porMarca.get(textKey(g.marca)) ?? []).length > 0} />
                    ))}
                  </ul>
                </details>
              )}
              {plan.pendientes.length > pendientes.length && <p className="pt-small pt-muted">…y {fmtInt(plan.pendientes.length - pendientes.length)} grupos más pequeños.</p>}
              {marcasPendientes.map((m) => {
                const list = porMarca.get(textKey(m)) ?? [];
                return list.length ? (
                  <datalist key={dlId(m)} id={dlId(m)}>
                    {list.map((x) => (
                      <option key={x} value={x} />
                    ))}
                  </datalist>
                ) : null;
              })}
            </details>
          )}
          {plan.total > 0 && pendientes.length === 0 && <p className="pt-small pt-muted">Todos los grupos tienen un modelo consultado.</p>}
        </>
      )}

      {canEdit && (
        <details className="vh-asistente">
          <summary>
            <strong>Importar lista de flota del cliente</strong>
          </summary>
          <ListaFlotaImport companyId={company.id} />
        </details>
      )}
      {canTabla && (
        <p className="pt-small" style={{ marginTop: "0.6rem" }}>
          <Link href="/portal/modelos">Modelos y medidas</Link> <span className="pt-muted">· modelos sin medida y medida de equipo original</span>
        </p>
      )}
    </section>
  );
}
