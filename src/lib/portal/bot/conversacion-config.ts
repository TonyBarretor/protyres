/**
 * Corrida T (parte B) — conversación que no se pierde: valores de config/portal.json → `conversacion` (ver su _comment).
 * Se lee aparte de PortalConfigSchema (es un objeto abierto): un archivo sin la sección da los valores por defecto.
 */
import { z } from "zod";
import { loadPortalConfig } from "../config";

export const ConversacionSchema = z.object({
  interrupcionMinutos: z.number().min(1).max(24 * 60).default(10),
  avisoAgendaHoras: z.number().min(0).max(48).default(3),
  avisoAgendaProximosMinutos: z.number().min(0).max(24 * 60).default(60),
  contextoMinutos: z.number().min(1).max(24 * 60).default(30),
  dudaEntreEmpresasMinutos: z.number().min(0).max(24 * 60).default(5),
  maxAgendaDonde: z.number().int().min(1).max(10).default(5),
});

export type ConversacionConfig = z.infer<typeof ConversacionSchema>;

let override: ConversacionConfig | null = null;

/** Para pruebas: fija la configuración (null vuelve a config/portal.json). */
export function setConversacionConfig(cfg: Partial<ConversacionConfig> | null): void {
  override = cfg ? ConversacionSchema.parse(cfg) : null;
}

export function conversacionConfig(): ConversacionConfig {
  if (override) return override;
  const raw = (loadPortalConfig() as Record<string, unknown>).conversacion;
  const parsed = ConversacionSchema.safeParse(raw && typeof raw === "object" ? raw : {});
  return parsed.success ? parsed.data : ConversacionSchema.parse({});
}
