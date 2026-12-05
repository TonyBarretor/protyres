/**
 * Corrida R (arranque en frío): paquetes pesados que se cargan en el punto de uso y no al cargar el módulo que los usa.
 * Una pantalla del portal que solo importa una función vecina (p. ej. `canUseValueInvites` o `reservedOf`) no paga así
 * exceljs (~100 ms y jszip) ni unpdf al arrancar su función. src/lib/perf/import-graph.test.ts vigila que no vuelvan a
 * entrar por un import estático. El comportamiento no cambia: las funciones que los usan ya eran asíncronas.
 */
type ExcelJSModule = typeof import("exceljs");

/** exceljs (CommonJS): según quien lo cargue (Node, Turbopack, vitest) llega como `default` o como el módulo. */
export async function loadExcelJS(): Promise<ExcelJSModule> {
  const mod = await import("exceljs");
  return (mod as unknown as { default?: ExcelJSModule }).default ?? mod;
}

export function loadUnpdf(): Promise<typeof import("unpdf")> {
  return import("unpdf");
}
