"use client";
/**
 * Corrida S, parte 3 — "Copiar dirección": copia la dirección privada del calendario al portapapeles. Si el navegador no
 * deja copiar, selecciona el texto del campo para copiarlo a mano (la dirección siempre está visible en el campo).
 */
import { useRef, useState } from "react";

export function CopiarDireccion({ url, label = "Copiar dirección" }: { url: string; label?: string }) {
  const [estado, setEstado] = useState<"" | "ok" | "manual">("");
  const ref = useRef<HTMLInputElement>(null);
  const manual = () => {
    ref.current?.focus();
    ref.current?.select();
    setEstado("manual");
  };
  return (
    <div className="cal-copiar">
      <input ref={ref} className="cal-url" type="text" readOnly value={url} aria-label="Dirección privada de tu calendario" onFocus={(e) => e.currentTarget.select()} />
      <button
        type="button"
        className="pt-btn"
        onClick={() => {
          if (!navigator.clipboard) return manual();
          navigator.clipboard.writeText(url).then(
            () => setEstado("ok"),
            () => manual(),
          );
        }}
      >
        {estado === "ok" ? "Copiada ✓" : label}
      </button>
      {estado === "manual" && <span className="pt-muted pt-small">Seleccioné la dirección: cópiala con Copiar (o Ctrl+C).</span>}
    </div>
  );
}
