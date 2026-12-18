/**
 * Corrida U, sección 6 — Tablero (supervisor y administrador): empresas asignadas sin contactar por vendedor (cuántas y
 * cuáles), las que se sugiere liberar (60 días o más) y el enlace a Reparto de cartera. En una columna a 390 px.
 */
import Link from "next/link";
import type { PortalUser } from "@/lib/portal/store/types";
import { sinContactoTexto, type SinContactoEmpresa } from "@/lib/portal/cartera/sin-contacto";

export interface FilaSinContactar {
  user: Pick<PortalUser, "id" | "nombre">;
  empresas: SinContactoEmpresa[];
}

export function SinContactarSummary({ filas, dias }: { filas: FilaSinContactar[]; dias: { asignacion: number; actividad: number; liberar: number } }) {
  const total = filas.reduce((n, f) => n + f.empresas.length, 0);
  return (
    <section className="pt-card" aria-labelledby="tb-sincontactar">
      <h2 id="tb-sincontactar">Sin contactar</h2>
      <p className="pt-small pt-muted" style={{ marginTop: 0 }}>
        Empresas asignadas sin ninguna acción registrada ni agendada ({dias.asignacion} días desde la asignación; {dias.actividad} sin actividad si ya se contactó). Con {dias.liberar} días o más se
        sugiere liberarlas.
      </p>
      {total === 0 ? (
        <p className="pt-small">✓ Todas las empresas asignadas tienen contacto reciente o algo agendado.</p>
      ) : (
        <ul className="pt-list">
          {filas
            .filter((f) => f.empresas.length)
            .map((f) => {
              const liberar = f.empresas.filter((e) => e.sugerirLiberar).length;
              return (
                <li key={f.user.id}>
                  <details>
                    <summary style={{ minHeight: 44, display: "flex", alignItems: "center", cursor: "pointer" }}>
                      <span>
                        <strong>{f.user.nombre}</strong>: {f.empresas.length} sin contactar{liberar ? ` · ${liberar} para liberar` : ""}
                      </span>
                    </summary>
                    <ul className="pt-list" style={{ marginTop: "0.4rem" }}>
                      {f.empresas.slice(0, 20).map((e) => (
                        <li key={e.companyId} style={{ overflowWrap: "anywhere" }}>
                          <Link className="pt-company-link" href={`/portal/empresas/${e.companyId}`}>
                            {e.razonSocial}
                          </Link>
                          <div className="pt-small pt-muted">{sinContactoTexto(e)}</div>
                        </li>
                      ))}
                      {f.empresas.length > 20 && <li className="pt-small pt-muted">…y {f.empresas.length - 20} más (en Reparto de cartera)</li>}
                    </ul>
                  </details>
                </li>
              );
            })}
        </ul>
      )}
      <p style={{ marginBottom: 0 }}>
        <Link className="pt-btn" style={{ minHeight: 44 }} href="/portal/reparto">
          Reparto de cartera →
        </Link>
      </p>
    </section>
  );
}
