/**
 * Prospectos: empresas del padrón MTC con búsqueda, filtros (por searchParams, en el servidor) y paginación.
 * Tabla en escritorio; tarjetas en el celular. Cada empresa muestra unidades, llantas en piso (MTC), medidas probables con
 * sus unidades (inferidas), participación y si es cliente, sin entrar a la ficha (corrida F, punto 2).
 * Corrida G: por defecto ordena por atractivo; filtro por nivel y, en cada empresa, su nivel (estimación) con la
 * explicación de una línea.
 * Corrida L: filtro por distrito (aparece con un departamento elegido; ?dist=<código INEI>) y en cada empresa su dirección
 * (la de operación manda; si no, el domicilio fiscal de SUNAT) con Cómo llegar y copiar, y el aviso de SUNAT.
 * Corrida P: filtros por avance del paso 1 (?av=) y tipo de cliente (?tc=, confirmado o sugerido); en cada empresa su
 * avance (Flota y Sin clasificar), su tipo si es otro (con "sugerido") y, si el sondeo confirmó sus medidas, CONFIRMADO con
 * esas medidas en lugar de las inferidas. Solo etiquetas: ningún dato de personas.
 * Corrida U: la etapa de cada empresa (Sin asignar, Asignada · sin agendar, Agendada…) junto al nombre; el centro de compra
 * queda como etiqueta secundaria ("Centro de compra: por ubicar") y el filtro se llama "Centro de compra".
 * Corrida M: sigue en /portal (enlaces con filtros intactos), segunda en el menú; al entrar se cae en la Agenda. Cada
 * empresa que se puede trabajar lleva "Agendar" (la hoja inferior).
 * Corrida U: supervisor y administrador marcan varias (casilla en cada fila) y, con la barra fija, van a "Asignar a… /
 * Liberar" (/portal/reparto/bloque, con el recuento y la confirmación).
 */
import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/lib/portal/auth/session";
import { ESTIMATE_NOTE, explainLine } from "@/lib/portal/scoring/explain";
import { getPortalStore } from "@/lib/portal/store";
import type { CompanyRow, MarcaCount, MedidaCount, PortalStore, PortalUser } from "@/lib/portal/store/types";
import { PortalTimeoutError } from "@/lib/portal/ui/deadline";
import {
  BRAND_SHORTCUTS,
  FLEET_RANGES,
  NIVELES,
  ORDERS,
  PAGE_SIZE,
  SECTORS,
  filtersQuery,
  hasActiveFilters,
  isShortcutActive,
  pageCount,
  parseProspectFilters,
} from "@/lib/portal/ui/filters";
import { loadProspectos, type ProspectosData } from "@/lib/portal/ui/prospectos";
import { fmtInt, sectorLabel } from "@/lib/portal/ui/labels";
import { DemoTag, ExplainLine, InferidaTag, ManualTag, MTC_LEGEND, MtcTag, NivelBadge, TempChip } from "./_components/bits";
import { canCreateCompany } from "@/lib/portal/ui/empresa-nueva";
import { loadPortalConfig } from "@/lib/portal/config";
import { ubicacionEfectiva, ubicacionTexto } from "@/lib/portal/sunat/ubicacion";
import { direccionUi } from "@/lib/portal/ui/direccion";
import { titleCase } from "@/lib/portal/ui/match";
import { DIRECCION_LEGEND, DireccionLine, SunatAvisoTag } from "./_components/Direccion";
import { CentroTags } from "./match/tags";
import { AgendarBoton } from "./_components/Agendar";
import { canSeeAll } from "@/lib/portal/auth/permissions";
import { AVANCES, avanceOpcion } from "@/lib/portal/centro/avance";
import { EtapaTag } from "./_components/EtapaTag";
import { TIPO_CLIENTE_LABEL } from "@/lib/portal/centro/tipo-cliente";
import { sectorDe, sectorOpciones, SIN_CLASIFICAR } from "@/lib/portal/sector/sector";
import { TIPOS_CLIENTE, type MatchSondeoInput } from "@/lib/portal/store/types";
import { BloqueBar } from "./reparto/client";
import { BLOQUE_PATH } from "@/lib/portal/cartera/ui";
import "./match/match.css";
import "./prospectos.css";
import "./reparto/reparto.css";

export const metadata = { title: "Prospectos · Portal 360 Tyres" };

/** Marcas que se listan como casillas (las de más vehículos); las elegidas fuera de esta lista se muestran igual. */
const MARCAS_VISIBLES = 40;

function ClienteTag({ row }: { row: CompanyRow }) {
  return row.esCliente ? <span className="pt-tag pt-tag-client">cliente</span> : <span className="pt-tag pt-tag-prospect">prospecto</span>;
}

/** Medidas probables (inferidas) con cuántas unidades las llevan; "—" si la flota no tiene medida estimada. */
function Medidas({ medidas }: { medidas: MedidaCount[] | undefined }) {
  if (!medidas?.length) return <span className="pt-muted">—</span>;
  return (
    <ul className="pt-medidas">
      {medidas.map((m) => (
        <li key={m.medida}>
          <span className="pt-mono">{m.medida}</span> <span className="pt-muted pt-small">· {fmtInt(m.unidades)} u.</span>
        </li>
      ))}
    </ul>
  );
}

/** Corrida P: las medidas que confirmó el sondeo (reemplazan a las inferidas en la fila). */
function MedidasConfirmadas({ s }: { s: MatchSondeoInput }) {
  return (
    <ul className="pt-medidas">
      {s.medidas.map((m) => (
        <li key={m.medida}>
          <span className="pt-mono">{m.medida}</span>
          {m.unidades ? <span className="pt-muted pt-small"> · {fmtInt(m.unidades)} u.</span> : null}
        </li>
      ))}
      {s.llantasAnio ? <li className="pt-small pt-muted">{fmtInt(s.llantasAnio)} llantas al año (lo dijo)</li> : null}
    </ul>
  );
}

/** Corrida L: la dirección de la fila (operación > fiscal) con Cómo llegar y copiar. */
/** Corrida U: el sector del cliente de la fila (nada si está sin clasificar); "sugerido" si nadie lo confirmó. */
function RowRubro({ row }: { row: CompanyRow }) {
  const s = sectorDe(row);
  if (s.id === SIN_CLASIFICAR) return null;
  return (
    <div className="pt-small pt-pros-rubro">
      {s.label}
      {s.sugerido && <span className="pt-muted"> (sugerido)</span>}
    </div>
  );
}

function RowDireccion({ row }: { row: CompanyRow }) {
  const d = direccionUi(row, row.sunat, loadPortalConfig().sunat);
  return <DireccionLine d={d} lugar={ubicacionTexto(ubicacionEfectiva(row, row.sunat)) || undefined} localesHref={`/portal/empresas/${row.id}#direccion`} />;
}

function rowAviso(row: CompanyRow) {
  return direccionUi(row, row.sunat, loadPortalConfig().sunat).aviso;
}

function Participacion({ row }: { row: CompanyRow }) {
  return (
    <span>
      <strong className="pt-mono">{fmtInt(row.participacion)}</strong>
      <span className="pt-muted pt-small"> / {fmtInt(row.llantasPiso)} en piso</span> {row.participacionDemo && <DemoTag />}
    </span>
  );
}

/** Las marcas como casillas (las de más vehículos); las elegidas fuera de la lista se muestran igual. null: aún cargando. */
function MarcasLista({ marcas, elegidas }: { marcas: MarcaCount[] | null; elegidas: string[] }) {
  const options = (marcas ?? []).slice(0, MARCAS_VISIBLES).map((m) => m.marca);
  for (const m of elegidas) if (!options.includes(m)) options.unshift(m);
  const count = new Map((marcas ?? []).map((m) => [m.marca, m.empresas]));
  return (
    <div className="pt-marcas-list" aria-busy={marcas ? undefined : true}>
      {options.map((m) => (
        <label key={m}>
          <input type="checkbox" name="marca" value={m} defaultChecked={elegidas.includes(m)} />
          {m} {marcas && <span className="pt-muted pt-small">({fmtInt(count.get(m) ?? 0)})</span>}
        </label>
      ))}
      {!marcas && <span className="pt-muted pt-small">Cargando marcas…</span>}
    </div>
  );
}

async function MarcasAsync({ store, elegidas }: { store: PortalStore; elegidas: string[] }) {
  return <MarcasLista marcas={await store.listMarcas().catch(() => [])} elegidas={elegidas} />;
}

export default async function ProspectosPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const store = await getPortalStore();
  const filters = parseProspectFilters(await searchParams);
  let data: ProspectosData;
  try {
    data = await loadProspectos(store, filters, { marcas: false });
  } catch (e) {
    if (!(e instanceof PortalTimeoutError)) throw e;
    console.error(`[portal] ${e.message}`);
    return (
      <div className="pt-stack">
        <h1>Prospectos</h1>
        <p className="pt-card pt-error" role="alert">
          La búsqueda tardó demasiado y se canceló. Vuelve a intentarlo en un momento; si sigue igual, avisa al administrador.
        </p>
        <p>
          <Link className="pt-btn pt-btn-dark" href={`/portal${filtersQuery(filters)}`}>
            Reintentar
          </Link>
        </p>
      </div>
    );
  }
  const { result, departamentos, users, distritos, avance, tipos, confirmado, etapa } = data;
  const conf = (r: CompanyRow) => {
    const c = confirmado.get(r.id);
    return c && c.medidas.length ? c : null;
  };
  const dists = distritos.filter((d): d is typeof d & { ubigeo: string } => !!d.ubigeo);
  const userName = new Map<number, string>(users.map((u: PortalUser) => [u.id, u.nombre.split(" ")[0]]));
  const pages = pageCount(result.total);
  const from = result.total ? (filters.page - 1) * PAGE_SIZE + 1 : 0;
  const to = Math.min(result.total, filters.page * PAGE_SIZE);
  const puedeAgendar = (r: CompanyRow) => user.rol !== "tecnico" && (r.ownerUserId === null || r.ownerUserId === user.id || canSeeAll(user));
  // corrida U: selección múltiple para "Asignar a… / Liberar" (supervisor y administrador)
  const bloque = canSeeAll(user);
  const owner = (r: CompanyRow) => (r.ownerUserId === null ? "—" : r.ownerUserId === user.id ? "Tú" : (userName.get(r.ownerUserId) ?? `#${r.ownerUserId}`));

  return (
    <div className="pt-stack">
      <div className="pt-page-head">
        <h1>Prospectos</h1>
        <span className="pt-muted pt-small">
          {fmtInt(result.total)} empresa{result.total === 1 ? "" : "s"}
          {hasActiveFilters(filters) ? " con estos filtros" : " en el padrón (≥10 unidades)"}
        </span>
        {/* corrida J: empresas que no están en el padrón */}
        {canCreateCompany(user) && (
          <Link className="pt-btn pt-btn-primary pt-btn-sm" href="/portal/empresas/nueva">
            Agregar empresa
          </Link>
        )}
      </div>

      <form className="pt-card pt-filters" method="get" action="/portal">
        <div className="pt-filters-grid">
          <label className="pt-field pt-q">
            Buscar
            <input type="search" name="q" defaultValue={filters.q} placeholder="Razón social o RUC" />
          </label>
          <label className="pt-field">
            Departamento
            <select name="dep" defaultValue={filters.departamento ?? ""}>
              <option value="">Todos</option>
              {departamentos.map((d) => (
                <option key={d.departamento} value={d.departamento}>
                  {d.departamento} ({fmtInt(d.empresas)})
                </option>
              ))}
            </select>
          </label>
          {/* corrida L: el distrito depende del departamento (aparece al filtrar por uno) */}
          {filters.departamento && dists.length > 0 && (
            <label className="pt-field">
              Distrito
              <select name="dist" defaultValue={filters.distrito ?? ""}>
                <option value="">Todos</option>
                {dists.map((d) => (
                  <option key={d.ubigeo} value={d.ubigeo}>
                    {titleCase(d.distrito)} ({fmtInt(d.empresas)})
                  </option>
                ))}
              </select>
            </label>
          )}
          {/* corrida U: "Sector" es ahora el del cliente (rubro); el de siempre (carga / pasajeros / mixto) se llama así */}
          <label className="pt-field">
            Carga o pasajeros
            <select name="sector" defaultValue={filters.sector ?? ""}>
              <option value="">Todos</option>
              {SECTORS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <label className="pt-field">
            Tamaño de flota
            <select name="flota" defaultValue={filters.flota ?? ""}>
              <option value="">Cualquiera</option>
              {FLEET_RANGES.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <label className="pt-field">
            Cliente / prospecto
            <select name="tipo" defaultValue={filters.tipo ?? ""}>
              <option value="">Todos</option>
              <option value="prospecto">Prospectos</option>
              <option value="cliente">Clientes</option>
            </select>
          </label>
          <label className="pt-field">
            Centro de compra
            <select name="av" defaultValue={filters.avance ?? ""}>
              <option value="">Todos</option>
              {AVANCES.map((a) => (
                <option key={a} value={a}>
                  {avanceOpcion(a)}
                </option>
              ))}
            </select>
          </label>
          <label className="pt-field">
            Sector
            <select name="rubro" defaultValue={filters.sectorNegocio ?? ""}>
              <option value="">Todos</option>
              {sectorOpciones().map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="pt-field">
            Tipo de cliente
            <select name="tc" defaultValue={filters.tipoCliente ?? ""}>
              <option value="">Todos</option>
              {TIPOS_CLIENTE.map((t) => (
                <option key={t} value={t}>
                  {TIPO_CLIENTE_LABEL[t]}
                </option>
              ))}
            </select>
          </label>
          <label className="pt-field">
            Ordenar por
            <select name="orden" defaultValue={filters.orden}>
              {ORDERS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="pt-shortcuts">
          <span className="pt-small pt-muted">Marca de vehículo:</span>
          {BRAND_SHORTCUTS.map((s) => {
            const active = isShortcutActive(filters, s.marcas);
            return (
              <Link key={s.label} href={`/portal${filtersQuery(filters, { marcas: active ? [] : s.marcas })}`} aria-pressed={active}>
                {s.label}
              </Link>
            );
          })}
          {filters.marcas.length > 0 && <Link href={`/portal${filtersQuery(filters, { marcas: [] })}`}>Quitar marcas</Link>}
        </div>

        <fieldset className="pt-nivel-pick">
          <legend className="pt-small pt-muted">Nivel (estimación):</legend>
          {NIVELES.map((n) => (
            <label key={n}>
              <input type="checkbox" name="nivel" value={n} defaultChecked={filters.nivel.includes(n)} />
              {n}
            </label>
          ))}
        </fieldset>

        <details className="pt-marcas" open={filters.marcas.length > 0 && !BRAND_SHORTCUTS.some((s) => isShortcutActive(filters, s.marcas))}>
          <summary>
            Elegir marcas{filters.marcas.length ? ` (${filters.marcas.length} elegida${filters.marcas.length === 1 ? "" : "s"}: ${filters.marcas.join(", ")})` : ""}
          </summary>
          {/* corrida R: la lista de marcas (recorre los 150 mil vehículos la primera vez en cada instancia) llega después;
              mientras, las elegidas siguen marcadas */}
          <Suspense fallback={<MarcasLista marcas={null} elegidas={filters.marcas} />}>
            <MarcasAsync store={store} elegidas={filters.marcas} />
          </Suspense>
          <label className="pt-field" style={{ marginTop: "0.6rem", maxWidth: 360 }}>
            Otra marca (separa con comas)
            <input type="text" name="marca" placeholder="p. ej. FOTON, JAC" />
          </label>
        </details>

        <div className="pt-row">
          <button className="pt-btn pt-btn-dark" type="submit">
            Filtrar
          </button>
          {hasActiveFilters(filters) && (
            <Link className="pt-btn" href="/portal">
              Limpiar
            </Link>
          )}
        </div>
      </form>

      <p className="pt-legend">
        <strong>Nivel A, B, C:</strong> {ESTIMATE_NOTE} {MTC_LEGEND} Participación = neumáticos vendidos en los últimos 12 meses (al lado, llantas en piso).
        <br />
        {DIRECCION_LEGEND}
      </p>

      {result.rows.length === 0 ? (
        <p className="pt-card pt-muted">No hay empresas con estos filtros.</p>
      ) : (
        <>
          {/* corrida R: cada empresa una sola vez (antes una fila de tabla y una tarjeta oculta por CSS: el doble de HTML, de
              datos para React y de enlaces); en el celular la misma fila se ve como tarjeta (prospectos.css) */}
          <div className="pt-table-wrap pt-prospects">
            <table className="pt-table pt-pros-table">
              <thead>
                <tr>
                  <th>Empresa</th>
                  <th>Sector · Depto.</th>
                  <th className="pt-num">Unidades</th>
                  <th className="pt-num">
                    Llantas en piso <MtcTag />
                  </th>
                  <th>
                    Medidas probables <InferidaTag />
                  </th>
                  <th>Participación</th>
                  <th>Dueño</th>
                  <th>Temperatura</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="pt-pros-emp">
                      <Link className="pt-company-link" href={`/portal/empresas/${r.id}`}>
                        {r.razonSocial}
                      </Link>{" "}
                      <EtapaTag etapa={etapa.get(r.id)} /> <ClienteTag row={r} /> {r.origen === "manual" && <ManualTag />} <SunatAvisoTag aviso={rowAviso(r)} />{" "}
                      <CentroTags avance={avance.get(r.id)} tipo={tipos.get(r.id)} confirmado={!!conf(r)} />
                      <div className="pt-muted pt-small pt-mono">RUC {r.ruc}</div>
                      <div className="pt-nivel-line">
                        <NivelBadge nivel={r.nivel} />
                      </div>
                      <ExplainLine text={explainLine(r.scoreDetalle)} />
                      <RowDireccion row={r} />
                      {/* corrida M: agendar el siguiente contacto sin entrar a la ficha (asigna si no tiene dueño) */}
                      {puedeAgendar(r) && (
                        <div className="pt-pros-agendar">
                          <AgendarBoton destino={{ companyId: r.id, razonSocial: r.razonSocial, origen: "prospectos" }} className="pt-btn pt-btn-sm" />
                        </div>
                      )}
                      {bloque && (
                        <label className="rp-pick">
                          <input type="checkbox" name="c" value={r.id} form="bloque-form" aria-label={`Marcar ${r.razonSocial}`} />
                          Marcar
                        </label>
                      )}
                    </td>
                    <td className="pt-pros-sector">
                      {sectorLabel(r.sector)}
                      {/* corrida U: sector del cliente (rubro), si hay */}
                      <RowRubro row={r} />
                      <div className="pt-muted pt-small">{r.departamento ?? "—"}</div>
                    </td>
                    <td className="pt-num">
                      <span className="pt-pros-lbl">Unidades</span>
                      {fmtInt(r.unidades)}
                    </td>
                    <td className="pt-num">
                      <span className="pt-pros-lbl">Llantas en piso {r.origen === "manual" ? <ManualTag /> : <MtcTag />}</span>
                      {fmtInt(r.llantasPiso)}
                    </td>
                    <td className="pt-pros-wide">
                      {conf(r) ? (
                        <>
                          <span className="pt-pros-lbl">
                            Medidas <span className="pv-tag pv-conf">confirmado</span>
                          </span>
                          <MedidasConfirmadas s={conf(r)!} />
                        </>
                      ) : (
                        <>
                          <span className="pt-pros-lbl">
                            Medidas probables <InferidaTag />
                          </span>
                          <Medidas medidas={r.medidas} />
                        </>
                      )}
                    </td>
                    <td>
                      <span className="pt-pros-lbl">Participación</span>
                      <Participacion row={r} />
                    </td>
                    <td>
                      <span className="pt-pros-lbl">Dueño</span>
                      {owner(r)}
                    </td>
                    <td className="pt-pros-temp">
                      <TempChip t={r.temperatura} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {bloque && (
            <>
              <form id="bloque-form" method="get" action={BLOQUE_PATH} hidden>
                <input type="hidden" name="volver" value={`/portal${filtersQuery(filters)}`} />
              </form>
              <BloqueBar formId="bloque-form" max={loadPortalConfig().cartera.maxPorOperacion} />
            </>
          )}

          <nav className="pt-pager" aria-label="Páginas">
            <span className="pt-muted pt-small">
              {fmtInt(from)}–{fmtInt(to)} de {fmtInt(result.total)} · página {filters.page} de {pages}
            </span>
            <span className="pt-row">
              {filters.page > 1 && (
                <Link className="pt-btn pt-btn-sm" href={`/portal${filtersQuery(filters, { page: filters.page - 1 })}`}>
                  ← Anterior
                </Link>
              )}
              {filters.page < pages && (
                <Link className="pt-btn pt-btn-sm" href={`/portal${filtersQuery(filters, { page: filters.page + 1 })}`}>
                  Siguiente →
                </Link>
              )}
            </span>
          </nav>
        </>
      )}
    </div>
  );
}
