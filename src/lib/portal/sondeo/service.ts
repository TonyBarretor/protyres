/**
 * Corrida P — paso 2 (sondeo): cargar el sondeo de una empresa (siembra las preguntas la primera vez), guardar respuestas
 * (permiso, validación, sin repetir lo que ya está igual; historial: nunca pisa) y el aviso de una línea al cotizar o
 * registrar una orden sin decisor o sin las preguntas clave.
 */
import { avanceDe } from "../centro/avance";
import { canEditCentro, canSeeCentro } from "../centro/permisos";
import type { Company, PortalStore, PortalUser, SondeoJuego, SondeoOrigen, SondeoPregunta, SondeoRespuesta, SondeoValor } from "../store/types";
import { loadSondeoConfig, type SondeoConfig } from "./config";
import { CLAVES, ensureSondeoPreguntas, juegoDe, sondeoConfirmado, sondeoEstado, type SondeoConfirmado, type SondeoEstado } from "./estado";
import { validarValor } from "./valor";

type User = Pick<PortalUser, "id" | "rol" | "activo">;

export interface SondeoView {
  company: Company;
  juego: SondeoJuego;
  preguntas: SondeoPregunta[];
  respuestas: SondeoRespuesta[];
  estado: SondeoEstado;
  confirmado: SondeoConfirmado;
}

/**
 * Sondeo de una empresa con el juego que le toca (`juego` explícito, o según su tipo confirmado: revendedor usa el suyo).
 * null si el usuario no puede verlo.
 */
export async function cargarSondeo(store: PortalStore, user: User, companyId: number, opts: { juego?: SondeoJuego } = {}): Promise<SondeoView | null> {
  const company = await store.getCompany(companyId);
  if (!company || !canSeeCentro(user, company)) return null;
  // corrida R: preguntas y respuestas a la vez
  const [preguntas, respuestas] = await Promise.all([ensureSondeoPreguntas(store), store.listSondeoRespuestas(companyId)]);
  const juego = opts.juego ?? juegoDe(company.tipoCliente);
  return { company, juego, preguntas, respuestas, estado: sondeoEstado(preguntas, respuestas, juego), confirmado: sondeoConfirmado(preguntas, respuestas) };
}

export interface RespuestaNueva {
  /** Por id o por clave (dentro de `juego`, por defecto el de la empresa). */
  preguntaId?: number;
  clave?: string;
  valor: SondeoValor;
}

export interface GuardarResult {
  ok: true;
  guardadas: SondeoRespuesta[];
  /** Iguales a la vigente: no se guardaron otra vez. */
  sinCambio: number;
  /** Cambiaron medidas o volumen: Match Venta debe recalcularse (el llamador lo hace con su stock). */
  cambioMatch: boolean;
}

export async function guardarRespuestas(
  store: PortalStore,
  user: User,
  companyId: number,
  nuevas: RespuestaNueva[],
  origen: SondeoOrigen,
  opts: { juego?: SondeoJuego; at?: Date } = {},
): Promise<GuardarResult | { ok: false; error: string }> {
  const company = await store.getCompany(companyId);
  if (!company) return { ok: false, error: "No encuentro esa empresa." };
  if (!canEditCentro(user, company)) return { ok: false, error: "Esa empresa es de otro vendedor: no puedes responder su sondeo." };
  const preguntas = await ensureSondeoPreguntas(store);
  const juego = opts.juego ?? juegoDe(company.tipoCliente);
  const vigentes = new Map((await store.listSondeoRespuestas(companyId)).map((r) => [r.preguntaId, r]));
  const rows: { preguntaId: number; valor: SondeoValor }[] = [];
  let sinCambio = 0;
  for (const n of nuevas) {
    const p = n.preguntaId ? preguntas.find((q) => q.id === n.preguntaId) : preguntas.find((q) => q.clave === n.clave && q.juego === juego) ?? preguntas.find((q) => q.clave === n.clave);
    if (!p) return { ok: false, error: "No encuentro esa pregunta del sondeo." };
    const v = validarValor(p, n.valor);
    if (!v.ok) return v;
    if (JSON.stringify(vigentes.get(p.id)?.valor ?? null) === JSON.stringify(v.valor)) {
      sinCambio++;
      continue;
    }
    rows.push({ preguntaId: p.id, valor: v.valor });
  }
  const guardadas = await store.addSondeoRespuestas(rows.map((r) => ({ ...r, companyId, origen, userId: user.id, createdAt: opts.at })));
  const matchClaves = new Set<string>([CLAVES.medidas, CLAVES.volumen, CLAVES.volumenMes]);
  const cambioMatch = guardadas.some((g) => matchClaves.has(preguntas.find((q) => q.id === g.preguntaId)?.clave ?? ""));
  return { ok: true, guardadas, sinCambio, cambioMatch };
}

/** Texto del aviso (puro): sin decisor y/o con preguntas clave sin responder. null: nada que avisar (o no aplica al tipo). */
export function avisoCotizarTexto(
  x: { tipoCliente: Company["tipoCliente"]; decisor: boolean; faltanClave: Pick<SondeoPregunta, "texto">[] },
  opts: { cfg?: SondeoConfig; accion?: "cotizar" | "registrar la orden" } = {},
): string | null {
  const cfg = opts.cfg ?? loadSondeoConfig();
  if (x.tipoCliente && !cfg.tipoCliente.porDefecto.includes(x.tipoCliente)) return null;
  const faltas: string[] = [];
  if (cfg.avisos.cotizarSinDecisor && !x.decisor) faltas.push("sin saber quién decide");
  const n = x.faltanClave.length;
  if (cfg.avisos.cotizarSinClaves && n) faltas.push(n === 1 ? `sin «${x.faltanClave[0].texto}» del sondeo` : `sin ${n} preguntas clave del sondeo`);
  return faltas.length ? `Ojo: vas a ${opts.accion ?? "cotizar"} ${faltas.join(" y ")}.` : null;
}

/**
 * Aviso de una línea al cotizar o registrar una orden (no bloquea): sin decisor identificado y/o sin las preguntas clave.
 * Solo para los tipos por defecto (flota, sin clasificar; el sondeo no aplica igual a los demás). null: nada que avisar.
 */
export async function avisoCotizar(store: PortalStore, companyId: number, opts: { cfg?: SondeoConfig; accion?: "cotizar" | "registrar la orden" } = {}): Promise<string | null> {
  const cfg = opts.cfg ?? loadSondeoConfig();
  if (!cfg.avisos.cotizarSinDecisor && !cfg.avisos.cotizarSinClaves) return null;
  const company = await store.getCompany(companyId);
  if (!company) return null;
  const [resumen, preguntas, respuestas] = await Promise.all([store.centroResumen([companyId]), ensureSondeoPreguntas(store), store.listSondeoRespuestas(companyId)]);
  const estado = sondeoEstado(preguntas, respuestas, juegoDe(company.tipoCliente));
  return avisoCotizarTexto({ tipoCliente: company.tipoCliente ?? null, decisor: avanceDe(resumen[0]).decisorIdentificado, faltanClave: estado.faltanClave }, { ...opts, cfg });
}

/** Preguntas clave sin responder de varias empresas (una consulta de respuestas), para avisar en listas. */
export async function faltanClavePorEmpresa(store: PortalStore, companies: Pick<Company, "id" | "tipoCliente">[]): Promise<Map<number, SondeoPregunta[]>> {
  if (!companies.length) return new Map();
  const [preguntas, respuestas] = await Promise.all([ensureSondeoPreguntas(store), store.listSondeoRespuestasFor(companies.map((c) => c.id))]);
  const by = new Map<number, SondeoRespuesta[]>();
  for (const r of respuestas) by.set(r.companyId, [...(by.get(r.companyId) ?? []), r]);
  return new Map(companies.map((c) => [c.id, sondeoEstado(preguntas, by.get(c.id) ?? [], juegoDe(c.tipoCliente)).faltanClave]));
}
