/**
 * Corrida U, sección 5.4 — confirmación de la selección múltiple de Prospectos y Match Venta (/portal/reparto/bloque?c=…
 * o ?v=<id>:<código>…): el recuento de marcadas (cuántas sin dueño y cuántas con dueño), "Asignar a…" un vendedor (solo
 * las sin dueño: reasignar una que ya tiene dueño sigue siendo manual, desde su ficha) o "Liberar" las que tienen dueño.
 * Solo supervisor y administrador; límite por operación (cartera.maxPorOperacion).
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { loadPortalConfig } from "@/lib/portal/config";
import { requestStore } from "@/lib/portal/store/request-memo";
import { capacidadDe, capacidadesGuardadas } from "@/lib/portal/cartera/capacidad";
import { canRepartir, puedeRecibir } from "@/lib/portal/cartera/servicio";
import { BLOQUE_PATH, idsDeSP, safeRepartoBack } from "@/lib/portal/cartera/ui";
import { Flash } from "../../_components/bits";
import { EtapaTag } from "../../_components/EtapaTag";
import { etapasPorEmpresa } from "@/lib/portal/companies/etapa";
import { bloqueAsignarAction, bloqueLiberarAction } from "../actions";
import "../reparto.css";

export const metadata = { title: "Asignar o liberar · Portal 360 Tyres" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const pl = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

export default async function BloquePage({ searchParams }: Props) {
  const user = await requireUser();
  if (!canRepartir(user)) notFound();
  const sp = await searchParams;
  const cfg = loadPortalConfig().cartera;
  const back = safeRepartoBack(one(sp.volver), "/portal");
  const todos = idsDeSP(sp);
  const ids = todos.slice(0, cfg.maxPorOperacion);
  const store = await requestStore();
  const [companies, users, caps, owned] = await Promise.all([ids.length ? store.getCompaniesByIds(ids) : Promise.resolve([]), store.listUsers(), capacidadesGuardadas(store), store.listOwnedCompanies()]);
  const nombre = new Map(users.map((u) => [u.id, u.nombre]));
  // corrida U (parte A): la etapa de cada marcada junto a su nombre
  const etapas = await etapasPorEmpresa(store, companies).catch(() => new Map());
  const libres = companies.filter((c) => c.ownerUserId === null);
  const conDueno = companies.filter((c) => c.ownerUserId !== null);
  const asignadas = new Map<number, number>();
  for (const c of owned) asignadas.set(c.ownerUserId!, (asignadas.get(c.ownerUserId!) ?? 0) + 1);
  const vendedores = users.filter((u) => puedeRecibir(u) && u.rol === "vendedor").sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
  const aqui = `${BLOQUE_PATH}?${new URLSearchParams([...ids.map((id): [string, string] => ["c", String(id)]), ["volver", back]]).toString()}`;

  return (
    <div className="rp" style={{ maxWidth: 720 }}>
      <Link href={back} className="pt-back">
        ← Volver
      </Link>
      <h1 style={{ margin: 0 }}>Asignar o liberar</h1>
      <Flash error={one(sp.error)} aviso={one(sp.aviso)} />
      {todos.length > ids.length && <p className="pt-notice">Marcaste {todos.length}: se toman las primeras {cfg.maxPorOperacion} (límite por operación).</p>}
      {!companies.length ? (
        <p className="pt-notice">No hay empresas marcadas. Vuelve a la lista y marca las que quieras.</p>
      ) : (
        <>
          <p style={{ margin: 0 }}>
            <strong>{pl(companies.length, "empresa marcada", "empresas marcadas")}</strong>: {pl(libres.length, "sin dueño", "sin dueño")} y {pl(conDueno.length, "con dueño", "con dueño")}.
          </p>
          <section className="pt-card" aria-labelledby="asignar-title">
            <h2 id="asignar-title">Asignar a…</h2>
            {libres.length ? (
              <form action={bloqueAsignarAction} className="pt-stack" style={{ gap: "0.6rem" }}>
                {libres.map((c) => (
                  <input key={c.id} type="hidden" name="c" value={c.id} />
                ))}
                <input type="hidden" name="volver" value={back} />
                <input type="hidden" name="aqui" value={aqui} />
                <label className="pt-field">
                  Vendedor
                  <select name="vendedorId" required defaultValue="">
                    <option value="">Elige…</option>
                    {vendedores.map((u) => {
                      const cap = capacidadDe(caps, u.id, cfg);
                      const tiene = asignadas.get(u.id) ?? 0;
                      return (
                        <option key={u.id} value={u.id}>
                          {u.nombre} · {tiene} de {cap}
                          {tiene + libres.length > cap ? " (se pasa de su capacidad)" : ""}
                        </option>
                      );
                    })}
                  </select>
                </label>
                <button type="submit" className="pt-btn pt-btn-primary">
                  Asignar {pl(libres.length, "empresa sin dueño", "empresas sin dueño")}
                </button>
                {conDueno.length > 0 && <p className="pt-small pt-muted">{pl(conDueno.length, "ya tiene dueño y no se toca", "ya tienen dueño y no se tocan")}: reasignar es manual, una por una desde su ficha.</p>}
                <p className="pt-small pt-muted">El vendedor recibe un aviso y cada una queda en su Agenda sin próximo paso. Se puede deshacer en Reparto de cartera durante {cfg.horasDeshacer} horas.</p>
              </form>
            ) : (
              <p className="pt-small pt-muted">Todas las marcadas ya tienen dueño: reasígnalas una por una desde su ficha.</p>
            )}
          </section>
          {conDueno.length > 0 && (
            <section className="pt-card" aria-labelledby="liberar-title">
              <h2 id="liberar-title">Liberar</h2>
              <form action={bloqueLiberarAction} className="pt-stack" style={{ gap: "0.6rem" }}>
                {conDueno.map((c) => (
                  <input key={c.id} type="hidden" name="c" value={c.id} />
                ))}
                <input type="hidden" name="volver" value={back} />
                <button type="submit" className="pt-btn pt-btn-danger">
                  Liberar {pl(conDueno.length, "empresa", "empresas")} (quedan sin dueño)
                </button>
              </form>
            </section>
          )}
          <section className="pt-card" aria-labelledby="lista-title">
            <h2 id="lista-title">Marcadas</h2>
            <ul className="rp-sin">
              {companies.map((c) => (
                <li key={c.id}>
                  <span>
                    <Link className="pt-company-link" href={`/portal/empresas/${c.id}`}>
                      {c.razonSocial}
                    </Link>{" "}
                    <EtapaTag etapa={etapas.get(c.id)} />
                  </span>
                  <span className="pt-small pt-muted">{c.ownerUserId === null ? "Sin dueño" : `De ${nombre.get(c.ownerUserId) ?? "otro vendedor"}`}</span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
