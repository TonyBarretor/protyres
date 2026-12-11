/**
 * Corrida M (sección 12, puntos 6 y 8) — Modelos y medidas: responde "¿qué medida lleva cada modelo?". Arriba, cómo vamos
 * (vehículos con modelo, modelos sin medida, acierto de la inferencia); luego "Modelos sin medida" (para que el área técnica
 * complete la tabla, con un formulario por modelo), la tabla modelo -> medida de equipo original (editable por supervisor y
 * administrador; los demás la ven) y las diferencias entre la medida inferida y la del modelo.
 * La tabla se siembra vacía: cada medida la pone una persona con su fuente (ficha técnica del fabricante).
 */
import Link from "next/link";
import { requireUser } from "@/lib/portal/auth/session";
import { getPortalStore } from "@/lib/portal/store";
import { fmtInt } from "@/lib/portal/ui/labels";
import { MUESTRA_MINIMA, modelStats } from "@/lib/portal/vehiculo/model-stats";
import { canEditModeloMedida } from "@/lib/portal/vehiculo/service";
import { Flash } from "../_components/bits";
import { borrarModeloMedidaAction, guardarModeloMedidaAction } from "./actions";
import "../empresas/[id]/vehiculo.css";

export const metadata = { title: "Modelos y medidas · Portal 360 Tyres" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");

function MedidaForm({ marca, modelo, medidaOe, alternativas, fuente, boton }: { marca: string; modelo: string; medidaOe?: string; alternativas?: string[]; fuente?: string | null; boton: string }) {
  return (
    <form action={guardarModeloMedidaAction} className="vh-form">
      <input type="hidden" name="marca" value={marca} />
      <input type="hidden" name="modelo" value={modelo} />
      <label className="pt-field">
        Medida de equipo original
        <input type="text" name="medidaOe" required maxLength={40} defaultValue={medidaOe} placeholder="295/80R22.5" autoComplete="off" />
      </label>
      <label className="pt-field">
        Alternativas (separadas por coma)
        <input type="text" name="alternativas" maxLength={300} defaultValue={alternativas?.join(", ")} placeholder="315/80R22.5, 12R22.5" autoComplete="off" />
      </label>
      <label className="pt-field">
        Fuente
        <input type="text" name="fuente" maxLength={300} defaultValue={fuente ?? ""} placeholder="Ficha técnica del fabricante (enlace)" autoComplete="off" />
      </label>
      <button type="submit" className="pt-btn pt-btn-primary">
        {boton}
      </button>
    </form>
  );
}

export default async function ModelosPage({ searchParams }: Props) {
  const user = await requireUser();
  const sp = await searchParams;
  const store = await getPortalStore();
  const [data, tabla] = await Promise.all([store.modelStatsData(), store.listModeloMedidas()]);
  const s = modelStats(data);
  const edit = canEditModeloMedida(user);
  const chica = s.comparados < MUESTRA_MINIMA;

  return (
    <div className="pt-stack">
      <div>
        <Link href="/portal/tablero" className="pt-small pt-muted">
          ← Tablero
        </Link>
        <h1 style={{ marginTop: "0.4rem" }}>Modelos y medidas</h1>
        <p className="pt-muted pt-small">El modelo del vehículo da su medida de equipo original: con modelo y medida, la ficha, Match Venta y el nivel usan esa medida.</p>
      </div>
      <Flash aviso={str(sp.aviso)} error={str(sp.error)} />

      <div className="pt-kpis">
        <div className="pt-kpi">
          <div className="pt-kpi-label">Vehículos con modelo</div>
          <div className="pt-kpi-value">{fmtInt(s.vehiculosConModelo)}</div>
          <div className="pt-kpi-sub">
            {pct(s.vehiculosConModelo, s.totalVehiculos)} del padrón · {fmtInt(s.flotas.length)} flota{s.flotas.length === 1 ? "" : "s"}
          </div>
        </div>
        <div className="pt-kpi">
          <div className="pt-kpi-label">Modelos sin medida</div>
          <div className="pt-kpi-value">{fmtInt(s.sinMedida.length)}</div>
          <div className="pt-kpi-sub">{fmtInt(tabla.length)} en la tabla</div>
        </div>
        <div className="pt-kpi">
          <div className="pt-kpi-label">Acierto de la inferencia</div>
          <div className="pt-kpi-value">{chica ? "—" : pct(s.aciertos, s.comparados)}</div>
          <div className="pt-kpi-sub">{chica ? `muestra pequeña (${fmtInt(s.comparados)} vehículos)` : `${fmtInt(s.aciertos)} de ${fmtInt(s.comparados)} vehículos`}</div>
        </div>
      </div>

      <section className="pt-card" id="sin-medida" aria-labelledby="sin-medida-title">
        <div className="pt-section-head">
          <h2 id="sin-medida-title">Modelos sin medida</h2>
          <span className="pt-muted pt-small">{fmtInt(s.sinMedida.length)}</span>
        </div>
        {s.sinMedida.length === 0 ? (
          <p className="pt-muted">Todos los modelos registrados tienen medida. Registra modelos desde la ficha de cada empresa (Flota por marca).</p>
        ) : (
          <ul className="vh-grupos">
            {s.sinMedida.map((m) => (
              <li key={`${m.marcaKey}|${m.modeloKey}`} className="pt-card vh-grupo">
                <div className="vh-grupo-head">
                  <strong>
                    {m.marca ?? "Sin marca"} {m.modelo}
                  </strong>
                  <span className="vh-grupo-n">
                    {fmtInt(m.vehiculos)} vehículo{m.vehiculos === 1 ? "" : "s"} · {fmtInt(m.empresas)} empresa{m.empresas === 1 ? "" : "s"}
                  </span>
                </div>
                {edit && m.marca && <MedidaForm marca={m.marca} modelo={m.modelo} boton="Guardar medida" />}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="pt-card" id="tabla" aria-labelledby="tabla-title">
        <div className="pt-section-head">
          <h2 id="tabla-title">Modelo → medida de equipo original</h2>
          <span className="pt-muted pt-small">{edit ? "la editan supervisor y administrador" : "solo lectura"}</span>
        </div>
        {tabla.length === 0 ? (
          <p className="pt-muted">La tabla está vacía. Agrega la medida de un modelo desde «Modelos sin medida», con su fuente.</p>
        ) : (
          <ul className="vh-grupos">
            {tabla.map((t) => (
              <li key={t.id} className="pt-card vh-grupo">
                <div className="vh-grupo-head">
                  <strong>
                    {t.marca} {t.modelo}
                  </strong>
                  <span>
                    <span className="pt-mono">{t.medidaOe}</span>
                    {t.alternativas.length > 0 && <span className="pt-muted pt-small"> · alternativas: {t.alternativas.join(", ")}</span>}
                  </span>
                  {t.fuente && <span className="pt-small pt-muted">Fuente: {t.fuente}</span>}
                </div>
                {edit && (
                  <details>
                    <summary className="pt-small">Corregir o quitar</summary>
                    <MedidaForm marca={t.marca} modelo={t.modelo} medidaOe={t.medidaOe} alternativas={t.alternativas} fuente={t.fuente} boton="Guardar cambios" />
                    <form action={borrarModeloMedidaAction} style={{ marginTop: "0.5rem" }}>
                      <input type="hidden" name="id" value={t.id} />
                      <button type="submit" className="pt-btn pt-btn-danger">
                        Quitar de la tabla
                      </button>
                    </form>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {s.diferencias.length > 0 && (
        <section className="pt-card" aria-labelledby="dif-title">
          <div className="pt-section-head">
            <h2 id="dif-title">Inferida vs. por modelo</h2>
            <span className="pt-muted pt-small">las diferencias más frecuentes</span>
          </div>
          <ul className="pt-list">
            {s.diferencias.map((d) => (
              <li key={`${d.inferida}|${d.porModelo}`}>
                <span className="pt-mono">{d.inferida}</span> → <span className="pt-mono">{d.porModelo}</span>{" "}
                <span className="pt-muted pt-small">
                  ({fmtInt(d.vehiculos)} vehículo{d.vehiculos === 1 ? "" : "s"})
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {s.flotas.length > 0 && (
        <section className="pt-card" aria-labelledby="flotas-title">
          <div className="pt-section-head">
            <h2 id="flotas-title">Flotas con modelo conocido</h2>
          </div>
          <ul className="pt-list">
            {s.flotas.slice(0, 20).map((f) => (
              <li key={f.companyId}>
                <Link className="pt-company-link" href={`/portal/empresas/${f.companyId}#flota`}>
                  {f.razonSocial}
                </Link>{" "}
                <span className="pt-muted pt-small">
                  {pct(f.conModelo, f.vehiculos)} ({fmtInt(f.conModelo)} de {fmtInt(f.vehiculos)})
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
