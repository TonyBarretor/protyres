/**
 * Corrida P — paso 1 (centro de compra): las operaciones que usan la ficha, el bot y la voz, con el permiso verificado
 * aquí (centro/permisos.ts) y una nota en la actividad de la empresa (data.evento: "lugar" | "centro" | "persona" |
 * "decisor" | "tipo_cliente"). Todo es aditivo: no se borran lugares; las personas se editan.
 */
import type { Company, CompanyPlace, Contact, PapelCompra, PlaceInput, PlacePatch, PortalStore, PortalUser, TipoCliente } from "../store/types";
import { avanceDe, LUGAR_LABEL, PAPEL_LABEL, type AvanceInfo } from "./avance";
import { buscarLugar, buscarPersona, unirLugar, unirPersona } from "./duplicados";
import { canEditCentro, canEditTipoCliente, canSeeCentro } from "./permisos";
import { TIPO_CLIENTE_LABEL } from "./tipo-cliente";

type User = Pick<PortalUser, "id" | "nombre" | "rol" | "activo">;
type Canal = "portal" | "whatsapp" | "voz";
/**
 * `fusionado`: ya existía (misma persona o mismo lugar) y se actualizó en vez de crear otro. `duda`: hay una persona
 * parecida y hay que preguntar "¿Es la misma persona?" (se vuelve a llamar con `mismaPersona`).
 */
export type CentroResult<T> = { ok: true; value: T; fusionado?: boolean } | { ok: false; error: string; duda?: Contact };

const NO_PERMISO = "Esa empresa es de otro vendedor: no puedes cambiar sus lugares ni sus personas.";

async function companyFor(store: PortalStore, user: User, companyId: number, edit = true): Promise<CentroResult<Company>> {
  const c = await store.getCompany(companyId);
  if (!c) return { ok: false, error: "No encuentro esa empresa." };
  if (edit ? !canEditCentro(user, c) : !canSeeCentro(user, c)) return { ok: false, error: NO_PERMISO };
  return { ok: true, value: c };
}

const placeText = (p: Pick<CompanyPlace, "tipo" | "nombre" | "direccion" | "distrito">) =>
  [p.nombre || LUGAR_LABEL[p.tipo], [p.direccion, p.distrito].filter(Boolean).join(", ")].filter(Boolean).join(": ");

async function note(store: PortalStore, user: User, companyId: number, texto: string, canal: Canal, data: Record<string, unknown>, at = new Date()): Promise<void> {
  await store.addActivity({ companyId, userId: user.id, tipo: "nota", texto, canal, occurredAt: at, data });
}

export interface CentroView {
  company: Company;
  lugares: CompanyPlace[];
  personas: Contact[];
  avance: AvanceInfo;
  /** El centro principal (o null). */
  centro: CompanyPlace | null;
  /** El decisor principal, o la primera persona con papel "Decide". */
  decisor: Contact | null;
}

/** Lugares, personas y avance de una empresa (null si el usuario no puede verlos). */
export async function cargarCentro(store: PortalStore, user: User, companyId: number): Promise<CentroView | null> {
  const c = await companyFor(store, user, companyId, false);
  if (!c.ok) return null;
  const [lugares, personas, resumen] = await Promise.all([store.listPlaces(companyId), store.listContacts(companyId), store.centroResumen([companyId])]);
  return {
    company: c.value,
    lugares,
    personas,
    avance: avanceDe(resumen[0]),
    centro: lugares.find((p) => p.centroPrincipal) ?? null,
    decisor: personas.find((p) => p.decisorPrincipal) ?? personas.find((p) => p.papeles?.includes("decide")) ?? null,
  };
}

export interface LugarInput extends Omit<PlaceInput, "createdBy"> {
  /** Marcarlo como centro principal (si no, el primer centro de la empresa queda como principal solo). */
  principal?: boolean;
}

export async function agregarLugar(store: PortalStore, user: User, input: LugarInput, canal: Canal = "portal"): Promise<CentroResult<CompanyPlace>> {
  const c = await companyFor(store, user, input.companyId);
  if (!c.ok) return c;
  if (!input.direccion?.trim() && !input.distrito?.trim() && (input.lat === null || input.lat === undefined)) return { ok: false, error: "El lugar necesita una dirección, un distrito o la ubicación." };
  if (input.lat !== undefined && input.lat !== null && !(Math.abs(input.lat) <= 90 && Math.abs(input.lng ?? 999) <= 180)) return { ok: false, error: "La ubicación no es válida." };
  const { principal, ...rest } = input;
  // corrida P: misma dirección normalizada o a menos de 100 m = el mismo lugar: se completa ese en vez de crear otro
  const igual = buscarLugar(await store.listPlaces(input.companyId), rest);
  if (igual) {
    const patch = unirLugar(igual.place, { ...rest, esCentro: rest.esCentro || principal });
    let p = Object.keys(patch).length ? ((await store.updatePlace(igual.place.id, patch)) ?? igual.place) : igual.place;
    if (principal && !p.centroPrincipal) p = (await store.setCentroPrincipal(p.companyId, p.id)) ?? p;
    if (Object.keys(patch).length || principal) await note(store, user, p.companyId, `Lugar actualizado (ya estaba, ${igual.motivo}): ${placeText(p)}`, canal, { evento: "lugar", lugarId: p.id, fusion: igual.motivo });
    return { ok: true, value: p, fusionado: true };
  }
  let p = await store.addPlace({ ...rest, esCentro: rest.esCentro || principal, createdBy: user.id });
  if (principal && !p.centroPrincipal) p = (await store.setCentroPrincipal(p.companyId, p.id)) ?? p;
  await note(store, user, p.companyId, `Lugar: ${placeText(p)}${p.esCentro ? " (centro de compra)" : ""}`, canal, { evento: "lugar", lugarId: p.id });
  return { ok: true, value: p };
}

export async function editarLugar(store: PortalStore, user: User, placeId: number, patch: PlacePatch): Promise<CentroResult<CompanyPlace>> {
  const before = await store.getPlace(placeId);
  if (!before) return { ok: false, error: "No encuentro ese lugar." };
  const c = await companyFor(store, user, before.companyId);
  if (!c.ok) return c;
  const p = await store.updatePlace(placeId, patch);
  return p ? { ok: true, value: p } : { ok: false, error: "No encuentro ese lugar." };
}

/** Marca un lugar como centro de compra principal (y centro). */
export async function marcarCentroPrincipal(store: PortalStore, user: User, placeId: number, canal: Canal = "portal"): Promise<CentroResult<CompanyPlace>> {
  const before = await store.getPlace(placeId);
  if (!before) return { ok: false, error: "No encuentro ese lugar." };
  const c = await companyFor(store, user, before.companyId);
  if (!c.ok) return c;
  const p = await store.setCentroPrincipal(before.companyId, placeId);
  if (!p) return { ok: false, error: "No encuentro ese lugar." };
  await note(store, user, p.companyId, `Centro de compra principal: ${placeText(p)}`, canal, { evento: "centro", lugarId: p.id });
  return { ok: true, value: p };
}

/** Registra una visita en un lugar (si no es centro de compra, la empresa pasa a "Oficina visitada"). */
export async function registrarVisitaLugar(store: PortalStore, user: User, placeId: number, at: Date = new Date(), canal: Canal = "portal"): Promise<CentroResult<CompanyPlace>> {
  const before = await store.getPlace(placeId);
  if (!before) return { ok: false, error: "No encuentro ese lugar." };
  const c = await companyFor(store, user, before.companyId);
  if (!c.ok) return c;
  const p = await store.markPlaceVisited(placeId, at);
  if (!p) return { ok: false, error: "No encuentro ese lugar." };
  await store.addActivity({ companyId: p.companyId, userId: user.id, tipo: "visita", texto: `Visita: ${placeText(p)}`, canal, occurredAt: at, data: { evento: "visita_lugar", lugarId: p.id } });
  return { ok: true, value: p };
}

/** Lugar desde SUNAT: el domicilio fiscal (`fiscal`) o un local anexo (`localId`). No duplica uno ya agregado. */
export async function lugarDesdeSunat(store: PortalStore, user: User, companyId: number, from: { fiscal: true } | { localId: number }, extra: Partial<LugarInput> = {}): Promise<CentroResult<CompanyPlace>> {
  const c = await companyFor(store, user, companyId);
  if (!c.ok) return c;
  const lugares = await store.listPlaces(companyId);
  if ("fiscal" in from) {
    const s = await store.getSunat(c.value.ruc);
    if (!s?.direccion) return { ok: false, error: "SUNAT no tiene el domicilio fiscal de esta empresa." };
    const ya = lugares.find((p) => p.origen === "fiscal");
    if (ya) return { ok: true, value: ya };
    return agregarLugar(store, user, { tipo: "oficina", direccion: s.direccion, distrito: s.distrito, origen: "fiscal", ...extra, companyId });
  }
  const locales = await store.listSunatLocales(c.value.ruc);
  const l = locales.find((x) => x.id === from.localId);
  if (!l) return { ok: false, error: "No encuentro ese local anexo." };
  const ya = lugares.find((p) => p.origen === "anexo" && p.sunatLocalId === l.id);
  if (ya) return { ok: true, value: ya };
  return agregarLugar(store, user, { tipo: "otro", direccion: l.direccion, distrito: l.distrito, origen: "anexo", sunatLocalId: l.id, ...extra, companyId });
}

export interface PersonaInput {
  companyId: number;
  /** Sin id: persona nueva. */
  contactId?: number | null;
  nombre: string;
  cargo?: string | null;
  telefono?: string | null;
  email?: string | null;
  notas?: string | null;
  lugarId?: number | null;
  papeles?: PapelCompra[];
  /** true: queda como decisor principal (y con papel "Decide"). */
  decisorPrincipal?: boolean;
  /**
   * Respuesta a "¿Es la misma persona?": el id de la persona con la que se une, o false para crear otra aunque se parezca.
   * Sin esto, una persona parecida (no segura) devuelve `duda`.
   */
  mismaPersona?: number | false;
}

/** `opts.nota: false`: sin nota aparte en la actividad (el reporte de visita ya cuenta a la persona). */
export async function guardarPersona(store: PortalStore, user: User, input: PersonaInput, canal: Canal = "portal", opts: { nota?: boolean } = {}): Promise<CentroResult<Contact>> {
  const conNota = opts.nota !== false;
  const c = await companyFor(store, user, input.companyId);
  if (!c.ok) return c;
  const nombre = input.nombre.replace(/\s+/g, " ").trim();
  if (!nombre) return { ok: false, error: "La persona necesita un nombre." };
  if (input.lugarId) {
    const l = await store.getPlace(input.lugarId);
    if (!l || l.companyId !== input.companyId) return { ok: false, error: "Ese lugar no es de esta empresa." };
  }
  let p: Contact | null;
  let fusionado = false;
  if (input.contactId) {
    const prev = await store.getContact(input.contactId);
    if (!prev || prev.companyId !== input.companyId) return { ok: false, error: "No encuentro esa persona." };
    p = await store.updateContact(input.contactId, { nombre, cargo: input.cargo, telefono: input.telefono, email: input.email, notas: input.notas, lugarId: input.lugarId, papeles: input.papeles });
  } else {
    // corrida P: mismo celular o mismo nombre = la misma persona (se actualiza: suma papeles, cargo más reciente); si solo
    // se parece, se pregunta
    const personas = await store.listContacts(input.companyId);
    const elegida = typeof input.mismaPersona === "number" ? personas.find((x) => x.id === input.mismaPersona) : undefined;
    if (typeof input.mismaPersona === "number" && !elegida) return { ok: false, error: "No encuentro esa persona." };
    const hit = elegida ? { tipo: "misma" as const, contact: elegida, motivo: "confirmado" } : input.mismaPersona === false ? null : buscarPersona(personas, { nombre, telefono: input.telefono });
    if (hit?.tipo === "duda") {
      const c = hit.contact;
      const datos = [c.cargo, c.telefono].filter(Boolean).join(", ");
      return { ok: false, duda: c, error: `¿Es la misma persona que *${c.nombre}*${datos ? ` (${datos})` : ""}?` };
    }
    if (hit) {
      p = await store.updateContact(hit.contact.id, unirPersona(hit.contact, { ...input, nombre }));
      fusionado = true;
      if (p && conNota) await note(store, user, input.companyId, `Persona actualizada (ya estaba, ${hit.motivo}): ${p.nombre}${p.papeles?.length ? ` · ${p.papeles.map((x) => PAPEL_LABEL[x]).join(", ")}` : ""}`, canal, { evento: "persona", contactId: p.id, fusion: hit.motivo });
    } else {
      p = await store.addContact({ companyId: input.companyId, nombre, cargo: input.cargo ?? null, telefono: input.telefono ?? null, email: input.email ?? null, notas: input.notas ?? null, lugarId: input.lugarId ?? null, papeles: input.papeles ?? [], createdBy: user.id });
      if (conNota) await note(store, user, input.companyId, `Persona: ${nombre}${input.cargo ? ` (${input.cargo})` : ""}`, canal, { evento: "persona", contactId: p.id });
    }
  }
  if (!p) return { ok: false, error: "No encuentro esa persona." };
  if (input.decisorPrincipal && !p.decisorPrincipal) p = (await marcarDecisor(store, user, input.companyId, p.id, canal)).ok ? await store.getContact(p.id) : p;
  return p ? { ok: true, value: p, ...(fusionado ? { fusionado } : {}) } : { ok: false, error: "No encuentro esa persona." };
}

export async function marcarDecisor(store: PortalStore, user: User, companyId: number, contactId: number, canal: Canal = "portal"): Promise<CentroResult<Contact>> {
  const c = await companyFor(store, user, companyId);
  if (!c.ok) return c;
  const p = await store.setDecisorPrincipal(companyId, contactId);
  if (!p) return { ok: false, error: "No encuentro esa persona." };
  await note(store, user, companyId, `Decisor principal: ${p.nombre}`, canal, { evento: "decisor", contactId: p.id });
  return { ok: true, value: p };
}

export async function confirmarTipoCliente(store: PortalStore, user: User, companyId: number, tipo: TipoCliente | null, canal: Canal = "portal"): Promise<CentroResult<Company>> {
  const c = await store.getCompany(companyId);
  if (!c) return { ok: false, error: "No encuentro esa empresa." };
  if (!canEditTipoCliente(user, c)) return { ok: false, error: "Solo el dueño de la empresa (o el supervisor) puede cambiar su tipo de cliente." };
  const u = await store.setTipoCliente(companyId, tipo, user.id);
  if (!u) return { ok: false, error: "No encuentro esa empresa." };
  await note(store, user, companyId, tipo ? `Tipo de cliente: ${TIPO_CLIENTE_LABEL[tipo]}` : "Tipo de cliente: sin confirmar", canal, { evento: "tipo_cliente", tipo });
  return { ok: true, value: u };
}

// ── fusionar duplicados (botón "Fusionar" de la ficha) ──

/** Une la persona `dropId` en `keepId`: datos unidos (el cargo de la más reciente), papeles sumados; la otra se borra y sus datos quedan en la nota. */
export async function fusionarPersonas(store: PortalStore, user: User, companyId: number, keepId: number, dropId: number, canal: Canal = "portal"): Promise<CentroResult<Contact>> {
  const c = await companyFor(store, user, companyId);
  if (!c.ok) return c;
  let [keep, drop] = await Promise.all([store.getContact(keepId), store.getContact(dropId)]);
  // queda el decisor principal si una de las dos lo es
  if (keep && drop && drop.decisorPrincipal && !keep.decisorPrincipal) [keep, drop] = [drop, keep];
  if (!keep || !drop || keep.companyId !== companyId || drop.companyId !== companyId || keepId === dropId) return { ok: false, error: "Elige dos personas distintas de esta empresa." };
  // la más reciente manda en el cargo
  const [vieja, nueva] = keep.updatedAt >= drop.updatedAt ? [drop, keep] : [keep, drop];
  const datos = unirPersona(vieja, { ...nueva, papeles: nueva.papeles ?? [] });
  await store.updateContact(keep.id, datos);
  const p = await store.mergeContacts(keep.id, drop.id);
  if (!p) return { ok: false, error: "No pude unir esas personas." };
  const { createdAt: _c, updatedAt: _u, ...antes } = drop;
  await note(store, user, companyId, `Personas unidas: ${drop.nombre} → ${p.nombre}`, canal, { evento: "fusion_persona", contactId: p.id, unida: antes });
  return { ok: true, value: p };
}

/** Une el lugar `dropId` en `keepId`: completa lo que falte, pasa sus personas, conserva centro y visita; sus datos quedan en la nota. */
export async function fusionarLugares(store: PortalStore, user: User, companyId: number, keepId: number, dropId: number, canal: Canal = "portal"): Promise<CentroResult<CompanyPlace>> {
  const c = await companyFor(store, user, companyId);
  if (!c.ok) return c;
  let [keep, drop] = await Promise.all([store.getPlace(keepId), store.getPlace(dropId)]);
  // queda el centro de compra (el principal primero): sus datos y su id son los que usan las listas
  if (keep && drop && (drop.centroPrincipal || (drop.esCentro && !keep.esCentro))) [keep, drop] = [drop, keep];
  if (!keep || !drop || keep.companyId !== companyId || drop.companyId !== companyId || keepId === dropId) return { ok: false, error: "Elige dos lugares distintos de esta empresa." };
  const patch = unirLugar(keep, drop);
  if (Object.keys(patch).length) await store.updatePlace(keep.id, patch);
  const p = await store.mergePlaces(keep.id, drop.id);
  if (!p) return { ok: false, error: "No pude unir esos lugares." };
  const { createdAt: _c, updatedAt: _u, ...antes } = drop;
  await note(store, user, companyId, `Lugares unidos: ${placeText(drop)} → ${placeText(p)}`, canal, { evento: "fusion_lugar", lugarId: p.id, unido: antes });
  return { ok: true, value: p };
}
