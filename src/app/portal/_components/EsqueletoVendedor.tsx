/**
 * Corrida R — lo que se ve al instante al tocar una sección del vendedor (loading.tsx de Prospectos, Hoy, Pipeline,
 * Match Venta y la ficha) y mientras llega un bloque secundario (Suspense). Solo estructura: el título real de la
 * sección y bloques grises; nada de datos. Legible a 390 px (una columna, sin anchos fijos).
 */
import "./esqueleto-vendedor.css";

export function SkLines({ n = 2 }: { n?: number }) {
  return (
    <>
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className={`pv-sk-line${i === n - 1 && n > 1 ? " pv-sk-short" : ""}`} />
      ))}
    </>
  );
}

/** Una tarjeta en carga, con su título real (h2) para que la página no salte cuando llega el contenido. */
export function SkCard({ title, lines = 2, label }: { title?: string; lines?: number; label?: string }) {
  return (
    <section className="pt-card pv-sk-card" aria-busy="true" aria-label={label ?? (title ? `Cargando: ${title}` : "Cargando")}>
      {title ? <h2>{title}</h2> : <span className="pv-sk-line pv-sk-title" />}
      <SkLines n={lines} />
    </section>
  );
}

/** Página en carga: el título de la sección (sin título: una barra gris) y `cards` tarjetas. */
export function SeccionCargando({ title, cards = 3, kpis = false, note }: { title?: string; cards?: number; kpis?: boolean; note?: string }) {
  return (
    <div className="pt-stack" aria-busy="true">
      <div className="pt-page-head" style={{ marginBottom: 0 }}>
        {title ? <h1>{title}</h1> : <span className="pv-sk-line pv-sk-title" />}
        <span className="pt-muted pt-small" role="status">
          {note ?? "Cargando…"}
        </span>
      </div>
      {kpis && (
        <div className="pv-sk-grid">
          {Array.from({ length: 4 }, (_, i) => (
            <span key={i} className="pv-sk-block" />
          ))}
        </div>
      )}
      {Array.from({ length: cards }, (_, i) => (
        <SkCard key={i} lines={i === 0 ? 3 : 2} />
      ))}
    </div>
  );
}
