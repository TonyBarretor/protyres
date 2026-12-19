/**
 * Corrida K, punto 6 — avance de Match Venta por producto prioritario:
 *  - disponible (Lima − reserva), pedido (descontado por pedidos: contador de stock), restante (disponible − pedido);
 *  - cotizado: neumáticos de ese producto en cotizaciones desde que se marcó como prioridad (mismo código, o misma
 *    medida + marca + modelo). Solo se cuenta lo que el cotizador ya guarda: el precio y el cotizador no cambian;
 *  - visitas agendadas desde Match Venta por ese producto, hechas (reportadas o cita realizada), con cotización (actividad
 *    de cotización u oportunidad con cotización después de agendar) y con pedido (orden de compra después de agendar).
 *  - Corrida M: contactos (llamar, WhatsApp, correo) agendados desde Match Venta por ese producto (next_actions con
 *    origen "match" y origen_ref = código; los siguientes pasos que se agendan al registrar el resultado heredan el origen):
 *    agendados (sin los reemplazados ni cancelados), hechos, efectivos (Contestó, Respondió), empresas contactadas y, de
 *    ellas, con cotización y con pedido después del primer contacto (por empresa, no por intento).
 */
import type { Quote, QuoteItem } from "../../quote/types";
import { fold } from "../../tyre/brands";
import type { MatchProduct, NextAction, PortalStore } from "../store/types";
import { agendaConfig } from "../agenda/settings";
import { productLabel, type MatchStockProduct } from "./stock";

export interface MatchProgressRow {
  code: string;
  etiqueta: string;
  disponible: number;
  cotizado: number;
  pedido: number;
  restante: number;
  visitas: { agendadas: number; hechas: number; conCotizacion: number; conPedido: number };
  /** Corrida M: llamadas, WhatsApp y correos agendados desde Match Venta por este producto. */
  contactos: { agendados: number; hechos: number; efectivos: number; empresas: number; conCotizacion: number; conPedido: number };
  prioridadDesde: Date | null;
}

const CONTACTO = new Set(["llamar", "whatsapp", "correo"]);

/** ¿El ítem de la cotización es este producto? Por código; si no trae, misma medida, marca y modelo (con sus números). */
export function quoteItemIs(it: Pick<QuoteItem, "code" | "size" | "brand" | "model">, p: Pick<MatchStockProduct, "code" | "size" | "brand" | "model">): boolean {
  if (it.code) return it.code.replace(/\s+/g, "").toUpperCase() === p.code;
  if (!it.size || it.size !== p.size) return false;
  if (fold(it.brand) !== fold(p.brand)) return false;
  const nums = (s: string) => (s.match(/\d+/g) ?? []).join(" ");
  const words = (s: string) => fold(s).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  if (nums(it.model) !== nums(p.model)) return false;
  const a = words(it.model);
  return words(p.model).every((w) => a.includes(w));
}

/** Neumáticos cotizados de cada producto desde su fecha de prioridad (cotizaciones no anuladas). */
export function quotedUnits(quotes: Quote[], products: (Pick<MatchStockProduct, "code" | "size" | "brand" | "model"> & { since: Date | null })[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const q of quotes) {
    if (q.status === "cancelled") continue;
    for (const p of products) {
      if (p.since && q.date < p.since.toISOString().slice(0, 10)) continue;
      const n = q.items.filter((it) => quoteItemIs(it, p)).reduce((a, it) => a + it.quantity, 0);
      if (n) out.set(p.code, (out.get(p.code) ?? 0) + n);
    }
  }
  return out;
}

export async function matchProgress(store: PortalStore, opts: { stock: MatchStockProduct[]; quotes?: Quote[]; efectivos?: string[]; products?: MatchProduct[] }): Promise<MatchProgressRow[]> {
  // corrida R: productos, visitas y (corrida M) contactos de Match a la vez; después, actividades, pedidos y citas
  // de todas las empresas visitadas o contactadas, una consulta cada uno y a la vez (antes, tres vueltas en serie por empresa)
  // corrida U: los productos que ya leyó quien llama (loadMatchProgress) no se vuelven a leer
  const [products, visits, matchActions] = await Promise.all([
    opts.products ?? store.listMatchProducts(),
    store.listMatchVisits({}),
    store.listNextActions({ origen: "match" }).catch(() => [] as NextAction[]),
  ]);
  const efectivos = opts.efectivos ?? agendaConfig().efectivos;
  const contactos = matchActions.filter((a) => CONTACTO.has(a.tipo) && a.origenRef && a.companyId !== null && a.estado !== "reemplazada" && a.estado !== "cancelada");
  const on = products.filter((p) => p.prioridad || p.sinStockAt);
  const byCode = new Map(opts.stock.map((s) => [s.code, s]));
  const items = on.filter((p) => byCode.has(p.code)).map((p) => ({ ...byCode.get(p.code)!, since: p.prioridadAt }));
  const quoted = quotedUnits(opts.quotes ?? [], items);
  const companies = [...new Set([...visits.map((v) => v.companyId), ...contactos.map((a) => a.companyId!)])];
  const [actList, orderList, apptList] = await Promise.all([
    store.listActivities({ companyIds: companies }),
    store.listPurchaseOrders({ companyIds: companies }),
    store.listAppointments({ companyIds: companies }),
  ]);
  const acts = new Map<number, { tipo: string; at: Date }[]>();
  for (const a of actList) acts.set(a.companyId, [...(acts.get(a.companyId) ?? []), { tipo: String(a.tipo), at: a.occurredAt }]);
  const orders = new Map<number, Date[]>();
  for (const o of orderList) orders.set(o.companyId, [...(orders.get(o.companyId) ?? []), o.createdAt]);
  const appts = new Map<number, string>();
  for (const a of apptList) appts.set(a.id, String(a.estado));

  return items.map((p) => {
    const vs = visits.filter((v) => v.productCode === p.code);
    const after = (v: (typeof vs)[number], pred: (x: { tipo: string; at: Date }) => boolean) => (acts.get(v.companyId) ?? []).some((a) => a.at >= v.createdAt && pred(a));
    const disponible = Math.max(0, p.lima - p.reserved);
    const cs = contactos.filter((a) => a.origenRef?.replace(/\s+/g, "").toUpperCase() === p.code);
    // primer contacto por empresa: lo de después cuenta como resultado
    const primero = new Map<number, Date>();
    for (const a of cs) if (!primero.has(a.companyId!) || a.createdAt < primero.get(a.companyId!)!) primero.set(a.companyId!, a.createdAt);
    const despues = (companyId: number, since: Date, pred: (x: { tipo: string; at: Date }) => boolean) => (acts.get(companyId) ?? []).some((a) => a.at >= since && pred(a));
    const empresas = [...primero.entries()];
    return {
      code: p.code,
      etiqueta: productLabel(p),
      disponible,
      cotizado: quoted.get(p.code) ?? 0,
      pedido: p.committed,
      restante: Math.max(0, disponible - p.committed),
      visitas: {
        agendadas: vs.length,
        hechas: vs.filter((v) => v.activityId !== null || appts.get(v.appointmentId) === "realizada").length,
        conCotizacion: vs.filter((v) => after(v, (a) => a.tipo.startsWith("cotizacion"))).length,
        conPedido: vs.filter((v) => after(v, (a) => a.tipo === "oc") || (orders.get(v.companyId) ?? []).some((d) => d >= v.createdAt)).length,
      },
      contactos: {
        agendados: cs.length,
        hechos: cs.filter((a) => a.estado === "hecha").length,
        efectivos: cs.filter((a) => a.estado === "hecha" && a.resultado !== null && efectivos.includes(a.resultado)).length,
        empresas: empresas.length,
        conCotizacion: empresas.filter(([id, d]) => despues(id, d, (a) => a.tipo.startsWith("cotizacion"))).length,
        conPedido: empresas.filter(([id, d]) => despues(id, d, (a) => a.tipo === "oc") || (orders.get(id) ?? []).some((x) => x >= d)).length,
      },
      prioridadDesde: p.since,
    };
  });
}

/** Texto para el bot (`avance match`): una línea por producto. */
export function progressText(rows: MatchProgressRow[]): string {
  if (!rows.length) return "No hay productos prioritarios con stock.";
  return [
    "*Avance Match Venta*",
    ...rows.map(
      (r) =>
        `• *${r.etiqueta}* (${r.code}): disponible ${r.disponible} · cotizado ${r.cotizado} · pedido ${r.pedido} · quedan ${r.restante}\n  Visitas: ${r.visitas.agendadas} agendadas · ${r.visitas.hechas} hechas · ${r.visitas.conCotizacion} con cotización · ${r.visitas.conPedido} con pedido` +
        (r.contactos?.agendados ? `\n  Contactos: ${r.contactos.agendados} agendados · ${r.contactos.hechos} hechos · ${r.contactos.efectivos} efectivos · ${r.contactos.empresas} empresas` : ""),
    ),
  ].join("\n");
}
