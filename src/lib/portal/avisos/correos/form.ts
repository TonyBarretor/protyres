/**
 * Corrida S — formularios de la tarjeta "Correos" de Avisos (preferencias del usuario y valores generales del
 * administrador): de FormData a un cambio para setPrefs / setAvisosGenerales, que validan contra el esquema. Un casillero
 * sin marcar no llega en el FormData: se lee como false (los formularios siempre traen todos sus casilleros).
 */
export const DIAS_SEMANA: { id: number; corto: string; largo: string }[] = [
  { id: 1, corto: "Lu", largo: "lunes" },
  { id: 2, corto: "Ma", largo: "martes" },
  { id: 3, corto: "Mi", largo: "miércoles" },
  { id: 4, corto: "Ju", largo: "jueves" },
  { id: 5, corto: "Vi", largo: "viernes" },
  { id: 6, corto: "Sá", largo: "sábado" },
  { id: 0, corto: "Do", largo: "domingo" },
];

type Form = Pick<FormData, "get" | "getAll">;

const on = (f: Form, k: string) => f.get(k) === "1" || f.get(k) === "on";

function dias(f: Form, k: string): number[] {
  const out = new Set<number>();
  for (const v of f.getAll(k)) {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 0 && n <= 6) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

function entero(f: Form, k: string, min: number, max: number, label: string): number {
  const raw = String(f.get(k) ?? "").trim();
  const n = Number(raw);
  if (!raw || !Number.isInteger(n) || n < min || n > max) throw new Error(`${label}: un número entero de ${min} a ${max}.`);
  return n;
}

/** Preferencias de correo del usuario (o las por defecto, con prefijo "def_"). */
export function prefsCorreoDesdeForm(f: Form, prefijo = ""): Record<string, unknown> {
  return {
    correoManana: on(f, `${prefijo}correoManana`),
    correoCierre: on(f, `${prefijo}correoCierre`),
    cierreSiTodoHecho: on(f, `${prefijo}cierreSiTodoHecho`),
    whatsappCorto: on(f, `${prefijo}whatsappCorto`),
    tambienPorCorreo: on(f, `${prefijo}tambienPorCorreo`),
    diasSinAvisos: dias(f, `${prefijo}dia`),
  };
}

/** Valores generales (administrador): interruptor, hora del cierre, topes, escalamiento, semanal y prefs por defecto. */
export function generalesDesdeForm(f: Form): Record<string, unknown> {
  const hora = String(f.get("horaCierre") ?? "").trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) throw new Error("Hora del cierre: escríbela como 18:00.");
  return {
    activo: on(f, "activo"),
    semanal: on(f, "semanal"),
    horaCierre: hora,
    topeCorreosDia: entero(f, "topeCorreosDia", 0, 10, "Correos de Agenda por día"),
    topePushDia: entero(f, "topePushDia", 0, 50, "Avisos al teléfono por día"),
    diasAtrasoEscalar: entero(f, "diasAtrasoEscalar", 1, 60, "Días de atraso para resaltar"),
    prefs: prefsCorreoDesdeForm(f, "def_"),
  };
}
