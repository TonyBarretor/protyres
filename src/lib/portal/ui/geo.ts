/**
 * Corrida P — "Estoy aquí": el resultado de pedir la ubicación al navegador del teléfono, en una función pura (la usa el
 * componente de cliente EstoyAqui y la prueban sin navegador). Negar el permiso nunca impide guardar el lugar: el
 * formulario sigue sirviendo con la dirección escrita. Sin imports: va al paquete del navegador.
 */

/** Lo que devuelve el navegador al pedir la ubicación (navigator.geolocation), reducido a lo que importa. */
export type GeoIntento =
  | { ok: true; lat: number; lng: number; precision?: number | null }
  | { ok: false; code: number | "sin_soporte" | "inseguro" };

export interface GeoEstado {
  lat: number | null;
  lng: number | null;
  /** "ok": hay coordenadas; "negado": el usuario no dio permiso; "falla": no se pudo (señal, tiempo); "sin_soporte". */
  estado: "ok" | "negado" | "falla" | "sin_soporte";
  mensaje: string;
}

/** Explicación que se muestra ANTES de pedir el permiso. */
export const GEO_EXPLICACION = "Para guardar el punto exacto de este lugar y que «Cómo llegar» te lleve ahí, el teléfono te pedirá tu ubicación. Solo se guarda en este lugar.";

/**
 * Resultado de "Estoy aquí". Códigos del navegador: 1 permiso negado, 2 sin posición, 3 tiempo agotado. Sin coordenadas
 * el formulario sigue sirviendo con la dirección escrita (el mensaje lo dice).
 */
export function geoResultado(r: GeoIntento): GeoEstado {
  if (r.ok) {
    if (!(Number.isFinite(r.lat) && Number.isFinite(r.lng) && Math.abs(r.lat) <= 90 && Math.abs(r.lng) <= 180)) return { lat: null, lng: null, estado: "falla", mensaje: "El teléfono dio una ubicación que no sirve. Escribe la dirección y guarda igual." };
    const lat = Math.round(r.lat * 1e6) / 1e6;
    const lng = Math.round(r.lng * 1e6) / 1e6;
    const prec = r.precision && r.precision > 0 ? ` (±${Math.round(r.precision)} m)` : "";
    return { lat, lng, estado: "ok", mensaje: `Ubicación tomada${prec}. Se guarda con el lugar.` };
  }
  if (r.code === 1) return { lat: null, lng: null, estado: "negado", mensaje: "No diste permiso para usar tu ubicación. No pasa nada: escribe la dirección y guarda el lugar." };
  if (r.code === "sin_soporte" || r.code === "inseguro") return { lat: null, lng: null, estado: "sin_soporte", mensaje: "Este navegador no puede dar tu ubicación. Escribe la dirección y guarda el lugar." };
  return { lat: null, lng: null, estado: "falla", mensaje: "No pude tomar tu ubicación (sin señal o tardó mucho). Escribe la dirección y guarda igual, o inténtalo otra vez." };
}

