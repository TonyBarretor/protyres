/**
 * Corrida U, sección 5.1 — capacidad por vendedor: tope de empresas asignadas (por defecto cartera.capacidadPorDefecto,
 * 20; referencia para un vendedor senior: 50). El supervisor la cambia en "Reparto de cartera"; se guarda en
 * portal_settings `cartera:capacidad` ({ "<userId>": n }, solo las que cambió). Sin migración.
 */
import type { PortalStore } from "../store/types";
import type { CarteraConfig } from "./config";

export const CAPACIDAD_KEY = "cartera:capacidad";

type SettingsStore = Pick<PortalStore, "getPortalSetting" | "setPortalSetting">;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Las capacidades que fijó el supervisor (las demás usan la de por defecto). Un valor inválido se ignora. */
export async function capacidadesGuardadas(store: SettingsStore): Promise<Map<number, number>> {
  const saved = await store.getPortalSetting(CAPACIDAD_KEY).catch(() => null);
  const out = new Map<number, number>();
  if (!saved || !isObj(saved.value)) return out;
  for (const [k, v] of Object.entries(saved.value)) {
    const id = Number(k);
    if (Number.isInteger(id) && id > 0 && typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 1000) out.set(id, v);
  }
  return out;
}

export function capacidadDe(guardadas: Map<number, number>, userId: number, cfg: Pick<CarteraConfig, "capacidadPorDefecto">): number {
  return guardadas.get(userId) ?? cfg.capacidadPorDefecto;
}

/** Valida y guarda (1 a 1000). Devuelve el error en texto o null. */
export async function setCapacidad(store: SettingsStore, userId: number, n: number, by: number | null, at: Date = new Date()): Promise<string | null> {
  if (!Number.isInteger(n) || n < 1 || n > 1000) return "La capacidad va de 1 a 1000 empresas.";
  const saved = await store.getPortalSetting(CAPACIDAD_KEY).catch(() => null);
  const next = { ...(saved && isObj(saved.value) ? saved.value : {}), [String(userId)]: n };
  await store.setPortalSetting(CAPACIDAD_KEY, next, by, at);
  return null;
}
