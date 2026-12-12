"use client";
/**
 * Corrida M, punto 10 — "← Volver" en las fichas: vuelve a la pantalla de antes (Agenda, Match, Pipeline…) si se llegó
 * desde el portal; si no (enlace directo, pestaña nueva), lleva a `href`. Botón de 44 px.
 */
import Link from "next/link";

export function BackLink({ href, label = "Volver" }: { href: string; label?: string }) {
  return (
    <Link
      href={href}
      className="pt-back"
      onClick={(e) => {
        let interno = false;
        try {
          // Nav.tsx anota la pantalla anterior del portal en cada cambio de página
          interno = window.history.length > 1 && !!sessionStorage.getItem("pt-desde");
        } catch {
          interno = false;
        }
        if (interno) {
          e.preventDefault();
          window.history.back();
        }
      }}
    >
      ← {label}
    </Link>
  );
}
