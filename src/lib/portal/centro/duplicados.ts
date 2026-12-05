/**
 * Corrida P — personas y lugares repetidos en una empresa. Puro: el servicio (centro/service.ts) decide con esto si crea,
 * actualiza o pregunta, y la ficha lo usa para sugerir "Fusionar".
 *
 * Personas: mismo celular (los últimos 9 dígitos) o mismo nombre (sin tildes, mayúsculas ni tratamientos) = la misma
 * persona, salvo que el otro dato choque (mismo nombre con otro celular): entonces hay duda y se pregunta. Un nombre que
 * está contenido en el otro ("Carlos" / "Carlos Quispe") también es duda. Al unir: se suman los papeles, queda el cargo
 * más reciente, el nombre más completo, y se completan celular, correo, lugar y notas sin borrar nada.
 *
 * Lugares: misma dirección normalizada (sin tildes ni signos; kilómetro = km, avenida = av, …; sin el distrito ni "Lima"
 * al final) o coordenadas a menos de 100 m = el mismo lugar. Al unir se completan los datos que falten y se conserva la
 * marca de centro de compra.
 */
import { PAPELES_COMPRA, type CompanyPlace, type Contact, type ContactPatch, type PapelCompra, type PlacePatch, type PlaceTipo } from "../store/types";

const fold = (s: string | null | undefined) =>
  (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

// ── personas ──

/** Clave del celular: los últimos 9 dígitos (sin +51, espacios ni guiones); null con menos de 6 dígitos. */
export function telefonoClave(t: string | null | undefined): string | null {
  const d = (t ?? "").replace(/\D/g, "");
  if (d.length < 6) return null;
  return d.length > 9 ? d.slice(-9) : d;
}

const TRATAMIENTOS = new Set(["sr", "sra", "srta", "senor", "senora", "don", "dona", "ing", "ingeniero", "ingeniera", "lic", "dr", "dra"]);

/** Palabras del nombre sin tildes, signos ni tratamientos ("Ing. Carlos  Quispe" -> ["carlos", "quispe"]). */
export function nombrePalabras(n: string | null | undefined): string[] {
  return fold(n)
    .split(/[^a-zñ]+/)
    .filter((w) => w && !TRATAMIENTOS.has(w));
}

export type CoincidenciaPersona = { tipo: "misma" | "duda"; contact: Contact; motivo: string } | null;

/** ¿Ya está esta persona en la empresa? (`excepto`: la que se está editando). */
export function buscarPersona(personas: readonly Contact[], input: { nombre: string; telefono?: string | null }, excepto?: number | null): CoincidenciaPersona {
  const tel = telefonoClave(input.telefono);
  const words = nombrePalabras(input.nombre);
  const key = words.join(" ");
  const otras = personas.filter((p) => p.id !== excepto);
  if (tel) {
    const hit = otras.find((p) => telefonoClave(p.telefono) === tel);
    if (hit) return { tipo: "misma", contact: hit, motivo: "mismo celular" };
  }
  if (key) {
    const hit = otras.find((p) => nombrePalabras(p.nombre).join(" ") === key);
    if (hit) {
      const otro = telefonoClave(hit.telefono);
      if (tel && otro && tel !== otro) return { tipo: "duda", contact: hit, motivo: "mismo nombre con otro celular" };
      return { tipo: "misma", contact: hit, motivo: "mismo nombre" };
    }
    // un nombre contenido en el otro, con el mismo primer nombre ("Carlos" / "Carlos Quispe")
    const parcial = otras.find((p) => {
      const w = nombrePalabras(p.nombre);
      if (!w.length || w[0] !== words[0]) return false;
      const [corto, largo] = w.length <= words.length ? [w, words] : [words, w];
      return corto.every((x) => largo.includes(x));
    });
    if (parcial) {
      const otro = telefonoClave(parcial.telefono);
      if (!(tel && otro && tel !== otro)) return { tipo: "duda", contact: parcial, motivo: "nombre parecido" };
    }
  }
  return null;
}

const papelesUnidos = (a: readonly PapelCompra[] | undefined, b: readonly PapelCompra[] | undefined): PapelCompra[] => {
  const set = new Set([...(a ?? []), ...(b ?? [])]);
  return PAPELES_COMPRA.filter((p) => set.has(p));
};

const notasUnidas = (a: string | null | undefined, b: string | null | undefined): string | null => {
  const parts = [a, b].map((x) => (x ?? "").trim()).filter(Boolean);
  const out = parts.filter((x, i) => parts.findIndex((y) => fold(y) === fold(x)) === i);
  return out.length ? out.join(" · ").slice(0, 1000) : null;
};

/** El nombre más completo (más palabras; luego más letras, "Carlos Quispe" sobre "Carlos Q."; a igualdad, el de `nuevo`). */
function nombreMasCompleto(viejo: string, nuevo: string): string {
  const [wv, wn] = [nombrePalabras(viejo), nombrePalabras(nuevo)];
  if (wn.length !== wv.length) return wn.length > wv.length ? nuevo : viejo;
  return wn.join("").length >= wv.join("").length ? nuevo : viejo;
}

/**
 * Lo que queda al unir `nuevo` en `existente`. `nuevo` es lo más reciente: su cargo manda (si trae uno); celular, correo y
 * lugar solo completan (o reemplazan si traen otro valor y el existente estaba vacío). Nunca vacía un dato.
 */
export function unirPersona(
  existente: Pick<Contact, "nombre" | "cargo" | "telefono" | "email" | "notas" | "lugarId" | "papeles">,
  nuevo: { nombre: string; cargo?: string | null; telefono?: string | null; email?: string | null; notas?: string | null; lugarId?: number | null; papeles?: readonly PapelCompra[] },
): Required<Pick<ContactPatch, "nombre" | "cargo" | "telefono" | "email" | "notas" | "lugarId" | "papeles">> {
  return {
    nombre: nombreMasCompleto(existente.nombre, nuevo.nombre.trim() || existente.nombre),
    cargo: nuevo.cargo?.trim() || existente.cargo || null,
    telefono: nuevo.telefono?.trim() || existente.telefono || null,
    email: nuevo.email?.trim() || existente.email || null,
    notas: notasUnidas(existente.notas, nuevo.notas),
    lugarId: nuevo.lugarId ?? existente.lugarId ?? null,
    papeles: papelesUnidos(existente.papeles, nuevo.papeles),
  };
}

/** Pares de personas que parecen la misma (para sugerir "Fusionar" en la ficha). */
export function personasRepetidas(personas: readonly Contact[]): { a: Contact; b: Contact; motivo: string }[] {
  const out: { a: Contact; b: Contact; motivo: string }[] = [];
  for (let i = 0; i < personas.length; i++) {
    const hit = buscarPersona(personas.slice(0, i), personas[i]);
    if (hit) out.push({ a: hit.contact, b: personas[i], motivo: hit.motivo });
  }
  return out;
}

// ── lugares ──

const ABREV: [RegExp, string][] = [
  [/\bkil[oó]metro\b|\bkm\b\.?/g, "km"],
  [/\bavenida\b|\bav\b\.?/g, "av"],
  [/\bjir[oó]n\b|\bjr\b\.?/g, "jr"],
  [/\bcalle\b|\bcal\b\.?|\bca\b\.?/g, "calle"],
  [/\bcarretera\b|\bcarret\b\.?|\bcarr\b\.?/g, "carretera"],
  [/\bpanamericana\b|\bpanam\b\.?/g, "panamericana"],
  [/\bnumero\b|\bnro\b\.?|\bn[°º]/g, " "],
];

/** Dirección para comparar: sin tildes ni signos, abreviaturas iguales, sin el distrito ni "Lima / Perú" al final. */
export function direccionClave(direccion: string | null | undefined, distrito?: string | null): string {
  let s = fold(direccion);
  for (const [re, rep] of ABREV) s = s.replace(re, rep);
  s = s.replace(/[^a-z0-9ñ]+/g, " ").replace(/\s+/g, " ").trim();
  const quitar = [fold(distrito).replace(/[^a-z0-9ñ]+/g, " ").trim(), "peru", "lima", "callao"].filter(Boolean);
  let changed = true;
  while (changed) {
    changed = false;
    for (const q of quitar) {
      if (s.length > q.length + 3 && s.endsWith(` ${q}`)) {
        s = s.slice(0, -q.length - 1).trim();
        changed = true;
      }
    }
  }
  return s;
}

/** Distancia en metros entre dos coordenadas (haversine). */
export function distanciaM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000;
  const rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export const MISMO_LUGAR_M = 100;

type LugarLike = Pick<CompanyPlace, "direccion" | "distrito" | "lat" | "lng">;

/** ¿Es el mismo lugar? Coordenadas a menos de 100 m, o la misma dirección normalizada. */
export function mismoLugar(a: LugarLike, b: { direccion?: string | null; distrito?: string | null; lat?: number | null; lng?: number | null }): string | null {
  if (a.lat !== null && a.lng !== null && b.lat !== null && b.lat !== undefined && b.lng !== null && b.lng !== undefined) {
    const d = distanciaM({ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng });
    if (d < MISMO_LUGAR_M) return `a ${Math.round(d)} m`;
  }
  // la dirección sin el distrito de ninguno de los dos (uno lo escribe dentro de la dirección, el otro aparte)
  const ka = direccionClave(direccionClave(a.direccion, a.distrito), b.distrito ?? null);
  const kb = direccionClave(direccionClave(b.direccion ?? null, b.distrito ?? null), a.distrito);
  if (ka.length >= 4 && ka === kb) return "misma dirección";
  return null;
}

export function buscarLugar(lugares: readonly CompanyPlace[], input: Parameters<typeof mismoLugar>[1], excepto?: number | null): { place: CompanyPlace; motivo: string } | null {
  for (const p of lugares) {
    if (p.id === excepto) continue;
    const motivo = mismoLugar(p, input);
    if (motivo) return { place: p, motivo };
  }
  return null;
}

/** Lo que queda al unir `nuevo` en `existente`: completa lo que falta; tipo "otro" cede ante uno concreto; centro si alguno lo es. */
export function unirLugar(
  existente: Pick<CompanyPlace, "tipo" | "nombre" | "direccion" | "distrito" | "referencia" | "unidades" | "lat" | "lng" | "esCentro">,
  nuevo: { tipo?: PlaceTipo | null; nombre?: string | null; direccion?: string | null; distrito?: string | null; referencia?: string | null; unidades?: number | null; lat?: number | null; lng?: number | null; esCentro?: boolean },
): PlacePatch {
  const patch: PlacePatch = {};
  if (existente.tipo === "otro" && nuevo.tipo && nuevo.tipo !== "otro") patch.tipo = nuevo.tipo;
  if (!existente.nombre && nuevo.nombre?.trim()) patch.nombre = nuevo.nombre;
  if (!existente.direccion && nuevo.direccion?.trim()) patch.direccion = nuevo.direccion;
  if (!existente.distrito && nuevo.distrito?.trim()) patch.distrito = nuevo.distrito;
  if (nuevo.referencia?.trim() && fold(nuevo.referencia) !== fold(existente.referencia)) patch.referencia = notasUnidas(existente.referencia, nuevo.referencia);
  if (nuevo.unidades !== null && nuevo.unidades !== undefined && nuevo.unidades !== existente.unidades) patch.unidades = nuevo.unidades;
  if ((existente.lat === null || existente.lng === null) && nuevo.lat !== null && nuevo.lat !== undefined && nuevo.lng !== null && nuevo.lng !== undefined) {
    patch.lat = nuevo.lat;
    patch.lng = nuevo.lng;
  }
  if (nuevo.esCentro && !existente.esCentro) patch.esCentro = true;
  return patch;
}

/** Pares de lugares que parecen el mismo (para sugerir "Fusionar" en la ficha). */
export function lugaresRepetidos(lugares: readonly CompanyPlace[]): { a: CompanyPlace; b: CompanyPlace; motivo: string }[] {
  const out: { a: CompanyPlace; b: CompanyPlace; motivo: string }[] = [];
  for (let i = 0; i < lugares.length; i++) {
    const hit = buscarLugar(lugares.slice(0, i), lugares[i]);
    if (hit) out.push({ a: hit.place, b: lugares[i], motivo: hit.motivo });
  }
  return out;
}
