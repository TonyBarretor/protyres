"use client";
/**
 * Corrida U — piezas con JavaScript de Reparto de cartera (todo funciona sin él):
 *  - Contador: barra fija de la propuesta con cuántas quedan marcadas y si se pasan de la capacidad que le queda al
 *    vendedor (el servidor lo vuelve a comprobar al confirmar).
 *  - BloqueBar: la barra de la selección múltiple de Prospectos ("N marcadas · Asignar a… / Liberar"): cuenta las
 *    casillas del formulario `formId` (están en cada fila, fuera del formulario, con el atributo form) y lo envía a la
 *    confirmación con el recuento (/portal/reparto/bloque).
 */
import { useEffect, useState } from "react";

function useMarcadas(formId: string, name: string, inicial: number): number {
  const [n, setN] = useState(inicial);
  useEffect(() => {
    const count = () => setN(document.querySelectorAll(`input[type="checkbox"][name="${name}"][form="${formId}"]:checked, form#${formId} input[type="checkbox"][name="${name}"]:checked`).length);
    count();
    document.addEventListener("change", count);
    return () => document.removeEventListener("change", count);
  }, [formId, name]);
  return n;
}

export function Contador({ formId, inicial, restante, vendedor }: { formId: string; inicial: number; restante: number; vendedor: string }) {
  const n = useMarcadas(formId, "c", inicial);
  const pasa = n > restante;
  return (
    <div className="rp-sticky" role="region" aria-label="Empresas marcadas">
      <span>
        <strong>{n}</strong> {n === 1 ? "marcada" : "marcadas"} · {pasa ? <span className="rp-warn">le quedan {restante}: quita {n - restante}</span> : `le quedan ${restante} de capacidad`}
      </span>
      <button type="submit" form={formId} className="pt-btn pt-btn-primary" disabled={n === 0 || pasa}>
        Asignar {n} a {vendedor}
      </button>
    </div>
  );
}

export function BloqueBar({ formId, max }: { formId: string; max: number }) {
  const n = useMarcadas(formId, "c", 0);
  if (n === 0) return null;
  return (
    <div className="rp-sticky" role="region" aria-label="Selección múltiple">
      <span>
        <strong>{n}</strong> {n === 1 ? "empresa marcada" : "empresas marcadas"}
        {n > max ? ` (máximo ${max} por operación)` : ""}
      </span>
      <span className="pt-row" style={{ gap: "0.4rem" }}>
        <button
          type="button"
          className="pt-btn"
          style={{ background: "transparent", color: "#fff", borderColor: "#4a4f58" }}
          onClick={() => document.querySelectorAll<HTMLInputElement>(`input[type="checkbox"][form="${formId}"]:checked`).forEach((i) => (i.checked = false))}
        >
          Quitar marcas
        </button>
        <button type="submit" form={formId} className="pt-btn pt-btn-primary" disabled={n > max}>
          Asignar a… / Liberar
        </button>
      </span>
    </div>
  );
}
