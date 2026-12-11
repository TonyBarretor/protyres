/**
 * Corrida M — el resultado de importar la lista de flota del cliente y su resumen en una línea. Sin dependencias: lo usan el
 * importador (lista-flota.ts) y la pantalla del navegador.
 */
export interface ListaImportResult {
  dryRun: boolean;
  filas: number;
  /** Placas del padrón de esta empresa (o cargadas a mano) que reciben modelo / medida. */
  actualizadas: string[];
  /** Placas que el padrón no tiene: se agregan como vehículos cargados a mano. */
  nuevas: string[];
  /** Placas del padrón de otra empresa (no se tocan). */
  otraEmpresa: { placa: string; razonSocial: string }[];
  /** Placas del padrón de esta empresa sin modelo en la lista (nada que guardar). */
  sinDatos: string[];
  invalidas: { fila: number; motivo: string }[];
  avisos: { fila: number; motivo: string }[];
  conModelo: number;
  conMedida: number;
}

export function listaResumen(r: ListaImportResult): string {
  const parts = [
    `${r.filas} fila${r.filas === 1 ? "" : "s"}`,
    `${r.actualizadas.length} del padrón con modelo`,
    `${r.nuevas.length} nueva${r.nuevas.length === 1 ? "" : "s"} (no estaban en el padrón)`,
  ];
  if (r.sinDatos.length) parts.push(`${r.sinDatos.length} sin modelo`);
  if (r.otraEmpresa.length) parts.push(`${r.otraEmpresa.length} de otra empresa (no se tocan)`);
  if (r.invalidas.length) parts.push(`${r.invalidas.length} con error`);
  return `${parts.join(" · ")}.`;
}
