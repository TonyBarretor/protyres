/**
 * Ficha de empresa: indicadores, flota por marca (dato MTC + medida inferida), dueño (Asignarme), temperatura,
 * oportunidad abierta, contactos, actividad y bloque de crédito. Corrida G: bloque "Por qué este nivel" (WhyLevel).
 * ventas-odoo: "Historial de ventas", servicios, otros productos y cliente final del banco (SalesHistory).
 * Corrida J: empresa creada a mano (no está en el padrón): lo dice, sus cifras no llevan la etiqueta MTC y tiene el bloque
 * "Vehículos cargados a mano" (marca, clase, ejes, llantas, medida y placa) para el dueño, supervisor o admin.
 * Corrida K: bloque "Match con tu stock" (MatchBlock).
 * Corrida L: bloque "Dirección" arriba (operación > domicilio fiscal de SUNAT, Cómo llegar, copiar, aviso de SUNAT,
 * "Agregar / Editar dirección de operación" y los locales anexos desplegables; ?locales=todos los lista todos).
 * Corrida P: pasos 1 y 2 de la venta. Etiqueta de avance y tipo de cliente arriba; bloques "Centro de compra y lugares"
 * (reemplaza a "Agregar / Editar dirección de operación": esa dirección ya es un lugar), "Personas" (los contactos con su
 * lugar, papel en la compra y decisor principal), "Sondeo" y "Oportunidad sugerida". Lugares, personas y sondeo de una
 * empresa de otro vendedor no se muestran a un vendedor (canSeeCentro). Con un centro de compra principal, la línea de
 * dirección es la suya y "Cómo llegar" va a su punto exacto.
 * Corrida R: la empresa, su flota, SUNAT, actividad, oportunidad, lugares, personas y sondeo son el contenido principal y
 * se leen en una ronda (las lecturas repetidas, una sola vez); Match, historial de ventas, encuestas y crédito llegan
 * después, cada uno en su Suspense.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { canEditCompany, canGeneratePrepropuesta } from "@/lib/portal/auth/permissions";
import { requireUser } from "@/lib/portal/auth/session";
import { STAGES, stageLabel } from "@/lib/portal/stages";
import { requestStore } from "@/lib/portal/store/request-memo";
import type { Company, PortalStore, PortalUser, SunatRecord } from "@/lib/portal/store/types";
import { SkCard } from "../../_components/EsqueletoVendedor";
import { defaultSince } from "@/lib/portal/store/shared";
import { groupByBrand, yearRange } from "@/lib/portal/ui/fleet";
import { TEMPERATURAS, confianzaLabel, fmtInt, fmtMoney, rolLabel, sectorLabel } from "@/lib/portal/ui/labels";
import { canAssignSelf, canEditOpportunity, canReassign } from "@/lib/portal/ui/permissions";
import { canEditManualFleet } from "@/lib/portal/ui/empresa-nueva";
import { formatLimaDateTime, toLimaLocalInput } from "@/lib/portal/ui/time";
import { assignCompany, moveOpportunityStage, releaseCompany, setNextAction, setTemperatura } from "../../actions";
import { DemoTag, Flash, InferidaTag, MANUAL_LEGEND, ManualTag, MTC_LEGEND, MtcTag, TempChip } from "../../_components/bits";
import { CreditBlock } from "../../_components/CreditBlock";
import { loadSalesHistory, SalesHistory } from "./SalesHistory";
import { SurveyBlock } from "./SurveyBlock";
import { loadValueSurveyBlock, ValueSurveyBlock } from "./ValueSurveyBlock";
import { WhyLevel } from "./WhyLevel";
import { loadMatchBlock, MatchBlock } from "./MatchBlock";
import { loadPortalConfig } from "@/lib/portal/config";
import { direccionAutor, direccionUi, localesUi } from "@/lib/portal/ui/direccion";
import { direccionConCentro, esActividadDelCentro } from "@/lib/portal/ui/centro";
import { ownStockSource } from "@/lib/store/own-stock";
import { loadCentroFicha } from "./centro-data";
import { AvanceTag, LugaresBlock, TipoClienteBlock } from "./CentroBlock";
import { PersonasBlock } from "./PersonasBlock";
import type { PersonaDatos } from "./Fusionar";
import { PAPELES_COMPRA } from "@/lib/portal/store/types";
import { SondeoBlock } from "./SondeoBlock";
import { OportunidadBlock } from "./OportunidadBlock";
import { DireccionFicha } from "../../_components/Direccion";
import { addManualVehicleAction, removeManualVehicleAction } from "./vehicle-actions";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Corrida P: "¿Es la misma persona?" (?duda=<id>&dp=<datos del formulario>), tras guardarPersonaAction. Los datos se vuelven a validar al enviar. */
function dudaPersona(sp: Record<string, string | string[] | undefined>): { candidatoId: number; datos: PersonaDatos } | null {
  const id = Number.parseInt(String(sp.duda ?? ""), 10);
  if (!Number.isSafeInteger(id) || id <= 0 || typeof sp.dp !== "string") return null;
  try {
    const d = JSON.parse(sp.dp) as Partial<PersonaDatos>;
    if (typeof d.nombre !== "string" || !d.nombre.trim()) return null;
    const txt = (v: unknown) => (typeof v === "string" && v.trim() ? v.slice(0, 500) : null);
    const papeles = Array.isArray(d.papeles) ? d.papeles.filter((p): p is PersonaDatos["papeles"][number] => (PAPELES_COMPRA as readonly string[]).includes(String(p))) : [];
    const lugarId = typeof d.lugarId === "number" && Number.isSafeInteger(d.lugarId) ? d.lugarId : null;
    return { candidatoId: id, datos: { nombre: d.nombre.slice(0, 120), cargo: txt(d.cargo), telefono: txt(d.telefono), email: txt(d.email), notas: txt(d.notas), lugarId, papeles, decisorPrincipal: d.decisorPrincipal === true } };
  } catch {
    return null;
  }
}

const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export async function generateMetadata({ params }: Props) {
  const id = Number.parseInt((await params).id, 10);
  // corrida R: la misma lectura que la página (una sola consulta en la petición)
  const company = Number.isSafeInteger(id) && id > 0 ? await (await requestStore()).getCompany(id) : null;
  return { title: `${company?.razonSocial ?? "Empresa"} · Portal 360 Tyres` };
}

/** Corrida R: bloques secundarios que llegan después (cada uno en su Suspense). */
async function SalesHistoryAsync({ store, company, user, sp }: { store: PortalStore; company: Company; user: PortalUser; sp: Record<string, string | string[] | undefined> }) {
  return <SalesHistory company={company} data={await loadSalesHistory(store, company, user, sp)} />;
}

async function MatchBlockAsync({ store, user, company, sunat }: { store: PortalStore; user: PortalUser; company: Company; sunat: SunatRecord | null }) {
  return <MatchBlock data={await loadMatchBlock(store, user, company)} user={user} company={company} sunat={sunat} />;
}

async function ValueSurveyAsync({ store, company, user }: { store: PortalStore; company: Company; user: PortalUser }) {
  return <ValueSurveyBlock data={await loadValueSurveyBlock(store, company, user)} />;
}

export default async function EmpresaPage({ params, searchParams }: Props) {
  const user = await requireUser();
  const id = Number.parseInt((await params).id, 10);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();
  // corrida R: una lectura repetida (la empresa, el resumen del paso 1, las preguntas y respuestas del sondeo, los usuarios)
  // sale una sola vez en la petición
  const store = await requestStore();
  const company = await store.getCompany(id);
  if (!company) notFound();
  const sp = await searchParams;
  const todosLocales = str(sp.locales) === "todos";

  // corrida R: todo lo de la empresa en una ronda, y lugares, personas y sondeo a la vez (antes esperaban a la flota, a
  // SUNAT, al historial de etapas, a las ventas y a Match, en serie). Ventas, Match, encuestas y crédito llegan después.
  const base = Promise.all([
    store.fleetByBrand(id),
    store.listManualVehicles(id),
    // corrida L: más que las 30 que se muestran, para saber quién escribió la dirección de operación
    store.listActivities({ companyId: id, limit: company.direccion ? 200 : 30 }),
    store.getOpenOpportunity(id),
    store.listUsers(),
    store.participation([company.ruc], defaultSince()),
    store.getSunat(company.ruc),
    store.listSunatLocales(company.ruc),
  ]);
  const historyP = base.then(([, , , opp]) => (opp ? store.stageHistory(opp.id) : []));
  // corrida P: lugares, personas, sondeo y oportunidad (nada de eso si es de otro vendedor)
  const centroP = loadCentroFicha(
    store,
    user,
    company,
    base.then(([fleet, , , , users, , sunat, sunatLocales]) => ({
      flota: fleet,
      sunat,
      locales: sunatLocales.length ? localesUi(sunatLocales, company.departamento, { todos: todosLocales }) : null,
      users,
    })),
    { prices: ownStockSource() },
  );
  const [[fleet, manualFleet, recentActivities, opp, users, part, sunat, sunatLocales], history, centro] = await Promise.all([base, historyP, centroP]);
  const locales = sunatLocales.length ? localesUi(sunatLocales, company.departamento, { todos: todosLocales }) : null;
  const activities = recentActivities.filter((a) => centro.visible || !esActividadDelCentro(a)).slice(0, 30);
  const brands = groupByBrand(fleet);
  const participacion = part[company.ruc] ?? { cantidad: 0, demo: false };
  const userName = (uid: number | null) => (uid === null ? "—" : (users.find((u) => u.id === uid)?.nombre ?? `#${uid}`));
  const canEdit = canEditCompany(user, company);
  const canAssign = canAssignSelf(user, company) && company.ownerUserId !== user.id;
  const reassign = canReassign(user);
  const canOpp = opp ? canEditOpportunity(user, opp, company) : false;
  const back = `/portal/empresas/${id}`;
  const totalLlantasConDato = brands.reduce((n, b) => n + b.unidadesConLlantas, 0);
  // corrida J: creada a mano (no está en el padrón del MTC)
  const manual = company.origen === "manual";
  const canFleet = canEditManualFleet(user, company);
  const sourceTag = manual ? <ManualTag /> : <MtcTag />;
  // corrida L: dirección (operación > fiscal) y locales anexos (los del departamento de la flota primero)
  const dir = direccionConCentro(
    direccionUi(company, sunat, loadPortalConfig().sunat, { autor: company.direccion ? direccionAutor(recentActivities, users) : null }),
    centro.centro?.centro ?? null,
    sunat,
  );

  return (
    <div className="pt-stack">
      <div>
        <Link href="/portal" className="pt-small pt-muted">
          ← Prospectos
        </Link>
        <div className="pt-page-head" style={{ marginTop: "0.4rem", marginBottom: 0 }}>
          <div>
            <h1>{company.razonSocial}</h1>
            <div className="pt-muted pt-small pt-mono">
              RUC {company.ruc} · {sectorLabel(company.sector)} · {company.departamento ?? "—"} {company.esCliente && <span className="pt-tag pt-tag-client">cliente</span>} {manual && <ManualTag />}{" "}
              {centro.centro && <AvanceTag avance={centro.centro.avance} />}
            </div>
            <TipoClienteBlock companyId={company.id} tipo={centro.tipo} canEdit={centro.canTipo} />
          </div>
          <div className="pt-row">
            <TempChip t={company.temperatura} />
            {/* route handler: descarga el PDF (Content-Disposition attachment) o vuelve aquí con ?error= si falta un dato */}
            {canGeneratePrepropuesta(user, company) && (
              <a className="pt-btn pt-btn-primary" href={`/portal/empresas/${company.id}/prepropuesta`}>
                Generar pre-propuesta
              </a>
            )}
          </div>
        </div>
      </div>

      <Flash aviso={str(sp.aviso)} error={str(sp.error)} />

      <DireccionFicha
        d={dir}
        locales={locales}
        edit={null}
        todosHref={`${back}?locales=todos#locales`}
        abierto={todosLocales}
      />

      <div className="pt-kpis">
        <div className="pt-kpi">
          <div className="pt-kpi-label">Unidades {sourceTag}</div>
          <div className="pt-kpi-value">{fmtInt(company.unidades)}</div>
        </div>
        <div className="pt-kpi">
          <div className="pt-kpi-label">Llantas en piso {sourceTag}</div>
          <div className="pt-kpi-value">{fmtInt(company.llantasPiso)}</div>
          <div className="pt-kpi-sub">
            {manual
              ? `${fmtInt(manualFleet.length)} vehículo${manualFleet.length === 1 ? "" : "s"} cargado${manualFleet.length === 1 ? "" : "s"} a mano`
              : `${fmtInt(totalLlantasConDato)} de ${fmtInt(company.unidades)} unidades con dato`}
          </div>
        </div>
        <div className="pt-kpi">
          <div className="pt-kpi-label">Antigüedad media</div>
          <div className="pt-kpi-value">{company.antiguedadMedia === null ? "—" : `${fmtInt(Math.round(company.antiguedadMedia))} años`}</div>
        </div>
        <div className="pt-kpi">
          <div className="pt-kpi-label">Participación (12 meses) {participacion.demo && <DemoTag />}</div>
          <div className="pt-kpi-value">{fmtInt(participacion.cantidad)}</div>
          <div className="pt-kpi-sub">neumáticos vendidos · {fmtInt(company.llantasPiso)} llantas en piso</div>
        </div>
      </div>

      <p className="pt-legend">{manual ? MANUAL_LEGEND : MTC_LEGEND}</p>

      <div className="pt-ficha">
        <div className="pt-stack">
          {/* corrida P: paso 1 (dónde y quién) y paso 2 (sondeo y oportunidad) */}
          <LugaresBlock data={centro} companyId={company.id} />
          <PersonasBlock data={centro} companyId={company.id} duda={dudaPersona(sp)} />
          <SondeoBlock data={centro} companyId={company.id} />
          <OportunidadBlock data={centro} user={user} company={company} />
          <WhyLevel company={company} />
          {/* corrida K: productos prioritarios que le sirven (Match Venta) */}
          <Suspense fallback={null}>
            <MatchBlockAsync store={store} user={user} company={company} sunat={sunat} />
          </Suspense>

          <section className="pt-card" aria-labelledby="flota-title">
            <div className="pt-section-head">
              <h2 id="flota-title">Flota por marca</h2>
              <span className="pt-muted pt-small">{brands.length} marca{brands.length === 1 ? "" : "s"}</span>
            </div>
            {brands.length === 0 ? (
              <p className="pt-muted">{manual ? "Sin vehículos del padrón: la flota de esta empresa no viene del MTC." : "Sin vehículos en el padrón."}</p>
            ) : (
              <div className="pt-table-wrap">
                <table className="pt-table">
                  <thead>
                    <tr>
                      <th>Marca / clase</th>
                      <th>Años</th>
                      <th className="pt-num">Unidades</th>
                      <th className="pt-num">
                        Llantas <MtcTag label="dato MTC" />
                      </th>
                      <th>
                        Medida probable <InferidaTag />
                      </th>
                      <th>Confianza</th>
                    </tr>
                  </thead>
                  <tbody>
                    {brands.map((b) => [
                      <tr className="pt-brand-row" key={b.marca}>
                        <td>{b.marca}</td>
                        <td>{yearRange(b.anioMin, b.anioMax)}</td>
                        <td className="pt-num">{fmtInt(b.unidades)}</td>
                        <td className="pt-num">{fmtInt(b.llantas)}</td>
                        <td />
                        <td />
                      </tr>,
                      ...b.clases.map((g) => (
                        <tr key={`${b.marca}|${g.clase ?? ""}`}>
                          <td style={{ paddingLeft: "1.4rem" }}>{g.clase ?? "Sin clase"}</td>
                          <td>{yearRange(g.anioMin, g.anioMax)}</td>
                          <td className="pt-num">{fmtInt(g.unidades)}</td>
                          <td className="pt-num">
                            {fmtInt(g.llantas)}
                            {g.unidadesConLlantas < g.unidades && <div className="pt-muted pt-small">{fmtInt(g.unidadesConLlantas)} con dato</div>}
                          </td>
                          <td className="pt-mono">{g.medidaProbable ?? "—"}</td>
                          <td>{confianzaLabel(g.confianza)}</td>
                        </tr>
                      )),
                    ])}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {(manual || manualFleet.length > 0) && (
            <section className="pt-card" id="vehiculos" aria-labelledby="vehiculos-title">
              <div className="pt-section-head">
                <h2 id="vehiculos-title">Vehículos cargados a mano</h2>
                <span className="pt-muted pt-small">
                  {fmtInt(manualFleet.length)} vehículo{manualFleet.length === 1 ? "" : "s"}
                </span>
              </div>
              {manualFleet.length === 0 ? (
                <p className="pt-muted">Aún no hay vehículos cargados.{canFleet ? " Agrega los que conozcas: suman a las llantas en piso y la medida cuenta para el nivel." : ""}</p>
              ) : (
                <ul className="pt-list">
                  {manualFleet.map((v) => (
                    <li key={v.id} className="pt-row" style={{ justifyContent: "space-between", alignItems: "flex-start", flexWrap: "nowrap" }}>
                      <div style={{ minWidth: 0 }}>
                        <strong className="pt-mono">{v.placa}</strong>
                        <span className="pt-muted"> · {[v.marca, v.clase].filter(Boolean).join(" ") || "sin marca ni clase"}</span>
                        <div className="pt-small">
                          {[v.ejes !== null ? `${v.ejes} ejes` : null, v.llantas !== null ? `${v.llantas} llantas` : null, v.anio !== null ? String(v.anio) : null].filter(Boolean).join(" · ") || "—"}
                          {v.medidaProbable && <span className="pt-mono"> · {v.medidaProbable}</span>}
                        </div>
                      </div>
                      {canFleet && (
                        <form action={removeManualVehicleAction}>
                          <input type="hidden" name="companyId" value={company.id} />
                          <input type="hidden" name="vehicleId" value={v.id} />
                          <button className="pt-btn pt-btn-sm pt-btn-danger" type="submit" aria-label={`Quitar ${v.placa}`}>
                            Quitar
                          </button>
                        </form>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {canFleet && (
                <details style={{ marginTop: "0.8rem" }} open={manualFleet.length === 0}>
                  <summary>
                    <strong>Agregar vehículo</strong>
                  </summary>
                  <form action={addManualVehicleAction} className="pt-stack" style={{ marginTop: "0.5rem", gap: "0.5rem" }}>
                    <input type="hidden" name="companyId" value={company.id} />
                    <div className="pt-form-grid">
                      <label className="pt-field">
                        Placa *
                        <input type="text" name="placa" required maxLength={12} placeholder="ABC-123" autoComplete="off" />
                      </label>
                      <label className="pt-field">
                        Marca
                        <input type="text" name="marca" maxLength={40} placeholder="Volvo" />
                      </label>
                      <label className="pt-field">
                        Clase
                        <input type="text" name="clase" maxLength={40} placeholder="Tracto, ómnibus…" />
                      </label>
                      <label className="pt-field">
                        Ejes
                        <input type="number" name="ejes" min={1} max={10} inputMode="numeric" />
                      </label>
                      <label className="pt-field">
                        Llantas
                        <input type="number" name="llantas" min={2} max={40} inputMode="numeric" />
                      </label>
                      <label className="pt-field">
                        Medida
                        <input type="text" name="medida" maxLength={30} placeholder="295/80R22.5" />
                      </label>
                    </div>
                    <p className="pt-small pt-muted" style={{ margin: 0 }}>
                      La misma placa otra vez corrige sus datos.
                    </p>
                    <div className="pt-row">
                      <button className="pt-btn pt-btn-primary" type="submit">
                        Agregar
                      </button>
                    </div>
                  </form>
                </details>
              )}
            </section>
          )}

          <Suspense fallback={null}>
            <SalesHistoryAsync store={store} company={company} user={user} sp={sp} />
          </Suspense>

          <Suspense fallback={null}>
            <SurveyBlock company={company} user={user} searchParams={sp} />
          </Suspense>
          <Suspense fallback={null}>
            <ValueSurveyAsync store={store} company={company} user={user} />
          </Suspense>

          <section className="pt-card" aria-labelledby="actividad-title">
            <h2 id="actividad-title">Actividad</h2>
            {activities.length === 0 ? (
              <p className="pt-muted">Sin actividad registrada.</p>
            ) : (
              <ul className="pt-list">
                {activities.map((a) => (
                  <li key={a.id}>
                    <div className="pt-small pt-muted">
                      {formatLimaDateTime(a.occurredAt)} · {userName(a.userId)} · {a.tipo}
                      {a.canal ? ` · ${a.canal}` : ""}
                    </div>
                    <div>{a.texto || "—"}</div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <div className="pt-stack">
          <section className="pt-card" aria-labelledby="dueno-title">
            <h2 id="dueno-title">Dueño</h2>
            <p>
              {company.ownerUserId === null ? <span className="pt-muted">Sin dueño</span> : <strong>{company.ownerUserId === user.id ? `Tú (${user.nombre})` : userName(company.ownerUserId)}</strong>}
            </p>
            {canAssign && (
              <form action={assignCompany}>
                <input type="hidden" name="companyId" value={company.id} />
                <button className="pt-btn pt-btn-primary" type="submit">
                  Asignarme
                </button>
              </form>
            )}
            {!canAssign && company.ownerUserId !== null && company.ownerUserId !== user.id && !reassign && <p className="pt-muted pt-small">Para reasignarla, pídeselo al supervisor.</p>}
            {reassign && (
              <div className="pt-stack" style={{ marginTop: "0.6rem", gap: "0.5rem" }}>
                <form action={assignCompany} className="pt-row">
                  <input type="hidden" name="companyId" value={company.id} />
                  <select name="userId" defaultValue={company.ownerUserId ?? ""} aria-label="Asignar a" style={{ flex: "1 1 160px", width: "auto" }}>
                    <option value="" disabled>
                      Asignar a…
                    </option>
                    {users
                      .filter((u) => u.activo && u.rol !== "tecnico")
                      .map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.nombre} ({rolLabel(u.rol)})
                        </option>
                      ))}
                  </select>
                  <button className="pt-btn" type="submit">
                    Asignar
                  </button>
                </form>
                {company.ownerUserId !== null && (
                  <form action={releaseCompany}>
                    <input type="hidden" name="companyId" value={company.id} />
                    <button className="pt-btn pt-btn-sm" type="submit">
                      Liberar (sin dueño)
                    </button>
                  </form>
                )}
              </div>
            )}
          </section>

          <section className="pt-card" aria-labelledby="temp-title">
            <h2 id="temp-title">Temperatura</h2>
            {canEdit ? (
              <form action={setTemperatura} className="pt-row">
                <input type="hidden" name="companyId" value={company.id} />
                <select name="temperatura" defaultValue={company.temperatura ?? ""} aria-label="Temperatura" style={{ flex: "1 1 140px", width: "auto" }}>
                  <option value="">Sin temperatura</option>
                  {TEMPERATURAS.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
                <button className="pt-btn" type="submit">
                  Guardar
                </button>
              </form>
            ) : (
              <p>
                <TempChip t={company.temperatura} /> <span className="pt-muted pt-small">Solo el dueño puede cambiarla.</span>
              </p>
            )}
          </section>

          <section className="pt-card" aria-labelledby="opp-title">
            <h2 id="opp-title">Oportunidad</h2>
            {!opp ? (
              <p className="pt-muted">Sin oportunidad abierta.{canAssign ? " Se crea al asignarte la empresa." : ""}</p>
            ) : (
              <div className="pt-stack" style={{ gap: "0.6rem" }}>
                <div>
                  <strong>{stageLabel(opp.etapa)}</strong> <span className="pt-muted">· {opp.probabilidad} %</span>
                  <div className="pt-small pt-muted">
                    Dueño: {userName(opp.ownerUserId)}
                    {opp.montoEstimado !== null && ` · ${fmtMoney(opp.montoEstimado)}`}
                    {opp.quoteNumber && ` · cotización ${opp.quoteNumber}`}
                  </div>
                  {opp.proximaAccion && (
                    <div className="pt-small">
                      Próxima acción: {opp.proximaAccion}
                      {opp.proximaAccionAt && ` (${formatLimaDateTime(opp.proximaAccionAt)})`}
                    </div>
                  )}
                </div>
                {canOpp && (
                  <>
                    <form action={moveOpportunityStage} className="pt-row">
                      <input type="hidden" name="opportunityId" value={opp.id} />
                      <input type="hidden" name="volver" value={back} />
                      <select name="etapa" defaultValue={opp.etapa} aria-label="Etapa" style={{ flex: "1 1 160px", width: "auto" }}>
                        {STAGES.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.label} ({s.probabilidad} %)
                          </option>
                        ))}
                      </select>
                      <button className="pt-btn" type="submit">
                        Mover
                      </button>
                    </form>
                    <details>
                      <summary className="pt-small">Próxima acción</summary>
                      <form action={setNextAction} className="pt-stack" style={{ gap: "0.5rem", marginTop: "0.5rem" }}>
                        <input type="hidden" name="opportunityId" value={opp.id} />
                        <input type="hidden" name="volver" value={back} />
                        <label className="pt-field">
                          Qué hacer
                          <input type="text" name="proximaAccion" maxLength={300} defaultValue={opp.proximaAccion ?? ""} />
                        </label>
                        <label className="pt-field">
                          Cuándo (hora de Lima)
                          <input type="datetime-local" name="proximaAccionAt" defaultValue={toLimaLocalInput(opp.proximaAccionAt)} />
                        </label>
                        <div className="pt-row">
                          <button className="pt-btn pt-btn-sm pt-btn-dark" type="submit">
                            Guardar
                          </button>
                        </div>
                      </form>
                    </details>
                  </>
                )}
                {history.length > 0 && (
                  <details>
                    <summary className="pt-small">Historial de etapas</summary>
                    <ul className="pt-small" style={{ margin: "0.4rem 0 0", paddingLeft: "1.1rem" }}>
                      {history.map((h) => (
                        <li key={h.id}>
                          {stageLabel(h.etapa)}: {formatLimaDateTime(h.enteredAt)}
                          {h.leftAt ? ` → ${formatLimaDateTime(h.leftAt)}` : " (actual)"}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            )}
          </section>

          <Suspense fallback={<SkCard title="Crédito" />}>
            <CreditBlock company={company} user={user} />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
