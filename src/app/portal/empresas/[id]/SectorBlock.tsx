/**
 * Corrida U (4) — sector del cliente en la ficha: el confirmado, o el sugerido (dice "sugerido" y su motivo), o "Sin
 * clasificar". Confirmar el sugerido o elegir otro con un toque (cada sector es un botón de al menos 44 px). Solo su
 * vendedor, el supervisor y el administrador (el mismo permiso que el tipo de cliente).
 */
import type { SectorInfo } from "@/lib/portal/sector/sector";
import { SIN_CLASIFICAR } from "@/lib/portal/sector/sector";
import { sectorAction } from "./sector-actions";
import "./sector.css";

export function SectorBlock({ companyId, sector, opciones, canEdit }: { companyId: number; sector: SectorInfo; opciones: { id: string; label: string }[]; canEdit: boolean }) {
  const sinClasificar = sector.id === SIN_CLASIFICAR;
  const pendiente = sector.sugerido && !sinClasificar;
  return (
    <div className="pc-tipo ps-sector" id="sector">
      <span className="pt-small pt-muted">Sector:</span> <strong>{sector.label}</strong>
      {pendiente && (
        <>
          {" "}
          <span className="pt-tag pc-tag-sug">sugerido</span>
          {sector.motivo && <span className="pt-small pt-muted"> ({sector.motivo})</span>}
        </>
      )}
      {canEdit && (
        <div className="pc-tipo-acts">
          {pendiente && (
            <form action={sectorAction}>
              <input type="hidden" name="companyId" value={companyId} />
              <input type="hidden" name="sector" value={sector.id} />
              <button type="submit" className="pt-btn pt-btn-dark ps-btn">
                Confirmar: {sector.label}
              </button>
            </form>
          )}
          <details className="pc-inline">
            <summary className="pt-small ps-summary">{sinClasificar ? "Elegir el sector" : pendiente ? "Elegir otro" : "Cambiar"}</summary>
            <form action={sectorAction} className="ps-chips">
              <input type="hidden" name="companyId" value={companyId} />
              {opciones
                .filter((o) => o.id !== SIN_CLASIFICAR && (o.id !== sector.id || sector.sugerido))
                .map((o) => (
                  <button key={o.id} type="submit" name="sector" value={o.id} className="pt-btn ps-btn">
                    {o.label}
                  </button>
                ))}
              {!sector.sugerido && (
                <button type="submit" name="sector" value={SIN_CLASIFICAR} className="pt-btn ps-btn">
                  Volver al sugerido
                </button>
              )}
            </form>
          </details>
        </div>
      )}
    </div>
  );
}
