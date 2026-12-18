/**
 * Corrida U (parte A) — la etapa de la empresa (la etiqueta principal, junto al nombre): Sin asignar (gris) → Asignada ·
 * sin agendar (ámbar) → Agendada → Contactada → Visita realizada… (src/lib/portal/companies/etapa.ts). Estilos en
 * portal.css (.pt-etapa-<tono>): sirve en cualquier pantalla del portal.
 */
import { ETAPA_AYUDA, type Etapa } from "@/lib/portal/companies/etapa";

export function EtapaTag({ etapa }: { etapa: Etapa | null | undefined }) {
  if (!etapa) return null;
  return (
    <span className={`pt-etapa pt-etapa-${etapa.tono}`} data-etapa={etapa.id} title={`Etapa: ${etapa.label}. ${ETAPA_AYUDA[etapa.id]}.`}>
      {etapa.label}
    </span>
  );
}
