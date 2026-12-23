/**
 * Corrida T (parte A) — lista de pedidos del portal (/portal/pedidos): los pedidos para Patricia ya generados (`oc`), el más
 * reciente primero, con el campo de OC ("4500123" o "Por regularizar — aprobado por correo el dd/mm por <persona>"), los
 * ítems y el total. Filtro "OC por regularizar" (`?filtro=por_regularizar`): los aprobados por correo que siguen sin OC,
 * con los días transcurridos (los más antiguos primero). El vendedor ve los suyos (los que registró o de sus empresas); el
 * supervisor y el administrador, los de todos (con el vendedor). El técnico no tiene esta pantalla.
 */
import { canSeeAll } from "../auth/permissions";
import { diasSinOc, itemUnitPrice, itemsShort, porRegularizarText, sinOcPendiente, storedItems, storedPedido, OC_STATUS_DONE } from "../order/sin-oc";
import type { PortalStore, PortalUser, PurchaseOrderSummary } from "../store/types";
import { fmtMoney, r2 } from "../../quote/pricing";
import { formatLimaShort } from "./time";

export const PEDIDOS_PATH = "/portal/pedidos";
export type PedidosFiltro = "todos" | "por_regularizar";

export interface PedidoRowView {
  id: number;
  companyId: number;
  empresa: string;
  ruc: string;
  fecha: string;
  /** "OC 4500123", "Por regularizar — …" o "Sin n° de OC". */
  oc: string;
  porRegularizar: boolean;
  /** Días desde el pedido (solo los que siguen sin OC). */
  dias: number | null;
  diasText: string | null;
  /** Regularizado: "regularizada el dd/mm/aaaa". */
  regularizada: string | null;
  items: string;
  total: string | null;
  vendedor: string | null;
  respaldo: boolean;
}

export interface PedidosView {
  filtro: PedidosFiltro;
  verTodos: boolean;
  rows: PedidoRowView[];
  counts: { todos: number; porRegularizar: number };
}

export const pedidosHref = (filtro: PedidosFiltro) => (filtro === "por_regularizar" ? `${PEDIDOS_PATH}?filtro=por_regularizar` : PEDIDOS_PATH);

const diasText = (d: number) => (d === 0 ? "hoy" : d === 1 ? "hace 1 día" : `hace ${d} días`);

function totalOf(o: PurchaseOrderSummary): string | null {
  const p = storedPedido(o);
  if (!p) return null;
  const items = storedItems(o);
  const prices = items.map(itemUnitPrice);
  if (prices.some((x) => x === null)) return null;
  const total = r2(items.reduce((s, it, i) => s + prices[i]! * it.cantidad, 0));
  return `${fmtMoney(total, p.files[0].data.moneda === "PEN" ? "PEN" : "USD")} inc. IGV`;
}

/** La vista (null = este rol no ve pedidos). */
export async function loadPedidosView(store: PortalStore, user: PortalUser, params: Record<string, string | string[] | undefined>, now = new Date()): Promise<PedidosView | null> {
  if (user.rol === "tecnico" || !user.activo) return null;
  const filtro: PedidosFiltro = params.filtro === "por_regularizar" ? "por_regularizar" : "todos";
  const verTodos = canSeeAll(user);
  const orders = await store.listPurchaseOrders({ status: OC_STATUS_DONE });
  const companies = new Map((await store.getCompaniesByIds([...new Set(orders.map((o) => o.companyId))])).map((c) => [c.id, c]));
  const mine = verTodos ? orders : orders.filter((o) => o.userId === user.id || companies.get(o.companyId)?.ownerUserId === user.id);
  const users = verTodos ? new Map((await store.listUsers()).map((u) => [u.id, u.nombre])) : new Map<number, string>();
  const pend = mine.filter(sinOcPendiente);
  const shown = filtro === "por_regularizar" ? [...pend].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id) : mine;
  const rows = shown.map((o): PedidoRowView => {
    const c = companies.get(o.companyId);
    const porReg = sinOcPendiente(o);
    const dias = porReg ? diasSinOc(o, now) : null;
    return {
      id: o.id,
      companyId: o.companyId,
      empresa: c?.razonSocial ?? `Empresa ${o.companyId}`,
      ruc: c?.ruc ?? "",
      fecha: formatLimaShort(o.createdAt),
      oc: porReg ? porRegularizarText(o) : o.numero ? `OC ${o.numero}` : "Sin n° de OC",
      porRegularizar: porReg,
      dias,
      diasText: dias === null ? null : diasText(dias),
      regularizada: o.regularizadaAt ? `regularizada el ${formatLimaShort(o.regularizadaAt)} (aprobada por correo)` : null,
      items: storedPedido(o) ? itemsShort(storedItems(o)) : "—",
      total: totalOf(o),
      vendedor: verTodos && o.userId !== null ? (users.get(o.userId) ?? null) : null,
      respaldo: !!o.respaldoFileName,
    };
  });
  return { filtro, verTodos, rows, counts: { todos: mine.length, porRegularizar: pend.length } };
}
