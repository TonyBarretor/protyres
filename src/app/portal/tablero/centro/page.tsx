/**
 * Corrida P, gestión — /portal/tablero/centro: tablero de los pasos 1 (centro de compra) y 2 (sondeo). Supervisor y
 * administrador ven el equipo (y un vendedor con ?vendedor=<id>); el vendedor, lo suyo. Filtro por tipo de cliente
 * (?tipo=, por defecto Flota y Sin clasificar). Cifras: src/lib/portal/dashboard/centro.ts y centro-load.ts. La
 * exportación a Excel (solo supervisor y administrador) está en ./exportar.
 */
import Link from "next/link";
import { canSeeAll, requireUser } from "@/lib/portal/auth/session";
import { canExportCentro } from "@/lib/portal/centro/permisos";
import { MUESTRA_MINIMA, PASO_CORTO, PASO_LABEL, PASOS, type FilaCompetencia, type Tasa } from "@/lib/portal/dashboard/centro";
import { loadCentroDashboard } from "@/lib/portal/dashboard/centro-load";
import { formatInt } from "@/lib/portal/dashboard/format";
import type { DashboardScope } from "@/lib/portal/dashboard/load";
import { parseTipoFiltro, tipoFiltroOpciones } from "@/lib/portal/dashboard/tipo-filtro";
import { getPortalStore } from "@/lib/portal/store";
import { listUsersOnce } from "@/lib/portal/ui/request-users";
import "../tablero.css";
import "./centro.css";

export const metadata = { title: "Centro de compra y sondeo · Portal 360 Tyres" };

const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)} %` : "—");
const shortDay = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

function TasaCell({ t }: { t: Tasa }) {
  if (t.pct === null) return <span className="pt-muted cs-insuf">{t.n ? "muestra insuficiente" : "sin empresas"}</span>;
  return (
    <span>
      <b>{t.pct} %</b> <span className="pt-muted">
        ({t.si} de {t.n})
      </span>
    </span>
  );
}

function CompetenciaList({ title, rows, total, vacio }: { title: string; rows: FilaCompetencia[]; total: number; vacio: string }) {
  return (
    <div className="cs-comp">
      <h3>{title}</h3>
      {rows.length === 0 ? (
        <p className="pt-small pt-muted">{vacio}</p>
      ) : (
        <>
          <p className="pt-small pt-muted">{total} empresa(s) respondieron.</p>
          <ol className="cs-comp-list">
            {rows.slice(0, 25).map((r) => (
              <li key={r.key}>
                <div className="cs-comp-name">
                  <b>{r.nombre}</b>
                  {r.variantes.length > 0 && <span className="pt-muted pt-small"> · también escrito {r.variantes.map((v) => `«${v}»`).join(", ")}</span>}
                </div>
                <div className="pt-small cs-comp-nums">
                  <span>
                    {formatInt(r.empresas)} empresa{r.empresas === 1 ? "" : "s"}
                  </span>
                  <span>{r.empresas > r.sinDato ? `${formatInt(r.llantasAnio)} llantas al año` : "llantas al año: sin dato"}</span>
                  {r.sinDato > 0 && r.empresas > r.sinDato && <span className="pt-muted">{r.sinDato} sin dato de volumen</span>}
                </div>
              </li>
            ))}
          </ol>
          {rows.length > 25 && <p className="pt-small pt-muted">…y {rows.length - 25} más.</p>}
        </>
      )}
    </div>
  );
}

export default async function CentroTableroPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const store = await getPortalStore();
  const sp = await searchParams;
  const all = canSeeAll(user);
  // corrida R: los usuarios una vez por petición; el vendedor no los espera (no elige a nadie)
  const usersP = listUsersOnce();
  const allUsers = all ? await usersP : [];
  const users = allUsers.filter((u) => u.activo && u.rol === "vendedor");
  const wanted = Number(str(sp.vendedor));
  const picked = all && Number.isInteger(wanted) && wanted > 0 ? (allUsers.find((u) => u.id === wanted) ?? null) : null;
  if (picked && !users.some((u) => u.id === picked.id)) users.push(picked);
  const scope: DashboardScope = !all ? { kind: "usuario", userId: user.id } : picked ? { kind: "usuario", userId: picked.id } : { kind: "equipo" };
  const filtro = parseTipoFiltro(sp, "defecto");
  const d = await loadCentroDashboard(store, { scope, filtro, now: new Date(), users: usersP });
  const scopeName = !all ? "tus empresas" : picked ? picked.nombre : "Equipo";
  const exportQs = new URLSearchParams({ tipo: filtro.valor, ...(picked ? { vendedor: String(picked.id) } : {}) }).toString();

  return (
    <div className="pt-stack tb cs">
      <div className="pt-page-head" style={{ marginBottom: 0 }}>
        <h1>Centro de compra y sondeo · {scopeName}</h1>
        <span className="pt-muted pt-small">
          <Link href="/portal/tablero">Volver al tablero</Link>
        </span>
      </div>

      <form className="tb-picker cs-filters" method="get" aria-label="Filtros">
        {all && (
          <label className="pt-field">
            Ver
            <select name="vendedor" defaultValue={picked ? String(picked.id) : ""}>
              <option value="">Equipo (total)</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.nombre}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="pt-field">
          Tipo de cliente
          <select name="tipo" defaultValue={filtro.valor}>
            {tipoFiltroOpciones("defecto").map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
                {o.value !== "defecto" && o.value !== "todos" && d.porTipo[o.value] ? ` (${d.porTipo[o.value]})` : ""}
              </option>
            ))}
          </select>
        </label>
        <button className="pt-btn pt-btn-sm" type="submit">
          Ver
        </button>
      </form>

      {/* ── Avance de los pasos 1 y 2 ── */}
      <section className="pt-card" aria-labelledby="cs-pasos-title">
        <div className="pt-section-head">
          <h2 id="cs-pasos-title" style={{ margin: 0 }}>
            Pasos 1 y 2: dónde y cómo venderle
          </h2>
          {canExportCentro(user) && (
            <a className="pt-btn pt-btn-sm" href={`/portal/tablero/centro/exportar?${exportQs}`}>
              Descargar Excel
            </a>
          )}
        </div>
        <p className="pt-small pt-muted">
          {formatInt(d.empresas)} empresa(s) asignada(s) de tipo {filtro.label.toLowerCase()}
          {d.asignadas !== d.empresas ? ` (de ${formatInt(d.asignadas)} asignadas en total)` : ""}.
        </p>
        {d.empresas === 0 ? (
          <p className="pt-muted">No hay empresas asignadas con este filtro.</p>
        ) : (
          <div className="pt-kpis cs-kpis">
            {PASOS.map((p) => (
              <div key={p} className="pt-kpi">
                <div className="pt-kpi-label">{PASO_LABEL[p]}</div>
                <div className="pt-kpi-value">{formatInt(d.pasos[p])}</div>
                <div className="pt-kpi-sub">{pct(d.pasos[p], d.empresas)} de las asignadas</div>
              </div>
            ))}
          </div>
        )}
      </section>

      {d.scope.kind === "equipo" && d.vendedores.length > 0 && (
        <section className="pt-card" aria-labelledby="cs-vend-title">
          <h2 id="cs-vend-title">Por vendedor</h2>
          <div className="cs-scroll">
          <table className="pt-table cs-table">
            <thead>
              <tr>
                <th>Vendedor</th>
                <th className="pt-num">Emp.</th>
                {PASOS.map((p) => (
                  <th key={p} className="pt-num" title={PASO_LABEL[p]}>
                    {PASO_CORTO[p]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {d.vendedores.map((v) => (
                <tr key={v.userId}>
                  <td>
                    <Link className="pt-company-link" href={`/portal/tablero/centro?vendedor=${v.userId}&tipo=${filtro.valor}`}>
                      {v.nombre}
                    </Link>
                  </td>
                  <td className="pt-num">{formatInt(v.empresas)}</td>
                  {PASOS.map((p) => (
                    <td key={p} className="pt-num" title={`${PASO_LABEL[p]}: ${pct(v.pasos[p], v.empresas)}`}>
                      {formatInt(v.pasos[p])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </section>
      )}

      <section className="pt-card" aria-labelledby="cs-sem-title">
        <h2 id="cs-sem-title">Por semana</h2>
        <p className="pt-small pt-muted">Empresas que lograron cada paso en la semana (lunes a domingo, hora de Lima; la última está en curso).</p>
        <div className="cs-scroll">
        <table className="pt-table cs-table">
          <thead>
            <tr>
              <th>Semana</th>
              {PASOS.map((p) => (
                <th key={p} className="pt-num" title={PASO_LABEL[p]}>
                  {PASO_CORTO[p]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {d.semanas.map((w) => (
              <tr key={w.start}>
                <td>
                  {shortDay(w.start)}–{shortDay(w.end)}
                </td>
                {PASOS.map((p) => (
                  <td key={p} className="pt-num">
                    {formatInt(w.pasos[p])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </section>

      <section className="pt-card" aria-labelledby="cs-res-title">
        <h2 id="cs-res-title">Relación con el resultado</h2>
        <p className="pt-small pt-muted">
          De cada grupo, cuántas empresas recibieron una cotización y cuántas hicieron un pedido en los últimos 12 meses. Con menos de {MUESTRA_MINIMA} empresas en un grupo no
          se calcula el porcentaje.
        </p>
        <div className="cs-scroll">
        <table className="pt-table cs-table cs-res">
          <thead>
            <tr>
              <th>Grupo</th>
              <th className="pt-num">Emp.</th>
              <th>Cotización</th>
              <th>Pedido</th>
            </tr>
          </thead>
          <tbody>
            {d.resultado.map((g) => (
              <tr key={g.id}>
                <td>{g.label}</td>
                <td className="pt-num">{formatInt(g.empresas)}</td>
                <td>
                  <TasaCell t={g.cotizacion} />
                </td>
                <td>
                  <TasaCell t={g.pedido} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </section>

      <section className="pt-card" aria-labelledby="cs-comp-title">
        <h2 id="cs-comp-title">Proveedores de la competencia</h2>
        <p className="pt-small pt-muted">Lo que respondieron en el sondeo. Las llantas al año son las que declaró cada empresa; las que no lo dijeron se cuentan aparte.</p>
        <div className="tb-grid2">
          <CompetenciaList title="A quién le compran" rows={d.competencia.proveedores} total={d.competencia.empresasProveedor} vacio="Aún nadie respondió a quién le compran." />
          <CompetenciaList title="Marcas que usan" rows={d.competencia.marcas} total={d.competencia.empresasMarcas} vacio="Aún nadie respondió qué marcas usan." />
        </div>
      </section>
    </div>
  );
}
