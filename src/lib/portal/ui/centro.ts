/**
 * Corrida P (UI de la ficha) — lo que muestran y leen los bloques "Centro de compra", "Personas", "Sondeo" y el editor de
 * preguntas. Puro: sin Next ni store (la lógica de fondo está en src/lib/portal/centro/ y src/lib/portal/sondeo/).
 *
 *  - Lugares: "Cómo llegar" al punto exacto con coordenadas (si no, la dirección), texto de una línea, lectura del formulario.
 *  - "Estoy aquí": el resultado de pedir la ubicación al navegador (concedida, negada, falla o sin soporte) en una función
 *    pura que usa el componente de cliente; negar el permiso nunca impide guardar el lugar con la dirección escrita.
 *  - Personas: a quién llamar (el decisor principal, o quien decide / compra, o el primero con celular) y el formulario.
 *  - Sondeo: el valor de una respuesta según el tipo de su pregunta (formularios de la ficha) y el formulario de preguntas.
 */
import { LUGAR_LABEL } from "../centro/avance";
import { mapsUrl } from "../match/company";
import { fechaSunat } from "../sunat/ubicacion";
import type { DireccionUi } from "./direccion";
import {
  JUEGOS_SONDEO,
  PAPELES_COMPRA,
  TIPOS_LUGAR,
  TIPOS_PREGUNTA,
  type CompanyPlace,
  type Contact,
  type PapelCompra,
  type PlaceTipo,
  type SondeoJuego,
  type SondeoOrigen,
  type SondeoPregunta,
  type SondeoTipo,
  type SondeoValor,
} from "../store/types";
import { phoneLinks } from "./match";

/** FormData real o un Map en pruebas (getAll para casillas múltiples). */
export interface FormAll {
  get(name: string): FormDataEntryValue | null;
  getAll?(name: string): FormDataEntryValue[];
}

const text = (f: FormAll, name: string, max = 200): string => {
  const v = f.get(name);
  return typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "";
};
const all = (f: FormAll, name: string): string[] => (f.getAll ? f.getAll(name) : [f.get(name)]).filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter(Boolean);
const num = (s: string): number | null => {
  if (!s) return null;
  const n = Number(s.replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
};

// ── lugares ──

/** "Cómo llegar" de un lugar: con coordenadas, el punto exacto; si no, la dirección con su distrito. null si no hay nada. */
export function lugarMapa(p: Pick<CompanyPlace, "lat" | "lng" | "direccion" | "distrito">): { url: string; exacto: boolean } | null {
  if (p.lat !== null && p.lng !== null && Number.isFinite(p.lat) && Number.isFinite(p.lng)) return { url: `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`, exacto: true };
  const q = [p.direccion, p.distrito].filter(Boolean).join(", ");
  return q ? { url: mapsUrl(`${q}, Perú`), exacto: false } : null;
}

/** "Patio · Base Lurín" / "Oficina". */
export function lugarTitulo(p: Pick<CompanyPlace, "tipo" | "nombre">): string {
  return p.nombre ? `${LUGAR_LABEL[p.tipo]} · ${p.nombre}` : LUGAR_LABEL[p.tipo];
}

/** La dirección en una línea ("Av. Uno 1, Ate"), o "Solo la ubicación" si se guardó con "Estoy aquí" sin escribirla. */
export function lugarDireccion(p: Pick<CompanyPlace, "direccion" | "distrito" | "lat">): string {
  const d = [p.direccion, p.distrito].filter(Boolean).join(", ");
  return d || (p.lat !== null ? "Solo la ubicación (sin dirección escrita)" : "Sin dirección");
}

/**
 * La línea de dirección de la ficha con un centro de compra principal: manda el centro (su dirección, o "solo la
 * ubicación"), dice que es el centro, "Cómo llegar" va a su punto exacto si tiene coordenadas, y el domicilio fiscal de
 * SUNAT queda aparte. Sin centro principal, la de siempre (operación > fiscal).
 */
export function direccionConCentro(d: DireccionUi, centro: CompanyPlace | null, sunat: { direccion: string | null; fecha: string } | null | undefined): DireccionUi {
  if (!centro) return d;
  const mapa = lugarMapa(centro);
  const fiscal = sunat?.direccion && sunat.direccion !== centro.direccion ? { texto: sunat.direccion, segun: `Según SUNAT al ${fechaSunat(sunat.fecha)}`, url: mapsUrl(`${sunat.direccion}, Perú`) } : null;
  return {
    ...d,
    texto: lugarDireccion(centro),
    fuente: "operacion",
    nota: `Centro de compra principal (${lugarTitulo(centro)})`,
    mapa: mapa ? { url: mapa.url, aproximada: false } : d.mapa,
    fiscal,
    sinDireccion: null,
  };
}

export const ORIGEN_LUGAR: Record<CompanyPlace["origen"], string> = {
  fiscal: "domicilio fiscal de SUNAT",
  anexo: "local anexo de SUNAT",
  escrito: "escrito a mano",
  ubicacion: "con «Estoy aquí»",
  whatsapp: "ubicación enviada por WhatsApp",
  operacion: "la dirección de operación de antes",
  voz: "nota de voz",
};

export type LugarForm =
  | {
      ok: true;
      data: { tipo: PlaceTipo; nombre: string | null; direccion: string | null; distrito: string | null; referencia: string | null; unidades: number | null; lat: number | null; lng: number | null; esCentro: boolean };
    }
  | { ok: false; error: string };

/** Lee el formulario de lugar (agregar o editar). lat/lng vienen de "Estoy aquí" (vacías si no se tomó o se negó). */
export function parseLugarForm(f: FormAll): LugarForm {
  const tipoRaw = text(f, "tipo", 20);
  const tipo = (TIPOS_LUGAR as readonly string[]).includes(tipoRaw) ? (tipoRaw as PlaceTipo) : null;
  if (!tipo) return { ok: false, error: "Elige qué es el lugar (oficina, patio, taller…)." };
  const unidadesRaw = text(f, "unidades", 10);
  const unidades = unidadesRaw ? num(unidadesRaw) : null;
  if (unidadesRaw && (unidades === null || unidades < 0 || unidades > 100_000)) return { ok: false, error: "Las unidades tienen que ser un número." };
  const lat = num(text(f, "lat", 30));
  const lng = num(text(f, "lng", 30));
  const conUbicacion = lat !== null && lng !== null;
  if (conUbicacion && !(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return { ok: false, error: "La ubicación no es válida." };
  const direccion = text(f, "direccion", 200) || null;
  const distrito = text(f, "distrito", 80) || null;
  if (!direccion && !distrito && !conUbicacion) return { ok: false, error: "Escribe la dirección o el distrito, o usa «Estoy aquí»." };
  return {
    ok: true,
    data: {
      tipo,
      nombre: text(f, "nombre", 80) || null,
      direccion,
      distrito,
      referencia: text(f, "referencia", 200) || null,
      unidades: unidades === null ? null : Math.round(unidades),
      lat: conUbicacion ? lat : null,
      lng: conUbicacion ? lng : null,
      esCentro: text(f, "esCentro", 3) === "1",
    },
  };
}

// ── "Estoy aquí": ver ./geo.ts (lo importa el componente de cliente, sin arrastrar el resto) ──

export { GEO_EXPLICACION, geoResultado, type GeoEstado, type GeoIntento } from "./geo";

// ── personas ──

export const PAPEL_ORDEN: readonly PapelCompra[] = PAPELES_COMPRA;

/**
 * A quién llamar o escribir de la empresa: el decisor principal con teléfono; si no, quien decide, luego quien compra,
 * luego el primero con teléfono. null si nadie tiene teléfono.
 */
export function contactoPrincipal(personas: Contact[]): { persona: Contact; motivo: string; tel: string; wa: string | null } | null {
  const conTel = personas.filter((p) => phoneLinks(p.telefono));
  const pick =
    conTel.find((p) => p.decisorPrincipal) ? { p: conTel.find((p) => p.decisorPrincipal)!, motivo: "decisor principal" } :
    conTel.find((p) => p.papeles?.includes("decide")) ? { p: conTel.find((p) => p.papeles?.includes("decide"))!, motivo: "decide la compra" } :
    conTel.find((p) => p.papeles?.includes("compra")) ? { p: conTel.find((p) => p.papeles?.includes("compra"))!, motivo: "compra" } :
    conTel[0] ? { p: conTel[0], motivo: "contacto" } : null;
  if (!pick) return null;
  const links = phoneLinks(pick.p.telefono)!;
  return { persona: pick.p, motivo: pick.motivo, tel: links.tel, wa: links.wa };
}

export type PersonaForm =
  | { ok: true; data: { nombre: string; cargo: string | null; telefono: string | null; email: string | null; notas: string | null; lugarId: number | null; papeles: PapelCompra[]; decisorPrincipal: boolean } }
  | { ok: false; error: string };

/** Formulario de persona: los datos del contacto de siempre, más lugar, papeles (varios) y decisor principal. */
export function parsePersonaForm(f: FormAll): PersonaForm {
  const nombre = text(f, "nombre", 120);
  if (!nombre) return { ok: false, error: "La persona necesita un nombre." };
  const telefonoRaw = text(f, "telefono", 40);
  const telefono = telefonoRaw.replace(/[^\d+]/g, "");
  if (telefonoRaw && telefono.replace(/\D/g, "").length < 6) return { ok: false, error: "Celular inválido." };
  const email = text(f, "email", 160).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: "Correo inválido." };
  const lugar = Number.parseInt(text(f, "lugarId", 12), 10);
  const papeles = PAPEL_ORDEN.filter((p) => all(f, "papel").includes(p));
  return {
    ok: true,
    data: {
      nombre,
      cargo: text(f, "cargo", 120) || null,
      telefono: telefono || null,
      email: email || null,
      notas: text(f, "notas", 500) || null,
      lugarId: Number.isSafeInteger(lugar) && lugar > 0 ? lugar : null,
      papeles,
      decisorPrincipal: text(f, "decisor", 3) === "1",
    },
  };
}

/** Eventos de la actividad que hablan de lugares, personas o del sondeo (centro/service.ts y los contactos de antes). */
const EVENTOS_CENTRO = new Set(["lugar", "centro", "persona", "decisor", "visita_lugar", "sondeo"]);

/**
 * ¿Esta nota de la actividad revela lugares, personas o sondeo? La ficha las oculta a quien no puede ver el centro de
 * compra (empresa de otro vendedor), igual que los bloques.
 */
export function esActividadDelCentro(a: { texto: string; data?: Record<string, unknown> | null }): boolean {
  const ev = (a.data as { evento?: unknown } | null | undefined)?.evento;
  if (typeof ev === "string" && EVENTOS_CENTRO.has(ev)) return true;
  return /^(Nuevo contacto|Contacto eliminado|Persona|Lugar|Decisor principal):/.test(a.texto);
}

// ── sondeo ──

export const ORIGEN_RESPUESTA: Record<SondeoOrigen, string> = { portal: "en el portal", voz: "por voz", bot: "por WhatsApp", sistema: "confirmado de lo que sabía el sistema" };

export const TIPO_PREGUNTA_LABEL: Record<SondeoTipo, string> = {
  texto: "Texto corto",
  numero: "Número",
  si_no: "Sí / no",
  opcion: "Una opción",
  opciones: "Varias opciones",
  medida: "Medida de llanta",
  marca: "Marca",
};

export const JUEGO_LABEL: Record<SondeoJuego, string> = { principal: "Sondeo principal (flotas)", revendedor: "Revendedores", oficina: "Guion para la oficina" };

/** Filas de medida del formulario (las ya respondidas y unas vacías para agregar). */
export const MEDIDA_FILAS = 4;

type ValorForm = { ok: true; valor: SondeoValor } | { ok: false; error: string };

/**
 * El valor de una respuesta desde el formulario de la ficha, según el tipo de la pregunta. Lo valida y normaliza después
 * validarValor (dentro de guardarRespuestas): aquí solo se arma.
 */
export function parseRespuestaForm(p: Pick<SondeoPregunta, "tipo" | "texto" | "detalle">, f: FormAll): ValorForm {
  const detalle = p.detalle ? text(f, "detalle", 300) || null : null;
  switch (p.tipo) {
    case "texto": {
      const t = text(f, "texto", 500);
      return t ? { ok: true, valor: { tipo: "texto", texto: t } } : { ok: false, error: `Escribe la respuesta de «${p.texto}».` };
    }
    case "numero": {
      const n = num(text(f, "numero", 20));
      if (n === null || n < 0) return { ok: false, error: `«${p.texto}»: escribe un número.` };
      const per = text(f, "periodo", 5);
      return { ok: true, valor: { tipo: "numero", numero: n, periodo: per === "mes" || per === "anio" ? per : null, detalle } };
    }
    case "si_no": {
      const v = text(f, "si", 3);
      if (v !== "1" && v !== "0") return { ok: false, error: `«${p.texto}»: elige sí o no.` };
      return { ok: true, valor: { tipo: "si_no", si: v === "1", detalle } };
    }
    case "opcion": {
      const o = text(f, "opcion", 80);
      return o ? { ok: true, valor: { tipo: "opcion", opcion: o, detalle } } : { ok: false, error: `«${p.texto}»: elige una opción.` };
    }
    case "opciones": {
      const ops = all(f, "opciones");
      return ops.length ? { ok: true, valor: { tipo: "opciones", opciones: ops, detalle } } : { ok: false, error: `«${p.texto}»: elige al menos una opción.` };
    }
    case "medida": {
      const medidas: { medida: string; unidades: number | null }[] = [];
      for (let i = 0; i < 20; i++) {
        const m = text(f, `medida_${i}`, 30);
        if (!m) continue;
        const u = num(text(f, `unidades_${i}`, 8));
        medidas.push({ medida: m, unidades: u !== null && u > 0 ? Math.round(u) : null });
      }
      return medidas.length ? { ok: true, valor: { tipo: "medida", medidas } } : { ok: false, error: `«${p.texto}»: escribe al menos una medida.` };
    }
    case "marca": {
      const marcas = text(f, "marcas", 300)
        .split(/[,;/]|\s+y\s+/i)
        .map((m) => m.trim())
        .filter(Boolean);
      return marcas.length ? { ok: true, valor: { tipo: "marca", marcas } } : { ok: false, error: `«${p.texto}»: escribe al menos una marca.` };
    }
  }
}

export type PreguntaForm =
  | { ok: true; data: { juego: SondeoJuego; texto: string; ayuda: string | null; tipo: SondeoTipo; opciones: string[]; unidad: string | null; detalle: string | null; esClave: boolean } }
  | { ok: false; error: string };

/** Formulario del editor de preguntas (agregar o editar). Opciones: una por línea (o separadas por coma). */
export function parsePreguntaForm(f: FormAll): PreguntaForm {
  const juegoRaw = text(f, "juego", 20);
  const juego = (JUEGOS_SONDEO as readonly string[]).includes(juegoRaw) ? (juegoRaw as SondeoJuego) : null;
  if (!juego) return { ok: false, error: "Elige a qué sondeo va la pregunta." };
  const texto = text(f, "texto", 200);
  if (!texto) return { ok: false, error: "Escribe la pregunta." };
  const tipoRaw = text(f, "tipo", 20);
  const tipo = (TIPOS_PREGUNTA as readonly string[]).includes(tipoRaw) ? (tipoRaw as SondeoTipo) : null;
  if (!tipo) return { ok: false, error: "Elige el tipo de respuesta." };
  const rawOps = f.get("opciones");
  const opciones = [
    ...new Set(
      (typeof rawOps === "string" ? rawOps : "")
        .split(/\r?\n|,/)
        .map((o) => o.trim().replace(/\s+/g, " ").slice(0, 80))
        .filter(Boolean),
    ),
  ];
  if ((tipo === "opcion" || tipo === "opciones") && opciones.length < 2) return { ok: false, error: "Escribe al menos dos opciones (una por línea)." };
  return {
    ok: true,
    data: {
      juego,
      texto,
      ayuda: text(f, "ayuda", 300) || null,
      tipo,
      opciones: tipo === "opcion" || tipo === "opciones" ? opciones.slice(0, 20) : [],
      unidad: tipo === "numero" ? text(f, "unidad", 40) || null : null,
      detalle: text(f, "detalle", 200) || null,
      esClave: text(f, "esClave", 3) === "1",
    },
  };
}
