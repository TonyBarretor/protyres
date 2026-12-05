/**
 * ¿Hay modelo de lenguaje? Aparte de client.ts (que lo reexporta) para que una pantalla que solo muestra u oculta un botón
 * no cargue el SDK de Anthropic al arrancar su función (corrida R, arranque en frío).
 */
export function llmAvailable(): boolean {
  return !!process.env.ANTHROPIC_API_KEY && process.env.LLM_DISABLED !== "1";
}
