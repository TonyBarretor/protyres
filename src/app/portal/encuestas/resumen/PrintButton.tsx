"use client";
/** Botón "Imprimir" del resumen (sin JavaScript queda el menú del navegador). */
export function PrintButton() {
  return (
    <button className="pt-btn pt-btn-primary" type="button" onClick={() => window.print()}>
      Imprimir o guardar PDF
    </button>
  );
}
