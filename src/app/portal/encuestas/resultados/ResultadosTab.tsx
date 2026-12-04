/**
 * Corrida N — pestaña "Resultados" de /portal/encuestas (encuesta de valor). Contrato entre la página (pestañas) y los
 * resultados: la página la monta con el usuario y los parámetros de la URL; el filtrado por vendedor lo hace esta pestaña
 * (supervisor y administrador ven todo; el vendedor, sus clientes).
 */
import type { PortalUser } from "@/lib/portal/store/types";

export interface ResultadosTabProps {
  user: PortalUser;
  searchParams: Record<string, string | string[] | undefined>;
}

export async function ResultadosTab(_props: ResultadosTabProps) {
  return <p className="pt-muted">Resultados: en preparación.</p>;
}
