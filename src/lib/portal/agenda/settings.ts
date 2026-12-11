/** Corrida M: la configuración de la próxima acción cargada de config/portal.json (aparte de config.ts: evita el ciclo con ../config). */
import { loadPortalConfig } from "../config";
import type { ProximaAccionConfig } from "./config";

export function agendaConfig(): ProximaAccionConfig {
  return loadPortalConfig().proximaAccion;
}
