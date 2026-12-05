/**
 * Corrida R — lo que se ve al tocar una sección de gestión mientras el servidor arma la página (loading.tsx): el título
 * real de la sección y la forma de su contenido (cifras y tarjetas). Componente del servidor, sin JS en el cliente.
 */
import "./section-skeleton.css";

export function SectionSkeleton({ title, kpis = 0, cards = 2 }: { title: string; kpis?: number; cards?: number }) {
  return (
    <div className="pt-stack sk-wrap" aria-busy="true">
      <div className="pt-page-head" style={{ marginBottom: 0 }}>
        <h1>{title}</h1>
        <span className="pt-small pt-muted" role="status">
          Cargando…
        </span>
      </div>
      {kpis > 0 && (
        <div className="sk-kpis" aria-hidden="true">
          {Array.from({ length: kpis }, (_, i) => (
            <span key={i} className="sk-line sk-kpi" />
          ))}
        </div>
      )}
      {Array.from({ length: cards }, (_, i) => (
        <div key={i} className="pt-card sk-card" aria-hidden="true">
          <span className="sk-line sk-short" />
          <span className="sk-line" />
          <span className="sk-line sk-mid" />
          <span className="sk-line" />
        </div>
      ))}
    </div>
  );
}
