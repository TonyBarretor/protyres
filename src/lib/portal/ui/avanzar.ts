/**
 * Corrida P — Hoy: "Te falta para avanzar" y el guion para la oficina.
 *
 * Te falta para avanzar: las empresas del vendedor (dueño) de los tipos a los que se aplica el paso 1 (Flota y Sin
 * clasificar), ordenadas por lo que les falta, en el orden de la venta: primero las que no tienen ubicado el centro de
 * compra, luego las que no tienen decisor identificado, luego las que no completaron las preguntas clave del sondeo;
 * dentro de cada grupo, las de mayor atractivo primero. Cada una con su siguiente acción y el enlace al bloque de la
 * ficha que corresponde. Consultas: la página de empresas del vendedor (tope 500), el resumen del paso 1 y las respuestas
 * del sondeo de esas empresas (una consulta cada uno; nada por fila).
 *
 * Guion para la oficina: una empresa "Sin ubicar" con visita agendada (cita programada) muestra en su tarjeta de Hoy las
 * preguntas del juego "oficina" (las edita el supervisor en /portal/sondeo/preguntas).
 */
import { avanceDe, type AvanceInfo } from "../centro/avance";
import { ensureSondeoPreguntas, juegoDe, sondeoEstado } from "../sondeo/estado";
import { tipoFiltro } from "../match/tipo";
import type { Appointment, PortalStore, PortalUser, SondeoPregunta, SondeoRespuesta } from "../store/types";

/** Bloques de la ficha a los que lleva cada acción (ids de las secciones de la ficha). */
export const FICHA_ANCLAS = { lugares: "lugares", personas: "personas", sondeo: "sondeo" } as const;

export type FaltaPaso = "ubicar_centro" | "identificar_decisor" | "claves_sondeo";

export interface FaltaItem {
  companyId: number;
  razonSocial: string;
  avance: AvanceInfo;
  /** Lo que le falta, en el orden de la venta. */
  faltan: FaltaPaso[];
  /** Preguntas clave del sondeo sin responder. */
  clavesFaltan: number;
  /** La siguiente acción y a dónde lleva. */
  siguiente: { texto: string; href: string };
}

export interface TeFalta {
  items: FaltaItem[];
  /** Empresas del vendedor a las que les falta algo (todas, no solo las mostradas). */
  total: number;
  /** Empresas del vendedor revisadas (Flota y Sin clasificar). */
  revisadas: number;
}

const ORDEN: Record<FaltaPaso, number> = { ubicar_centro: 0, identificar_decisor: 1, claves_sondeo: 2 };

function siguiente(companyId: number, paso: FaltaPaso, faltanClave: SondeoPregunta[]): { texto: string; href: string } {
  const ficha = `/portal/empresas/${companyId}`;
  if (paso === "ubicar_centro") return { texto: "Ubica el centro de compra: dónde están las unidades y las llantas", href: `${ficha}#${FICHA_ANCLAS.lugares}` };
  if (paso === "identificar_decisor") return { texto: "Identifica quién decide la compra", href: `${ficha}#${FICHA_ANCLAS.personas}` };
  const n = faltanClave.length;
  const texto = n === 1 ? `Completa el sondeo: falta «${faltanClave[0].texto}»` : `Completa el sondeo: faltan ${n} preguntas clave`;
  return { texto, href: `${ficha}#${FICHA_ANCLAS.sondeo}` };
}

/** "Te falta para avanzar" del vendedor (`limit`: cuántas se muestran). */
export async function teFaltaParaAvanzar(store: PortalStore, user: Pick<PortalUser, "id">, opts: { limit?: number } = {}): Promise<TeFalta> {
  const { rows } = await store.searchCompanies({ ownerUserId: user.id, orderBy: "atractivo", pageSize: 500, tipoCliente: tipoFiltro(undefined) });
  if (!rows.length) return { items: [], total: 0, revisadas: 0 };
  const ids = rows.map((r) => r.id);
  const [resumen, respuestas, preguntas] = await Promise.all([store.centroResumen(ids).catch(() => []), store.listSondeoRespuestasFor(ids).catch(() => [] as SondeoRespuesta[]), ensureSondeoPreguntas(store)]);
  const byResumen = new Map(resumen.map((r) => [r.companyId, r]));
  const byRespuestas = new Map<number, SondeoRespuesta[]>();
  for (const r of respuestas) {
    const list = byRespuestas.get(r.companyId);
    if (list) list.push(r);
    else byRespuestas.set(r.companyId, [r]);
  }
  const out: (FaltaItem & { i: number })[] = [];
  rows.forEach((c, i) => {
    const avance = avanceDe(byResumen.get(c.id));
    const estado = sondeoEstado(preguntas, byRespuestas.get(c.id) ?? [], juegoDe(c.tipoCliente));
    const faltan: FaltaPaso[] = [...avance.faltan];
    if (estado.claves && !estado.clavesCompletas) faltan.push("claves_sondeo");
    if (!faltan.length) return;
    out.push({ i, companyId: c.id, razonSocial: c.razonSocial, avance, faltan, clavesFaltan: estado.faltanClave.length, siguiente: siguiente(c.id, faltan[0], estado.faltanClave) });
  });
  out.sort((a, b) => ORDEN[a.faltan[0]] - ORDEN[b.faltan[0]] || a.i - b.i);
  return { items: out.slice(0, Math.max(0, opts.limit ?? 8)).map(({ i: _i, ...x }) => x), total: out.length, revisadas: rows.length };
}

/** El texto de lo que falta, en una línea ("Falta: centro de compra, decisor y 2 claves del sondeo"). */
export function faltaTexto(it: Pick<FaltaItem, "faltan" | "clavesFaltan">): string {
  const parts = it.faltan.map((f) => (f === "ubicar_centro" ? "centro de compra" : f === "identificar_decisor" ? "decisor" : it.clavesFaltan === 1 ? "1 clave del sondeo" : `${it.clavesFaltan} claves del sondeo`));
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} y ${parts.at(-1)}` : parts[0];
  return `Falta: ${list}`;
}

/**
 * Guion para la oficina: empresas "Sin ubicar" con una cita programada en la ventana de Hoy -> las preguntas activas del
 * juego "oficina", en su orden. Una consulta del resumen del paso 1 para todas las citas. Vacío si no hay ninguna.
 */
export async function guionOficina(
  store: PortalStore,
  citas: Pick<Appointment, "companyId" | "estado">[],
  /** El avance ya leído por la pantalla (si no, se lee aquí en una consulta). */
  avance?: Map<number, AvanceInfo>,
): Promise<{ porEmpresa: Set<number>; preguntas: SondeoPregunta[] }> {
  const ids = [...new Set(citas.filter((c) => c.estado === "programada").map((c) => c.companyId))];
  if (!ids.length) return { porEmpresa: new Set(), preguntas: [] };
  const av = avance ?? new Map((await store.centroResumen(ids).catch(() => [])).map((r) => [r.companyId, avanceDe(r)]));
  const sinUbicar = ids.filter((id) => (av.get(id) ?? avanceDe(null)).avance === "sin_ubicar");
  if (!sinUbicar.length) return { porEmpresa: new Set(), preguntas: [] };
  // corrida R: las preguntas de oficina salen de la misma lectura que las siembra (antes, una segunda consulta en serie);
  // ensureSondeoPreguntas las trae todas en el orden del store (juego, orden, id)
  const preguntas = (await ensureSondeoPreguntas(store)).filter((p) => p.juego === "oficina" && p.activa);
  return { porEmpresa: preguntas.length ? new Set(sinUbicar) : new Set(), preguntas };
}
