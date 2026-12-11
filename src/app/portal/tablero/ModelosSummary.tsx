/**
 * Corrida M (sección 12, punto 8) — Tablero (supervisor y admin): flotas con modelo conocido, vehículos con modelo y cuánto
 * acierta la medida inferida frente a la que da el modelo (con pocos datos lo dice en vez de dar un porcentaje). Nada si
 * todavía no hay ningún modelo.
 */
import Link from "next/link";
import { fmtInt } from "@/lib/portal/ui/labels";
import { MUESTRA_MINIMA, type ModelStats } from "@/lib/portal/vehiculo/model-stats";

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");

export function ModelosSummary({ s }: { s: ModelStats | null }) {
  if (!s || !s.vehiculosConModelo) return null;
  const chica = s.comparados < MUESTRA_MINIMA;
  return (
    <section className="pt-card" aria-labelledby="modelos-title">
      <div className="pt-section-head">
        <h2 id="modelos-title" style={{ margin: 0 }}>
          Modelos de vehículo
        </h2>
        <Link className="pt-small" href="/portal/modelos">
          Modelos y medidas
        </Link>
      </div>
      <div className="pt-kpis">
        <div className="pt-kpi">
          <div className="pt-kpi-label">Flotas con modelo</div>
          <div className="pt-kpi-value">{fmtInt(s.flotas.length)}</div>
          <div className="pt-kpi-sub">{fmtInt(s.flotas.filter((f) => f.vehiculos && f.conModelo / f.vehiculos >= 0.8).length)} con 80% o más de la flota</div>
        </div>
        <div className="pt-kpi">
          <div className="pt-kpi-label">Vehículos con modelo</div>
          <div className="pt-kpi-value">{fmtInt(s.vehiculosConModelo)}</div>
          <div className="pt-kpi-sub">{pct(s.vehiculosConModelo, s.totalVehiculos)} del padrón</div>
        </div>
        <div className="pt-kpi">
          <div className="pt-kpi-label">Acierto de la inferencia</div>
          <div className="pt-kpi-value">{chica ? "—" : pct(s.aciertos, s.comparados)}</div>
          <div className="pt-kpi-sub">
            {chica ? `muestra pequeña: ${fmtInt(s.comparados)} vehículos con medida por modelo` : `${fmtInt(s.aciertos)} de ${fmtInt(s.comparados)} vehículos · ${fmtInt(s.alternativas)} en una alternativa`}
          </div>
        </div>
        <div className="pt-kpi">
          <div className="pt-kpi-label">Modelos sin medida</div>
          <div className="pt-kpi-value">{fmtInt(s.sinMedida.length)}</div>
          <div className="pt-kpi-sub">{fmtInt(s.sinMedida.reduce((n, m) => n + m.vehiculos, 0))} vehículos esperan su medida</div>
        </div>
      </div>
    </section>
  );
}
