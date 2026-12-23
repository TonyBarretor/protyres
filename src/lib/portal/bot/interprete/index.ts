/**
 * Corrida T — intérprete con modelo de lenguaje como último recurso (sección 2c). STUB de la parte B: el bot lo llama en el
 * único lugar donde iba a decir "no entendí" (bot/no-entendi.ts), con o sin paso pendiente. La parte C lo reemplaza con
 * la misma firma (catálogo de comandos, structuredCall con salida cerrada, validación, confirmación Sí/No).
 *
 * Devuelve true si resolvió el mensaje (ya respondió); false = no resolvió y sigue el "no entendí" con botones.
 */
import type { PortalContext } from "../registry";
import type { PendingStep } from "../state";

export interface InterpreteInfo {
  pendiente: PendingStep | null;
  ultimaEmpresa: { id: number; razonSocial: string } | null;
  intento: number;
}

export async function interpretarNoEntendido(_ctx: PortalContext, _text: string, _info: InterpreteInfo): Promise<boolean> {
  return false;
}
