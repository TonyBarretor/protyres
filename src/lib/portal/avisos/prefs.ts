/**
 * Corrida S — valores generales de los avisos (config/portal.json `avisos` + lo que cambie el administrador en "Avisos",
 * guardado en portal_settings `avisos:defaults`) y preferencias de cada usuario (`avisos:usuario:<id>`, solo lo que
 * cambió respecto de los valores por defecto). Sin migración: usa portal_settings de la corrida M.
 */
import { loadPortalConfig } from "../config";
import type { PortalStore } from "../store/types";
import { AvisosPrefsSchema, AvisosSchema, type AvisosConfig, type AvisosPrefs } from "./config";

export const DEFAULTS_KEY = "avisos:defaults";
export const userPrefsKey = (userId: number) => `avisos:usuario:${userId}`;

type SettingsStore = Pick<PortalStore, "getPortalSetting" | "setPortalSetting">;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Mezcla profunda de objetos simples (los arreglos y valores se reemplazan). */
function merge(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = isObj(v) && isObj(base[k]) ? merge(base[k] as Record<string, unknown>, v) : v;
  return out;
}

/** Valores generales vigentes: los del archivo con encima los del administrador. Un valor guardado inválido se ignora. */
export async function avisosGenerales(store: SettingsStore): Promise<AvisosConfig> {
  const file = loadPortalConfig().avisos;
  const saved = await store.getPortalSetting(DEFAULTS_KEY).catch(() => null);
  if (!saved || !isObj(saved.value)) return file;
  const parsed = AvisosSchema.safeParse(merge(file as unknown as Record<string, unknown>, saved.value));
  return parsed.success ? parsed.data : file;
}

/** El administrador fija valores generales (interruptor, hora del cierre, topes, preferencias por defecto). */
export async function setAvisosGenerales(store: SettingsStore, patch: Record<string, unknown>, adminUserId: number, at: Date = new Date()): Promise<AvisosConfig> {
  const prev = await store.getPortalSetting(DEFAULTS_KEY).catch(() => null);
  const next = merge(isObj(prev?.value) ? (prev!.value as Record<string, unknown>) : {}, patch);
  const check = AvisosSchema.safeParse(merge(loadPortalConfig().avisos as unknown as Record<string, unknown>, next));
  if (!check.success) throw new Error(`Valores de avisos no válidos: ${check.error.issues[0]?.message ?? "revisa los campos"}`);
  await store.setPortalSetting(DEFAULTS_KEY, next, adminUserId, at);
  return check.data;
}

/** Preferencias de un usuario: las por defecto (generales.prefs) con encima lo que él cambió. */
export async function prefsDe(store: SettingsStore, userId: number, generales?: AvisosConfig): Promise<AvisosPrefs> {
  const gen = generales ?? (await avisosGenerales(store));
  const saved = await store.getPortalSetting(userPrefsKey(userId)).catch(() => null);
  if (!saved || !isObj(saved.value)) return gen.prefs;
  const parsed = AvisosPrefsSchema.safeParse(merge(gen.prefs as unknown as Record<string, unknown>, saved.value));
  return parsed.success ? parsed.data : gen.prefs;
}

/** Guarda un cambio de preferencias del usuario (se valida contra el esquema; lo inválido lanza). */
export async function setPrefs(store: SettingsStore, userId: number, patch: Record<string, unknown>, at: Date = new Date()): Promise<AvisosPrefs> {
  const prev = await store.getPortalSetting(userPrefsKey(userId)).catch(() => null);
  const next = merge(isObj(prev?.value) ? (prev!.value as Record<string, unknown>) : {}, patch);
  const gen = await avisosGenerales(store);
  const check = AvisosPrefsSchema.safeParse(merge(gen.prefs as unknown as Record<string, unknown>, next));
  if (!check.success) throw new Error(`Preferencias no válidas: ${check.error.issues[0]?.message ?? "revisa los campos"}`);
  await store.setPortalSetting(userPrefsKey(userId), next, userId, at);
  return check.data;
}

const LIMA_OFFSET_MS = -5 * 3600_000;

/** Día de la semana en Lima (0 = domingo). */
export function limaWeekday(now: Date): number {
  return new Date(now.getTime() + LIMA_OFFSET_MS).getUTCDay();
}

/** Minutos desde la medianoche de Lima. */
export function limaMinutes(now: Date): number {
  const d = new Date(now.getTime() + LIMA_OFFSET_MS);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

const hhmm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

/** ¿Hoy (Lima) es un día sin avisos para este usuario? */
export function esDiaSinAvisos(prefs: Pick<AvisosPrefs, "diasSinAvisos">, now: Date): boolean {
  return prefs.diasSinAvisos.includes(limaWeekday(now));
}

/** ¿`now` cae dentro del horario de avisos (Lima, [desde, hasta])? */
export function dentroDeHorario(gen: Pick<AvisosConfig, "desde" | "hasta">, now: Date): boolean {
  const m = limaMinutes(now);
  return m >= hhmm(gen.desde) && m <= hhmm(gen.hasta);
}
