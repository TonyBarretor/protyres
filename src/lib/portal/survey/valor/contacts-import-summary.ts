/** Corrida N — resultado de importar contactos y su resumen (puro: lo usa también la pantalla en el navegador). */

export interface ContactImportResult {
  filas: number;
  creados: number;
  actualizados: number;
  sinCambios: number;
  /** Filas cuya empresa no está en el portal (RUC o razón social desconocidos). */
  desconocidas: { fila: number; ruc: string | null; razon: string | null }[];
  invalidas: { fila: number; motivo: string }[];
  dryRun: boolean;
}

/** Resumen en una línea (pantalla y CLI). */
export function importSummary(r: ContactImportResult): string {
  const verb = r.dryRun ? "Se crearían" : "Creados";
  const parts = [
    `${verb}: ${r.creados}`,
    `${r.dryRun ? "se actualizarían" : "actualizados"}: ${r.actualizados}`,
    `sin cambios: ${r.sinCambios}`,
    `empresa desconocida: ${r.desconocidas.length}`,
    `filas inválidas: ${r.invalidas.length}`,
  ];
  return `${parts.join(" · ")} (de ${r.filas} filas).`;
}
