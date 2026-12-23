/**
 * Corrida T (parte A) — Pedidos: los pedidos para Patricia ya generados por el bot (`oc`), con el campo de OC, ítems y
 * total. Filtro "OC por regularizar": los aprobados por correo que siguen sin OC, con los días transcurridos (el más
 * antiguo primero). Vendedor: los suyos; supervisor y admin: los de todos (con el vendedor). Sin JavaScript (enlaces GET).
 * La lógica está en src/lib/portal/ui/pedidos.ts.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { getPortalStore } from "@/lib/portal/store";
import { loadPedidosView, pedidosHref, type PedidoRowView } from "@/lib/portal/ui/pedidos";

export const metadata = { title: "Pedidos · Portal 360 Tyres" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

function Oc({ r }: { r: PedidoRowView }) {
  return r.porRegularizar ? (
    <>
      <span className="pt-tag pt-tag-manual" style={{ marginLeft: 0 }}>
        OC por regularizar
      </span>{" "}
      <span className="pt-small">{r.oc.replace(/^Por regularizar — /, "")}</span>
    </>
  ) : (
    <>
      <span className="pt-mono">{r.oc}</span>
      {r.regularizada && <div className="pt-small pt-muted">{r.regularizada}</div>}
    </>
  );
}

export default async function PedidosPage({ searchParams }: Props) {
  const user = await requireUser();
  const store = await getPortalStore();
  const v = await loadPedidosView(store, user, await searchParams);
  if (!v) notFound();
  const sinOc = v.filtro === "por_regularizar";
  return (
    <div className="pt-stack">
      <div className="pt-page-head" style={{ marginBottom: 0 }}>
        <h1>Pedidos</h1>
        <span className="pt-muted pt-small">{v.verTodos ? "de todos los vendedores" : "los tuyos"} · se generan por WhatsApp con <span className="pt-mono">oc</span></span>
      </div>
      <nav className="pt-shortcuts" aria-label="Filtrar pedidos">
        <Link href={pedidosHref("todos")} aria-current={!sinOc ? "page" : undefined}>
          Todos ({v.counts.todos})
        </Link>
        <Link href={pedidosHref("por_regularizar")} aria-current={sinOc ? "page" : undefined}>
          OC por regularizar ({v.counts.porRegularizar})
        </Link>
      </nav>
      {sinOc && (
        <p className="pt-small pt-muted" style={{ margin: 0 }}>
          Aprobados por correo que siguen sin OC, el más antiguo primero. Cuando llegue: <span className="pt-mono">oc &lt;empresa&gt; &lt;n°&gt;</span> por
          WhatsApp.
        </p>
      )}
      {!v.rows.length ? (
        <p className="pt-notice">{sinOc ? "No hay pedidos con la OC por regularizar." : "Todavía no hay pedidos generados."}</p>
      ) : (
        <>
          <div className="pt-table-wrap pt-sales-table">
            <table className="pt-table">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Empresa</th>
                  <th>OC</th>
                  {sinOc && <th className="pt-num">Días sin OC</th>}
                  <th>Ítems</th>
                  <th className="pt-num">Total</th>
                  {v.verTodos && <th>Vendedor</th>}
                </tr>
              </thead>
              <tbody>
                {v.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="pt-mono">{r.fecha}</td>
                    <td>
                      <Link className="pt-company-link" href={`/portal/empresas/${r.companyId}`}>
                        {r.empresa}
                      </Link>{" "}
                      <span className="pt-small pt-muted pt-mono">{r.ruc}</span>
                    </td>
                    <td>
                      <Oc r={r} />
                    </td>
                    {sinOc && <td className="pt-num">{r.dias}</td>}
                    <td className="pt-small">{r.items}</td>
                    <td className="pt-num">{r.total ?? "—"}</td>
                    {v.verTodos && <td>{r.vendedor ?? "—"}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="pt-cards pt-sales-cards" aria-label="Pedidos">
            {v.rows.map((r) => (
              <li key={r.id} className="pt-card">
                <div>
                  <Link className="pt-company-link" href={`/portal/empresas/${r.companyId}`}>
                    {r.empresa}
                  </Link>{" "}
                  <span className="pt-small pt-muted">{r.fecha}</span>
                </div>
                <div>
                  <Oc r={r} />
                  {r.diasText && <span className="pt-small"> · {r.diasText}</span>}
                </div>
                <dl className="pt-kv">
                  <div className="pt-kv-wide">
                    <dt>Ítems</dt>
                    <dd>{r.items}</dd>
                  </div>
                  <div>
                    <dt>Total</dt>
                    <dd>{r.total ?? "—"}</dd>
                  </div>
                  {v.verTodos && (
                    <div>
                      <dt>Vendedor</dt>
                      <dd>{r.vendedor ?? "—"}</dd>
                    </div>
                  )}
                </dl>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
