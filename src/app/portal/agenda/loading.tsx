/** Corrida M (con la corrida R) — Agenda: estructura al instante (título y tarjetas grises) mientras llegan tus tareas. */
import { SkCard } from "../_components/EsqueletoVendedor";

export default function Loading() {
  return (
    <div className="pt-stack" aria-busy="true">
      <div className="pt-page-head" style={{ marginBottom: 0 }}>
        <h1>Agenda</h1>
        <span className="pt-muted pt-small" role="status">
          Cargando tus tareas…
        </span>
      </div>
      <SkCard title="Atrasadas" lines={2} />
      <SkCard title="Llamadas" lines={3} />
      <SkCard title="Visitas" lines={2} />
    </div>
  );
}
