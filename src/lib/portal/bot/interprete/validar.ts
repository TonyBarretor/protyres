/**
 * Corrida T (parte C) — validación de lo que devuelve el modelo, contra el catálogo (catalogo.ts → router.ts) y los datos
 * reales. Lo que no valida se descarta (nunca se "arregla"):
 *
 *  - el comando existe en el catálogo y el usuario puede usarlo (rol);
 *  - la empresa existe en el padrón (una sola; si hay varias parecidas, se pregunta con botones); la última empresa
 *    mencionada (contexto corto) cuenta como nombrada;
 *  - la fecha se lee con los mismos parsers del bot y no es pasada; la medida es una medida de llanta;
 *  - ningún número que no haya dicho el vendedor: todo dígito de los argumentos (fecha, medida, número de OC, celular)
 *    tiene que estar en su mensaje (también dicho en palabras: "a las diez"). El modelo no redacta datos;
 *  - el texto libre (un contacto, una llanta) sale de lo que escribió: al menos 70 % de sus palabras están en el mensaje;
 *  - el texto armado pasa por parsePortalCommand y sale ESE comando.
 */
import { fold } from "../../../tyre/brands";
import { findTyreSizes } from "../../../tyre/spec";
import type { Company, PortalStore, PortalUser } from "../../store/types";
import { normalizeSpoken } from "../../voice/dictation";
import { fechaPasada, findFecha, parseAgendar } from "../agenda-text";
import { companyKey, findCompanies } from "../companies";
import { parseSpanishDateTime } from "../dates";
import { parsePortalCommand, type ParsedPortalCommand } from "../router";
import { CANALES, catalogEntry, TIPOS_CLIENTE, type ArgsValidos, type CatalogEntry } from "./catalogo";

/** Un comando tal como lo propone el modelo (campos nulos = no dichos). */
export interface ComandoModelo {
  nombre: string;
  empresa?: string | null;
  fecha?: string | null;
  medida?: string | null;
  texto?: string | null;
  canal?: string | null;
  tipo_cliente?: string | null;
}

export interface ComandoValido {
  entry: CatalogEntry;
  args: ArgsValidos;
  /** Texto del comando (lo que entiende el router). */
  texto: string;
  parsed: ParsedPortalCommand;
}

export type Validacion = { ok: true; comando: ComandoValido } | { ok: false; motivo: string; empresas?: Company[]; base?: ComandoModelo };

export interface ValidarCtx {
  store: PortalStore;
  user: PortalUser;
  now: Date;
  /** El mensaje del vendedor (para los números y el texto libre). */
  original: string;
  ultimaEmpresa: { id: number; razonSocial: string } | null;
}

const DIGITS = /\d+/g;

/** Números que dijo el vendedor (escritos o en palabras: "diez" -> 10). */
export function saidNumbers(text: string): Set<string> {
  const out = new Set<string>();
  for (const t of [text, safeNormalize(text)]) for (const m of t.match(DIGITS) ?? []) out.add(m.replace(/^0+(?=\d)/, ""));
  return out;
}

function safeNormalize(text: string): string {
  try {
    return normalizeSpoken(text);
  } catch {
    return text;
  }
}

/** Todo número de `value` lo dijo el vendedor. */
export function numbersSaid(value: string, said: Set<string>): boolean {
  return (value.match(DIGITS) ?? []).every((d) => said.has(d.replace(/^0+(?=\d)/, "")));
}

const WORD = /[a-zñ0-9]+/g;

/** Al menos `min` de las palabras de `value` (de 3 o más letras) están en el mensaje. */
export function wordsSaid(value: string, original: string, min = 0.7): boolean {
  const have = new Set(fold(original).match(WORD) ?? []);
  const want = (fold(value).match(WORD) ?? []).filter((w) => w.length >= 3 && !/^\d+$/.test(w));
  if (!want.length) return true;
  return want.filter((w) => have.has(w)).length / want.length >= min;
}

const clean = (s: string | null | undefined) => (typeof s === "string" ? s.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim() : "");

/** La empresa nombrada: la última mencionada si coincide; si no, el padrón (las del vendedor primero). */
async function resolverEmpresa(v: ValidarCtx, q: string): Promise<{ ok: true; company: Company } | { ok: false; motivo: string; empresas?: Company[] }> {
  const query = q.slice(0, 120);
  const ult = v.ultimaEmpresa;
  const key = companyKey(query);
  const ultKey = ult ? companyKey(ult.razonSocial) : "";
  if (ult && (ultKey === key || (key.length >= 4 && ultKey.includes(key)) || /^(?:su|esa|esa\s+empresa|la\s+misma|ella|el)$/i.test(query.trim()))) {
    const c = await v.store.getCompany(ult.id);
    if (c) return { ok: true, company: c };
  }
  const r = await findCompanies(v.store, query, 3, { ownerUserId: v.user.id });
  if (!r.rows.length) return { ok: false, motivo: `empresa no encontrada: ${query}` };
  if (r.rows.length === 1) return { ok: true, company: r.rows[0] };
  return { ok: false, motivo: `varias empresas para «${query}»`, empresas: r.rows.slice(0, 3) };
}

/** Valida un comando del modelo; con `empresa` ya elegida (aclaración entre empresas), no la vuelve a buscar. */
export async function validarComando(v: ValidarCtx, m: ComandoModelo, opts: { empresa?: Company } = {}): Promise<Validacion> {
  const entry = catalogEntry(clean(m.nombre));
  if (!entry) return { ok: false, motivo: `comando fuera del catálogo: ${clean(m.nombre)}` };
  if (entry.puede && !entry.puede(v.user)) return { ok: false, motivo: `comando no permitido para el rol: ${entry.name}` };
  const said = saidNumbers(v.original);
  const args: ArgsValidos = {};
  const uses = new Set([...entry.requiere, ...(entry.opcionales ?? [])]);

  if (uses.has("empresa")) {
    const q = clean(m.empresa);
    if (opts.empresa) args.empresa = opts.empresa;
    else if (q) {
      if (!numbersSaid(q, said)) return { ok: false, motivo: "empresa con números que no dijo" };
      const r = await resolverEmpresa(v, q);
      if (!r.ok) return { ...r, base: m };
      args.empresa = r.company;
    }
  }
  if (uses.has("fecha")) {
    const f = clean(m.fecha);
    if (f) {
      if (!numbersSaid(f, said)) return { ok: false, motivo: `fecha con números que no dijo: ${f}` };
      const hit = findFecha(f, v.now)?.fecha ?? null;
      const dt = parseSpanishDateTime(f, v.now);
      if (!hit && !dt) return { ok: false, motivo: `fecha no válida: ${f}` };
      if (hit && fechaPasada(hit, v.now)) return { ok: false, motivo: `fecha pasada: ${f}` };
      args.fecha = f.slice(0, 60);
    }
  }
  if (uses.has("medida")) {
    const md = clean(m.medida);
    if (md) {
      if (!numbersSaid(md, said)) return { ok: false, motivo: `medida que no dijo: ${md}` };
      const sizes = findTyreSizes(md);
      // en match, un código de producto (P0433) o un modelo ("flama 66") también vale
      if (!sizes.length && entry.name !== "match") return { ok: false, motivo: `medida no válida: ${md}` };
      if (!sizes.length && !wordsSaid(md, v.original)) return { ok: false, motivo: `producto que no dijo: ${md}` };
      args.medida = sizes[0] ? sizes[0].raw.trim() || md : md.slice(0, 40);
    }
  }
  if (uses.has("texto")) {
    const t = clean(m.texto);
    if (t) {
      if (!numbersSaid(t, said)) return { ok: false, motivo: "texto con números que no dijo" };
      // el sector se dice con otras palabras ("es minera" -> minería): corto y sin números; el resto, de su mensaje
      if (entry.name === "sector") {
        if (t.split(" ").length > 3 || /\d/.test(t)) return { ok: false, motivo: `sector no válido: ${t}` };
      } else if (!wordsSaid(t, v.original)) return { ok: false, motivo: `texto que no dijo: ${t}` };
      args.texto = t.slice(0, 200);
    }
  }
  if (uses.has("canal")) {
    const c = clean(m.canal).toLowerCase();
    if ((CANALES as readonly string[]).includes(c)) args.canal = c as ArgsValidos["canal"];
  }
  if (uses.has("tipoCliente")) {
    const t = clean(m.tipo_cliente).toLowerCase();
    if ((TIPOS_CLIENTE as readonly string[]).includes(t)) args.tipoCliente = t as ArgsValidos["tipoCliente"];
  }
  for (const r of entry.requiere) if (args[r] === undefined) return { ok: false, motivo: `falta ${r} para ${entry.name}` };

  const texto = entry.armar(args).replace(/\s+/g, " ").trim();
  const parsed = parsePortalCommand(texto);
  if (!parsed || parsed.name !== entry.name) return { ok: false, motivo: `el comando armado no es ${entry.name}: ${texto}` };
  if (entry.name === "agendar") {
    const a = parseAgendar(texto, v.now);
    if (!a || !a.fecha || fechaPasada(a.fecha, v.now)) return { ok: false, motivo: `agendar sin fecha válida: ${texto}` };
  }
  return { ok: true, comando: { entry, args, texto, parsed } };
}

/** La respuesta al paso en curso: corta, una línea, sin números que no dijo. null = no vale. */
export function validarRespuesta(respuesta: string | null | undefined, original: string): string | null {
  const r = clean(respuesta);
  if (!r || r.length > 300) return null;
  if (!numbersSaid(r, saidNumbers(original))) return null;
  return r;
}
