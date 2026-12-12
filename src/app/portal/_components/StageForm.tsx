"use client";
/**
 * Corrida M, punto 8 — "Cambiar etapa" (antes "Mover") de una oportunidad, en la ficha y en Pipeline. Al elegir
 * "Cerrado perdido" pide el motivo con opciones de un toque (precio, ya tiene proveedor, marca, crédito, no usa esa
 * medida, otro); el servidor lo vuelve a exigir (moveOpportunityStage → perderOportunidad) y lo guarda en la oportunidad.
 * Sin JavaScript se ve todo: los motivos solo cuentan si la etapa elegida es Perdido.
 */
import { useState } from "react";
import { STAGES } from "@/lib/portal/stages";
import { moveOpportunityStage } from "../actions";

export function StageForm({ opportunityId, etapa, volver, motivos, compacto = false }: { opportunityId: number; etapa: string; volver: string; motivos: { id: string; etiqueta: string }[]; compacto?: boolean }) {
  const [sel, setSel] = useState(etapa);
  const [motivo, setMotivo] = useState<string | null>(null);
  const perdido = sel === "cerrado_perdido";
  return (
    <form action={moveOpportunityStage} className="pt-stage">
      <input type="hidden" name="opportunityId" value={opportunityId} />
      <input type="hidden" name="volver" value={volver} />
      <div className="pt-stage-row">
        <select name="etapa" value={sel} onChange={(e) => setSel(e.target.value)} aria-label="Etapa">
          {STAGES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
              {compacto ? "" : ` (${s.probabilidad} %)`}
            </option>
          ))}
        </select>
        <button className="pt-btn" type="submit" disabled={sel === etapa || (perdido && !motivo)}>
          Cambiar etapa
        </button>
      </div>
      {!compacto && <p className="pt-small pt-muted pt-stage-help">Mueve la oportunidad en el embudo (de Prospecto a Cerrado). Si la pierdes, te pide el motivo.</p>}
      {perdido && (
        <fieldset className="pt-stage-motivo">
          <legend>¿Por qué se perdió?</legend>
          <div className="pt-chips">
            {motivos.map((m) => (
              <label key={m.id} className="pt-chip" data-on={motivo === m.id ? "" : undefined}>
                <input type="radio" name="motivo" value={m.id} checked={motivo === m.id} onChange={() => setMotivo(m.id)} className="pt-sr-only" />
                {m.etiqueta}
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </form>
  );
}
