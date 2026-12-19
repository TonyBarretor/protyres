/**
 * Corrida U, secciones 5 y 6 — "Reparto de cartera" (/portal/reparto), para supervisor y administrador (enlace en "Más"
 * y en el Tablero):
 *   1. Vendedores: capacidad editable (por defecto 20; senior 50 como referencia), cuántas tiene asignadas, cuántas sin
 *      contactar (cuáles, y las de 60 días o más con "Liberar" de un toque) y cuánta capacidad le queda.
 *   2. Proponer cartera (?vendedor=&n=&dep=&sector=&flota=&tc=): lista ordenada con una línea de explicación por empresa
 *      (reglas en src/lib/portal/cartera/proponer.ts). El supervisor quita (desmarca), agrega (de "Otras candidatas" o
 *      buscando por nombre o RUC: ?mas=<id>) y confirma: nada se asigna sin confirmar.
 *   3. Repartos recientes: con "Deshacer" mientras se pueda (24 horas y sin actividad en sus empresas).
 * Sin JavaScript también; con él, la barra fija cuenta las marcadas contra la capacidad.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { loadPortalConfig } from "@/lib/portal/config";
import { requestStore } from "@/lib/portal/store/request-memo";
import { TIPOS_CLIENTE, type Company, type PortalUser } from "@/lib/portal/store/types";
import { TIPO_CLIENTE_LABEL } from "@/lib/portal/centro/tipo-cliente";
import { cargarCandidatas } from "@/lib/portal/cartera/candidatas";
import { proponerCartera, titleCase, zonaLabel, type PropuestaItem } from "@/lib/portal/cartera/proponer";
import { canRepartir, resumenVendedores, revisarDeshacer, type FilaVendedor } from "@/lib/portal/cartera/servicio";
import { sectorDe, sectoresConfigurados, sectorLabel } from "@/lib/portal/cartera/sector";
import { sinContactoTexto } from "@/lib/portal/cartera/sin-contacto";
import { criteriosTexto, parsePropuestaSP, propuestaQuery, REPARTO_PATH } from "@/lib/portal/cartera/ui";
import { formatLimaDateTime } from "@/lib/portal/ui/time";
import { fmtInt } from "@/lib/portal/ui/labels";
import { Flash } from "../_components/bits";
import { confirmarRepartoAction, deshacerRepartoAction, guardarCapacidadAction, liberarSugeridaAction } from "./actions";
import { Contador } from "./client";
import "./reparto.css";

export const metadata = { title: "Reparto de cartera · Portal 360 Tyres" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const FORM = "propuesta-form";

function Vendedor({ f, cfgSenior }: { f: FilaVendedor; cfgSenior: number }) {
  const nombre = f.user.nombre;
  return (
    <li className="pt-card rp-vend">
      <div className="rp-vend-head">
        <strong>{nombre}</strong>
        <Link className="pt-btn pt-btn-dark" href={`${REPARTO_PATH}?vendedor=${f.user.id}#propuesta`}>
          Proponer cartera
        </Link>
      </div>
      <div className="rp-cifras">
        <span>
          Asignadas <b>{fmtInt(f.asignadas)}</b> de {fmtInt(f.capacidad)}
        </span>
        <span className={f.sinContactar.length ? "rp-alerta" : undefined}>
          Sin contactar <b>{fmtInt(f.sinContactar.length)}</b>
        </span>
        <span>
          Le quedan <b>{fmtInt(f.restante)}</b>
        </span>
      </div>
      <form action={guardarCapacidadAction} className="rp-cap">
        <input type="hidden" name="vendedorId" value={f.user.id} />
        <label className="pt-field">
          Capacidad de {nombre.split(" ")[0]}
          <input type="number" name="capacidad" min={1} max={1000} step={1} defaultValue={f.capacidad} inputMode="numeric" required />
        </label>
        <button type="submit" className="pt-btn">
          Guardar
        </button>
        <span className="pt-small pt-muted">Referencia: {cfgSenior} para un vendedor senior.</span>
      </form>
      {f.sinContactar.length > 0 && (
        <details>
          <summary>
            Ver {f.sinContactar.length === 1 ? "la empresa" : `las ${f.sinContactar.length} empresas`} sin contactar{f.liberar.length ? ` (${f.liberar.length} para liberar)` : ""}
          </summary>
          <ul className="rp-sin">
            {f.sinContactar.map((s) => (
              <li key={s.companyId}>
                <span>
                  <Link className="pt-company-link" href={`/portal/empresas/${s.companyId}`}>
                    {s.razonSocial}
                  </Link>
                  <span className="pt-small pt-muted"> · {sinContactoTexto(s)}</span>
                </span>
                {s.sugerirLiberar && (
                  <form action={liberarSugeridaAction}>
                    <input type="hidden" name="companyId" value={s.companyId} />
                    <input type="hidden" name="volver" value={`${REPARTO_PATH}`} />
                    <button type="submit" className="pt-btn pt-btn-danger" aria-label={`Liberar ${s.razonSocial}`}>
                      Liberar
                    </button>
                  </form>
                )}
              </li>
            ))}
          </ul>
          {f.liberar.length > 0 && <p className="pt-small pt-muted">Con {loadPortalConfig().cartera.sinContacto.diasSugerirLiberar} días o más sin actividad se sugiere liberarlas; nunca se liberan solas.</p>}
        </details>
      )}
    </li>
  );
}

function Item({ it, checked }: { it: PropuestaItem; checked: boolean }) {
  return (
    <li>
      <label className="rp-item">
        <input type="checkbox" name="c" value={it.companyId} defaultChecked={checked} form={FORM} />
        <span className="rp-item-body">
          <strong>{it.razonSocial}</strong>
          <span className="pt-small pt-muted">{it.explicacion}</span>
        </span>
      </label>
      <Link className="pt-small rp-ficha" href={`/portal/empresas/${it.companyId}`}>
        Ver ficha
      </Link>
    </li>
  );
}

/** Lista agrupada por zona (la propuesta ya viene en ese orden). */
function PorZona({ items }: { items: PropuestaItem[] }) {
  const out: ReactNode[] = [];
  let zona = "";
  for (const it of items) {
    if (it.zona !== zona) {
      zona = it.zona;
      out.push(
        <li key={`z-${it.companyId}`} aria-hidden="true">
          <p className="rp-zona">{zona}</p>
        </li>,
      );
    }
    out.push(<Item key={it.companyId} it={it} checked />);
  }
  return <ul className="rp-items">{out}</ul>;
}

async function Propuesta({ sp, vendedor, fila, users }: { sp: Record<string, string | string[] | undefined>; vendedor: PortalUser; fila: FilaVendedor | undefined; users: PortalUser[] }) {
  const store = await requestStore();
  const cfg = loadPortalConfig().cartera;
  const p = parsePropuestaSP(sp, 10);
  const sectores = sectoresConfigurados();
  const sLabel = (s: string) => sectorLabel(sectores, s);
  const restante = fila?.restante ?? 0;
  const [cands, extras, buscadas] = await Promise.all([
    cargarCandidatas(store, { departamentos: p.criterios.departamentos, flotaMin: p.criterios.flotaMin }),
    p.extra.length ? store.getCompaniesByIds(p.extra) : Promise.resolve([] as Company[]),
    p.q ? store.searchCompanies({ q: p.q, pageSize: 10 }).then((r) => r.rows) : Promise.resolve([] as Company[]),
  ]);
  const prop = proponerCartera(cands, p.criterios, { capacidadRestante: restante, maxPorReparto: cfg.maxPorReparto, excluirSunat: cfg.excluirSunat, sectorLabel: sLabel });
  const enLista = new Set([...prop.items, ...prop.alternativas].map((i) => i.companyId));
  const agregadas = extras.filter((c) => c.ownerUserId === null && !enLista.has(c.id));
  const owner = new Map(users.map((u) => [u.id, u.nombre]));
  const aqui = `${REPARTO_PATH}${propuestaQuery(p)}`;
  const conMas = (id: number) => `${REPARTO_PATH}${propuestaQuery({ ...p, extra: [...p.extra, id], q: "" })}#propuesta`;
  const marcadas = prop.items.length + agregadas.length;
  const extraItem = (c: Company): PropuestaItem => ({
    companyId: c.id,
    razonSocial: c.razonSocial,
    ruc: c.ruc,
    ownerUserId: null,
    unidades: c.unidades,
    matchPct: null,
    departamento: c.departamento,
    provincia: c.provincia ?? null,
    distrito: c.distrito ?? null,
    sector: sectorDe(c),
    tipoCliente: c.tipoCliente ?? null,
    sunat: null,
    zona: zonaLabel({ departamento: c.departamento, distrito: c.distrito ?? null }),
    explicacion: `Agregada por ti · ${fmtInt(c.unidades)} unidades${c.departamento ? ` · ${titleCase(c.departamento)}` : ""}${sectorDe(c) ? ` · ${sLabel(sectorDe(c)!)}` : ""}`,
  });

  return (
    <section className="pt-card" id="propuesta" aria-labelledby="propuesta-title">
      <h2 id="propuesta-title">Propuesta para {vendedor.nombre}</h2>
      <p className="pt-small pt-muted" style={{ marginTop: 0 }}>
        Solo empresas sin dueño, sin las de baja o no habidas en SUNAT; primero las de mejor Match Venta y más flota, agrupadas por zona para que las visitas queden cerca.
        Desmarca las que no quieras, agrega otras y confirma: <b>nada se asigna hasta que confirmes</b>.
      </p>
      {prop.motivoTope && <p className="pt-notice">{prop.motivoTope}</p>}
      {(prop.descartadas.sunat > 0 || prop.descartadas.conDueno > 0) && (
        <p className="pt-small pt-muted">
          Fuera de la propuesta: {[prop.descartadas.conDueno ? `${fmtInt(prop.descartadas.conDueno)} con dueño` : "", prop.descartadas.sunat ? `${fmtInt(prop.descartadas.sunat)} de baja o no habidas en SUNAT` : ""].filter(Boolean).join(" · ")}.
        </p>
      )}
      <form id={FORM} action={confirmarRepartoAction}>
        <input type="hidden" name="vendedorId" value={vendedor.id} />
        <input type="hidden" name="volver" value={aqui} />
        <input type="hidden" name="criterios" value={JSON.stringify(p.criterios)} />
      </form>
      {agregadas.length > 0 && (
        <>
          <h3 className="rp-zona">Agregadas por ti</h3>
          <ul className="rp-items">
            {agregadas.map((c) => (
              <Item key={c.id} it={extraItem(c)} checked />
            ))}
          </ul>
        </>
      )}
      {prop.items.length > 0 ? <PorZona items={prop.items} /> : !agregadas.length && <p className="pt-muted">No hay empresas para proponer con estos criterios.</p>}
      {prop.alternativas.length > 0 && (
        <details>
          <summary>Otras candidatas ({prop.alternativas.length}): márcalas para agregarlas o cambiarlas</summary>
          <ul className="rp-items">
            {prop.alternativas.map((it) => (
              <Item key={it.companyId} it={it} checked={false} />
            ))}
          </ul>
        </details>
      )}
      <form method="get" action={REPARTO_PATH} className="pt-row" style={{ marginTop: "0.6rem", alignItems: "flex-end" }}>
        {[...new URLSearchParams(propuestaQuery({ ...p, q: "" }).slice(1)).entries()].map(([k, v], i) => (
          <input key={`${k}-${i}`} type="hidden" name={k} value={v} />
        ))}
        <label className="pt-field" style={{ flex: "1 1 12rem" }}>
          Agregar otra empresa (nombre o RUC)
          <input type="search" name="q" defaultValue={p.q} placeholder="p. ej. Transportes Prisma" />
        </label>
        <button type="submit" className="pt-btn">
          Buscar
        </button>
      </form>
      {p.q && (
        <ul className="rp-sin" style={{ marginTop: "0.5rem" }} aria-label="Resultados de la búsqueda">
          {buscadas.length === 0 && <li className="pt-muted">Sin resultados para «{p.q}».</li>}
          {buscadas.map((c) => (
            <li key={c.id}>
              <span>
                <strong>{c.razonSocial}</strong> <span className="pt-small pt-muted">· {fmtInt(c.unidades)} unidades</span>
              </span>
              {c.ownerUserId !== null ? (
                <span className="pt-small pt-muted">Ya es de {owner.get(c.ownerUserId) ?? "otro vendedor"} (reasignar es manual, desde su ficha)</span>
              ) : (
                <Link className="pt-btn" href={conMas(c.id)}>
                  Agregar
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
      {marcadas + prop.alternativas.length > 0 && <Contador formId={FORM} inicial={marcadas} restante={restante} vendedor={vendedor.nombre.split(" ")[0]} />}
      <noscript>
        <button type="submit" form={FORM} className="pt-btn pt-btn-primary">
          Confirmar y asignar
        </button>
      </noscript>
    </section>
  );
}

export default async function RepartoPage({ searchParams }: Props) {
  const user = await requireUser();
  if (!canRepartir(user)) notFound();
  const store = await requestStore();
  const sp = await searchParams;
  const cfg = loadPortalConfig().cartera;
  const now = new Date();
  const p = parsePropuestaSP(sp, 10);
  const [filas, departamentos, repartos, users] = await Promise.all([resumenVendedores(store, { now, cfg }), store.listDepartamentos().catch(() => []), store.listRepartos({ limit: 10 }), store.listUsers()]);
  const nombre = new Map(users.map((u) => [u.id, u.nombre]));
  const sectores = sectoresConfigurados();
  const vendedor = p.vendedorId ? (users.find((u) => u.id === p.vendedorId && u.activo) ?? null) : null;
  const estados = await Promise.all(repartos.map((r) => (r.deshechoAt || now.getTime() - r.createdAt.getTime() > cfg.horasDeshacer * 3600_000 ? Promise.resolve(null) : revisarDeshacer(store, r, now, cfg))));
  const sinTotal = filas.reduce((n, f) => n + f.sinContactar.length, 0);

  return (
    <div className="rp">
      <div className="pt-page-head" style={{ marginBottom: 0 }}>
        <h1>Reparto de cartera</h1>
        <span className="pt-muted pt-small">Proponer, aprobar y deshacer la asignación de empresas</span>
      </div>
      <Flash aviso={one(sp.aviso)} error={one(sp.error)} />

      <section aria-labelledby="vend-title" id="vendedores">
        <h2 id="vend-title">Vendedores</h2>
        <p className="pt-small pt-muted" style={{ marginTop: 0 }} id="sin-contactar">
          Capacidad: tope de empresas asignadas (por defecto {cfg.capacidadPorDefecto}). Sin contactar: sin ninguna acción registrada ni agendada ({cfg.sinContacto.diasDesdeAsignacion} días desde la
          asignación; {cfg.sinContacto.diasSinActividad} sin actividad si ya se contactó){sinTotal ? ` · ${fmtInt(sinTotal)} en total` : ""}.
        </p>
        {filas.length ? (
          <ul className="pt-stack" style={{ listStyle: "none", margin: 0, padding: 0, gap: "0.6rem" }}>
            {filas.map((f) => (
              <Vendedor key={f.user.id} f={f} cfgSenior={cfg.capacidadSenior} />
            ))}
          </ul>
        ) : (
          <p className="pt-card pt-muted">No hay vendedores activos.</p>
        )}
      </section>

      <section className="pt-card" aria-labelledby="proponer-title">
        <h2 id="proponer-title">Proponer cartera</h2>
        <form method="get" action={REPARTO_PATH} className="rp-grid">
          <label className="pt-field">
            Vendedor
            <select name="vendedor" defaultValue={p.vendedorId ?? ""} required>
              <option value="">Elige…</option>
              {filas.map((f) => (
                <option key={f.user.id} value={f.user.id}>
                  {f.user.nombre} (le quedan {f.restante})
                </option>
              ))}
            </select>
          </label>
          <label className="pt-field">
            Cuántas empresas
            <input type="number" name="n" min={1} max={cfg.maxPorReparto} defaultValue={p.criterios.cantidad} inputMode="numeric" />
          </label>
          <label className="pt-field">
            Zona (departamento)
            <select name="dep" defaultValue={p.criterios.departamentos[0] ?? ""}>
              <option value="">Todas</option>
              {departamentos.map((d) => (
                <option key={d.departamento} value={d.departamento}>
                  {titleCase(d.departamento)}
                </option>
              ))}
            </select>
          </label>
          {sectores.length > 0 && (
            <label className="pt-field">
              Sector
              <select name="sector" defaultValue={p.criterios.sectores[0] ?? ""}>
                <option value="">Todos</option>
                {sectores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="pt-field">
            Flota mínima (unidades)
            <input type="number" name="flota" min={0} step={1} defaultValue={p.criterios.flotaMin ?? ""} inputMode="numeric" placeholder="Cualquiera" />
          </label>
          <label className="pt-field">
            Tipo de cliente
            <select name="tc" defaultValue={p.criterios.tiposCliente[0] ?? ""}>
              <option value="">Todos</option>
              {TIPOS_CLIENTE.map((t) => (
                <option key={t} value={t}>
                  {TIPO_CLIENTE_LABEL[t]}
                </option>
              ))}
            </select>
          </label>
          <div className="pt-row" style={{ alignSelf: "end" }}>
            <button type="submit" className="pt-btn pt-btn-dark">
              Proponer
            </button>
          </div>
        </form>
      </section>

      {p.vendedorId && !vendedor && <p className="pt-notice pt-error">Ese vendedor no existe o no está activo.</p>}
      {vendedor && <Propuesta sp={sp} vendedor={vendedor} fila={filas.find((f) => f.user.id === vendedor.id)} users={users} />}

      <section className="pt-card" id="repartos" aria-labelledby="repartos-title">
        <h2 id="repartos-title">Repartos recientes</h2>
        {repartos.length === 0 ? (
          <p className="pt-muted pt-small">Aún no hay repartos confirmados.</p>
        ) : (
          <ul className="rp-hist">
            {repartos.map((r, i) => {
              const st = estados[i];
              const hasta = new Date(r.createdAt.getTime() + cfg.horasDeshacer * 3600_000);
              const crit = criteriosTexto(r.criterios, { sector: (s) => sectorLabel(sectores, s), tipo: (t) => TIPO_CLIENTE_LABEL[t as keyof typeof TIPO_CLIENTE_LABEL] ?? t });
              return (
                <li key={r.id}>
                  <div>
                    <strong>
                      {r.companyIds.length} {r.companyIds.length === 1 ? "empresa" : "empresas"} a {nombre.get(r.vendedorUserId) ?? `#${r.vendedorUserId}`}
                    </strong>
                    <div className="pt-small pt-muted">
                      {formatLimaDateTime(r.createdAt)} · {r.origen === "propuesta" ? "propuesta aprobada" : "asignación en bloque"} por {nombre.get(r.createdBy ?? 0) ?? "—"}
                      {crit ? ` · ${crit}` : ""}
                    </div>
                  </div>
                  {r.deshechoAt ? (
                    <span className="pt-small pt-muted">
                      Deshecho el {formatLimaDateTime(r.deshechoAt)} por {nombre.get(r.deshechoBy ?? 0) ?? "—"}.
                    </span>
                  ) : st?.puede ? (
                    <form action={deshacerRepartoAction} className="pt-row">
                      <input type="hidden" name="repartoId" value={r.id} />
                      <button type="submit" className="pt-btn pt-btn-danger">
                        Deshacer reparto
                      </button>
                      <span className="pt-small pt-muted">Hasta el {formatLimaDateTime(hasta)}, si no tienen actividad.</span>
                    </form>
                  ) : (
                    <span className="pt-small pt-muted">{st ? `Ya no se puede deshacer: ${st.motivo}` : "Ya no se puede deshacer entero (pasó el plazo)."}</span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
