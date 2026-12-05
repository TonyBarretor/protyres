/**
 * Corrida R — Prospectos (y, mientras no tengan el suyo, las demás páginas del portal): estructura al instante, sin título
 * fijo porque también cubre a las rutas hijas que no tienen loading propio.
 */
import { SeccionCargando } from "./_components/EsqueletoVendedor";

export default function Loading() {
  return <SeccionCargando cards={4} />;
}
