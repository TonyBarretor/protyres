/**
 * Corrida K — ubicación de la empresa en las tarjetas de Match Venta. El padrón del MTC no trae dirección, teléfono ni
 * correo (ver mtc/ubicacion.ts): la dirección se escribe a mano ("Agregar dirección") y "Cómo llegar" abre mapas con la
 * dirección o, sin ella, una búsqueda por razón social + distrito/departamento (aproximada, y se dice).
 */
import { buscarLugar } from "../centro/duplicados";
import type { Company, PortalStore, PortalUser } from "../store/types";

export const MAX_DIRECCION = 200;

/** Quién puede escribir la dirección: el dueño, cualquiera si no tiene dueño, supervisor y admin. */
export function canEditDireccion(user: Pick<PortalUser, "id" | "rol">, company: Pick<Company, "ownerUserId">): boolean {
  if (user.rol === "supervisor" || user.rol === "admin") return true;
  if (user.rol === "tecnico") return false;
  return company.ownerUserId === null || company.ownerUserId === user.id;
}

export type DireccionResult = { ok: true; company: Company } | { ok: false; error: string };

/** "Agregar dirección": guarda la dirección (vacía la borra) y deja una nota en la actividad. */
export async function setCompanyDireccion(store: PortalStore, user: Pick<PortalUser, "id" | "nombre" | "rol">, companyId: number, direccion: string | null, now: Date = new Date()): Promise<DireccionResult> {
  const company = await store.getCompany(companyId);
  if (!company) return { ok: false, error: "No encuentro esa empresa." };
  if (!canEditDireccion(user, company)) return { ok: false, error: "Solo el dueño de la empresa (o el supervisor) puede cambiar su dirección." };
  const value = (direccion ?? "").replace(/\s+/g, " ").trim() || null;
  if (value && value.length > MAX_DIRECCION) return { ok: false, error: `La dirección es muy larga (máximo ${MAX_DIRECCION} caracteres).` };
  // Corrida P: la dirección de operación es un lugar (origen "operacion"); companies.direccion la refleja mientras no haya
  // un centro de compra principal (con él, companies.direccion es la del centro)
  const lugares = await store.listPlaces(companyId);
  const op = lugares.find((p) => p.origen === "operacion");
  if (op) await store.updatePlace(op.id, { direccion: value });
  // la misma dirección que un lugar que ya está (normalizada) no crea otro
  else if (value && !buscarLugar(lugares, { direccion: value })) await store.addPlace({ companyId, tipo: "otro", direccion: value, origen: "operacion", createdBy: user.id });
  const centro = lugares.find((p) => p.centroPrincipal);
  const updated = centro && centro.id !== op?.id ? await store.getCompany(companyId) : await store.updateCompany(companyId, { direccion: value });
  if (!updated) return { ok: false, error: "No encuentro esa empresa." };
  await store.addActivity({ companyId, userId: user.id, tipo: "nota", texto: value ? `Dirección: ${value}` : "Dirección borrada.", canal: "portal", occurredAt: now, data: { evento: "direccion" } });
  return { ok: true, company: updated };
}

const title = (s: string) => s.toLowerCase().replace(/(^|[\s/-])([a-záéíóúñ])/g, (_m, a: string, b: string) => a + b.toUpperCase());

/** "Ate, Lima" / "Arequipa" / "" (distrito y departamento, en tipo título). */
export function locationText(c: { distrito?: string | null; provincia?: string | null; departamento: string | null }): string {
  return [c.distrito, c.departamento].filter((x): x is string => !!x).filter((x, i, a) => a.indexOf(x) === i).map(title).join(", ");
}

/**
 * "Cómo llegar": enlace de Google Maps. Corrida P: con coordenadas del centro de compra principal (centroLat/centroLng),
 * el punto exacto (`fuente: "centro"`). Si no, con la dirección de operación o del centro (companies.direccion), esa +
 * distrito + departamento (exacta); corrida L: sin ella, el domicilio fiscal de SUNAT (`sunat.direccion`, que ya trae
 * distrito y departamento; exacta); sin ninguna, la razón social + distrito/departamento (`aproximada: true`: la pantalla
 * avisa que es una búsqueda). Las tarjetas de Match Venta y las filas de Prospectos ya traen `sunat` y las coordenadas:
 * basta pasarlas.
 */
export function directionsLink(
  c: {
    razonSocial: string;
    direccion?: string | null;
    distrito?: string | null;
    provincia?: string | null;
    departamento: string | null;
    sunat?: { direccion: string | null } | null;
    centroLat?: number | null;
    centroLng?: number | null;
  },
  sunat?: { direccion: string | null } | null,
): { url: string; aproximada: boolean; fuente: "centro" | "operacion" | "fiscal" | "aproximada" } {
  const punto = coordsText(c.centroLat, c.centroLng);
  if (punto) return { url: mapsUrl(punto), aproximada: false, fuente: "centro" };
  const place = [c.distrito, c.departamento, "Perú"].filter(Boolean).join(", ");
  const fiscal = (sunat ?? c.sunat)?.direccion ?? null;
  const fuente = c.direccion ? "operacion" : fiscal ? "fiscal" : "aproximada";
  const q = c.direccion ? `${c.direccion}, ${place}` : fiscal ? `${fiscal}, Perú` : `${c.razonSocial}, ${place}`;
  return { url: mapsUrl(q), aproximada: fuente === "aproximada", fuente };
}

/** "-12.270000,-76.870000" si las coordenadas son válidas; null si faltan o no lo son. */
export function coordsText(lat: number | null | undefined, lng: number | null | undefined): string | null {
  if (lat === null || lat === undefined || lng === null || lng === undefined) return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  return `${lat.toFixed(6)},${lng.toFixed(6)}`;
}

/** Enlace de búsqueda de Google Maps para un texto. */
export function mapsUrl(q: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
}
