/**
 * Corrida T (parte A) — pedido aprobado por correo, la orden de compra (OC) llega después.
 *
 * Caso cotidiano: el cliente aprueba por correo para que se atienda y manda la OC días después. El pedido para Patricia
 * sale igual (ítems, origen, stock, Excel); la OC queda "por regularizar" (purchase_orders.por_regularizar, con quién
 * aprobó y cuándo y el respaldo del correo) y en el Excel y el portal el campo de OC dice
 * "Por regularizar — aprobado por correo el dd/mm por <persona>" (nunca un número inventado).
 *
 *  - Al generar el pedido se agenda sola la tarea "Pedir OC a <empresa>" (tipo `pedir_oc`, no es el paso de la empresa)
 *    a `orders.pedirOcDiasHabiles` días hábiles (config/portal.json). Al hacerla, si la OC sigue sin llegar, se vuelve a
 *    agendar igual (repetirPedirOc, desde agenda/complete.ts) hasta regularizar.
 *  - Regularizar (`oc <empresa> <n°>` con pedidos sin OC; commands/oc.ts): guarda número y adjunto, cierra la tarea
 *    (cerrarPedirOc), compara la OC con el pedido y manda el Excel actualizado.
 *
 * Aquí lo puro (frases, respuestas, textos) y lo de la Agenda; el diálogo está en bot/commands/oc.ts.
 */
import { dueAtFor, limaDaysBetween } from "../agenda/fechas";
import { alCambiarTareas } from "../avisos/disparador/programados";
import { loadPortalConfig } from "../config";
import type { NextAction, PortalStore, PurchaseOrderSummary } from "../store/types";
import type { PedidoData, PedidoItem } from "./pedido-xlsx";
import { nextBusinessDay } from "./proposal";

export * from "./sin-oc-text";

export const PEDIR_OC_TIPO = "pedir_oc" as const;
export const OC_STATUS_DONE = "pedido_generado";

/** origen_ref de la tarea de la Agenda de esa OC. */
export const pedirOcRef = (orderId: number) => `oc:${orderId}`;

/** La OC sigue sin número: pedido generado, aprobado por correo y sin regularizar. */
export const sinOcPendiente = (o: Pick<PurchaseOrderSummary, "porRegularizar" | "regularizadaAt" | "status">) => o.porRegularizar && !o.regularizadaAt && o.status === OC_STATUS_DONE;

/** Días (de calendario, Lima) desde que se generó el pedido. */
export const diasSinOc = (o: Pick<PurchaseOrderSummary, "createdAt">, now: Date) => Math.max(0, limaDaysBetween(o.createdAt, now));

// ── el pedido guardado en la OC ──

export interface StoredPedido {
  files: { fileName: string; data: PedidoData }[];
}

export function storedPedido(o: Pick<PurchaseOrderSummary, "pedido">): StoredPedido | null {
  const p = o.pedido as StoredPedido | null;
  return p && Array.isArray(p.files) && p.files.length ? p : null;
}

/** Ítems del pedido guardado (todas las sucursales). */
export const storedItems = (o: Pick<PurchaseOrderSummary, "pedido">): PedidoItem[] => storedPedido(o)?.files.flatMap((f) => f.data.items ?? []) ?? [];

/**
 * Como pedidoDescription / pedidoUnitPrice de pedido-xlsx.ts, sin importarlo: ese módulo carga exceljs y este lo usan la
 * Agenda y la lista de pedidos del portal (src/lib/perf/import-graph.test.ts).
 */
export const itemDescription = (it: PedidoItem) => (it.descripcion?.trim() || [it.medida, it.marca, it.modelo].filter(Boolean).join(" ")).replace(/\s+/g, " ").trim().toUpperCase();
export function itemUnitPrice(it: PedidoItem): number | null {
  if (it.precioUnitarioConIgv != null) return Math.round(it.precioUnitarioConIgv * 100) / 100;
  if (it.precioUnitarioSinIgv != null) return Math.round(it.precioUnitarioSinIgv * (1 + (it.igvPct ?? 18) / 100) * 100) / 100;
  return null;
}

/** "8 × 295/80R22.5 FENIXWAY VALOR 87; 4 × …" (hasta 3). */
export function itemsShort(items: PedidoItem[]): string {
  const shown = items.slice(0, 3).map((it) => `${it.cantidad} × ${itemDescription(it)}`);
  if (items.length > 3) shown.push(`y ${items.length - 3} más`);
  return shown.join("; ") || "sin ítems";
}

// ── Agenda: "Pedir OC a <empresa>" ──

/** El día hábil en que vence la tarea (config: orders.pedirOcDiasHabiles), a la hora sin hora. */
export function pedirOcDue(now: Date): Date {
  const cfg = loadPortalConfig();
  return dueAtFor(nextBusinessDay(now, cfg.holidays, cfg.orders.pedirOcDiasHabiles), null)!.dueAt;
}

export interface PedirOcInput {
  orderId: number;
  companyId: number;
  opportunityId?: number | null;
  userId: number;
  nota: string;
  now: Date;
  intento?: number;
}

/** Agenda la tarea (una sola pendiente por OC: si ya hay una, la devuelve). */
export async function agendarPedirOc(store: PortalStore, input: PedirOcInput): Promise<NextAction> {
  const ref = pedirOcRef(input.orderId);
  const ya = (await store.listNextActions({ companyId: input.companyId, estado: "pendiente" })).find((a) => a.tipo === PEDIR_OC_TIPO && a.origenRef === ref);
  if (ya) return ya;
  const r = await store.createNextAction(
    {
      companyId: input.companyId,
      opportunityId: input.opportunityId ?? null,
      userId: input.userId,
      tipo: PEDIR_OC_TIPO,
      esPaso: false,
      dueAt: pedirOcDue(input.now),
      conHora: false,
      nota: input.nota,
      origen: "sistema",
      origenRef: ref,
      intento: input.intento ?? 1,
      createdBy: input.userId,
      at: input.now,
    },
    { replacePending: false },
  );
  return r.action!;
}

/** Tras hacer la tarea (agenda/complete.ts): si la OC sigue sin llegar, la misma tarea otra vez a los días hábiles. */
export async function repetirPedirOc(store: PortalStore, action: NextAction, now: Date): Promise<NextAction | null> {
  if (action.tipo !== PEDIR_OC_TIPO || !action.origenRef?.startsWith("oc:") || action.companyId === null) return null;
  const order = await store.getPurchaseOrder(Number(action.origenRef.slice(3)));
  if (!order || !sinOcPendiente(order)) return null;
  return agendarPedirOc(store, {
    orderId: order.id,
    companyId: action.companyId,
    opportunityId: action.opportunityId,
    userId: action.userId ?? order.userId ?? action.doneBy ?? 0,
    nota: action.nota ?? "",
    now,
    intento: action.intento + 1,
  });
}

/** Al regularizar: cierra la tarea pendiente de esa OC (hecha, resultado "oc_regularizada"). */
export async function cerrarPedirOc(store: PortalStore, order: { id: number; companyId: number }, userId: number, now: Date): Promise<number> {
  const ref = pedirOcRef(order.id);
  const pend = (await store.listNextActions({ companyId: order.companyId, estado: "pendiente" })).filter((a) => a.tipo === PEDIR_OC_TIPO && a.origenRef === ref);
  const ids: number[] = [];
  for (const a of pend) {
    const c = await store.updateNextAction(a.id, { estado: "hecha", resultado: "oc_regularizada", doneAt: now, doneBy: userId }, { onlyIfEstado: "pendiente" });
    if (c) ids.push(c.id);
  }
  alCambiarTareas(store, ids);
  return ids.length;
}
