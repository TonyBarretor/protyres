/**
 * Corrida O — subir archivos desde /portal/datos (supervisor y administrador) en dos pasos: vista previa (no guarda nada) y
 * confirmar (vuelve a recibir el MISMO archivo, comprueba su sha256 y guarda). Reutiliza los lectores que ya existen:
 *
 *  - stock propio (PDF del reporte de stock de Odoo): el mismo lector y la MISMA ruta de guardado que el bot cuando le
 *    mandan el PDF (whatsapp/handler.ts, finishIngest): `ingestPdf` con las opciones del nombre del archivo
 *    (config/providers.json) y `applyOwnStockLoad` (store/own-stock-load.ts): el archivo reemplaza todo el stock propio y
 *    lo que no trae queda en 0; si trae menos de datos.stockParcialMinPct de lo que hoy tiene stock, la vista previa ofrece
 *    «Reemplazar todo» o «Solo actualizar los que trae» y confirmar exige elegir. Después Match Venta se recalcula.
 *  - proveedores (Excel de contactos de proveedores): `importSuppliers` (lo mismo que `portal:import-suppliers`).
 *  - contactos de clientes (Excel o CSV): `readContactsFile` + `importContacts` (corrida N).
 *  - ventas: en "Subir ventas" (/portal/ventas), que ya tiene su vista previa.
 *
 * Cada carga confirmada queda en el registro de cargas (data_loads) con quién la subió.
 */
import { createHash } from "node:crypto";
import { detectPdfLayout } from "../../ingest/protyres-pdf";
import { resolveSourceOptions } from "../../ingest/sources";
import type { PriceRow } from "../../ingest/types";
import { fold } from "../../tyre/brands";
import type { PriceStore } from "../../store/types";
import { applyOwnStockLoad, currentOwnStock, planOwnStockLoad, stockLoadCounts, stockRowLabel, stockUnitsOf, type StockLoadMode, type StockLoadPlan } from "../../store/own-stock-load";
import { loadPortalConfig } from "../config";
import { recalcMatchAfterStockLoad } from "../match/recalc";
import { importSuppliers } from "../order/suppliers-import";
import { checkXlsxBytes } from "../sales/xlsx";
import type { PortalStore, PortalUser } from "../store/types";
import { importContacts, importSummary, readContactsFile } from "../survey/valor/contacts-import";
import { fmtIso } from "./inventory";
import { FUENTE, fuenteDePrecios, recordLoadSafely } from "./loads";

export type UploadKind = "stock" | "proveedores" | "contactos";

export const UPLOAD_KINDS: UploadKind[] = ["stock", "proveedores", "contactos"];

/** Vercel corta los cuerpos de más de 4,5 MB (como "Subir ventas"). */
export const MAX_DATA_UPLOAD_BYTES = 4_000_000;

export interface UploadPreview {
  ok: true;
  kind: UploadKind;
  fileName: string;
  /** sha256 del archivo: confirmar exige el mismo. */
  hash: string;
  titulo: string;
  resumen: string[];
  avisos: string[];
  columnas: string[];
  filas: string[][];
  /** Filas que no se muestran en la tabla. */
  masFilas: number;
  /** Stock parcial: en vez de «Confirmar y guardar», estas dos opciones (confirmar exige una). */
  opciones?: { modo: StockLoadMode; label: string }[];
}

export type UploadPreviewResult = UploadPreview | { ok: false; error: string };
export type UploadCommitResult = { ok: true; mensaje: string } | { ok: false; error: string };

export interface UploadFile {
  name: string;
  bytes: Buffer;
}

export interface UploadDeps {
  prices: PriceStore;
  portal: PortalStore;
  user: Pick<PortalUser, "id" | "nombre">;
  log?: (m: string) => void;
}

const SHOWN = 12;
const nf = new Intl.NumberFormat("es-PE");
const n = (x: number) => nf.format(x);

export function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Nombre y tamaño antes de leer; luego la firma del archivo. Mensaje para el usuario, o null. */
export function checkUploadFile(kind: UploadKind, file: { name: string; size: number }, bytes?: Buffer): string | null {
  const name = file.name ?? "";
  if (kind === "stock" && !/\.pdf$/i.test(name)) return "El stock se sube en PDF (el reporte de stock de Odoo).";
  if (kind === "proveedores" && !/\.xlsx$/i.test(name)) return "La lista de proveedores se sube en Excel (.xlsx).";
  if (kind === "contactos" && !/\.(xlsx|csv)$/i.test(name)) return "Los contactos se suben en Excel (.xlsx) o CSV.";
  if (file.size > MAX_DATA_UPLOAD_BYTES) return `El archivo pesa más de ${Math.round(MAX_DATA_UPLOAD_BYTES / 1_000_000)} MB.`;
  if (!bytes) return null;
  if (kind === "stock" && bytes.subarray(0, 5).toString("latin1") !== "%PDF-") return "Ese archivo no es un PDF.";
  if (/\.xlsx$/i.test(name)) return checkXlsxBytes(bytes);
  return null;
}

// ── stock propio ──

interface StockParse {
  provider: string;
  rows: PriceRow[];
  warnings: string[];
}

/** Proveedor de la carga como lo resuelve el bot: la regla del nombre del archivo y el nombre ya usado en las listas. */
async function stockProvider(prices: PriceStore, fileName: string): Promise<string> {
  const fromFile = resolveSourceOptions(fileName).provider;
  const summary = await prices.providers();
  const existing = summary.find((p) => p.kind === "stock")?.provider;
  const wanted = fromFile ?? existing ?? "Protyres";
  return summary.find((p) => fold(p.provider) === fold(wanted))?.provider ?? wanted;
}

function stockMinPct(): number | undefined {
  try {
    return loadPortalConfig().datos.stockParcialMinPct;
  } catch {
    return undefined;
  }
}

async function planStock(prices: PriceStore, p: StockParse): Promise<StockLoadPlan> {
  return planOwnStockLoad(await currentOwnStock(prices), p.rows, { minPct: stockMinPct() });
}

const pctText = (x: number) => `${String(x).replace(".", ",")}%`;
const quedan = (k: number) => `${n(k)} ${k === 1 ? "queda" : "quedan"} en 0`;
const counts = (a: number, b: number, z: number) => `${n(a)} ${a === 1 ? "actualizado" : "actualizados"}, ${n(b)} ${b === 1 ? "nuevo" : "nuevos"}, ${quedan(z)}`;
const zeroNames = (rows: StockLoadPlan["enCeroTodo"], max = 5) =>
  rows
    .slice(0, max)
    .map((r) => `${stockRowLabel(r)}: tenía ${n(stockUnitsOf(r))}`)
    .join(" · ") + (rows.length > max ? ` · … y ${n(rows.length - max)} más` : "");

async function parseStock(prices: PriceStore, file: UploadFile): Promise<StockParse | { error: string }> {
  // antes del lector: solo el reporte de stock de Odoo (otro PDF iría al modelo de lenguaje o a la heurística de listas)
  // corrida R: el lector de PDF (unpdf y el modelo de lenguaje) se carga aquí, no al abrir la pantalla de Datos
  const { ingestPdf, pdfToText } = await import("../../ingest/pdf");
  let layout: string;
  try {
    layout = detectPdfLayout((await pdfToText(file.bytes)).text);
  } catch {
    return { error: "No pude abrir ese PDF. ¿Está dañado o protegido?" };
  }
  if (layout !== "odoo-stock" && layout !== "odoo-stock-warehouses") return { error: "Ese PDF no parece el reporte de stock de Odoo (CÓDIGO, MEDIDA, MARCA, MODELO y disponible). Para listas de precios, envíalas al bot por WhatsApp." };
  const provider = await stockProvider(prices, file.name);
  // lo mismo que finishIngest del bot: opciones del nombre del archivo, proveedor ya resuelto, sourceRef = nombre
  const cfg = resolveSourceOptions(file.name, provider);
  const result = await ingestPdf(file.bytes, { ...cfg, provider, sourceRef: file.name });
  if (!result.rows.length || result.rows.some((r) => r.kind !== "stock")) return { error: `No pude sacar el stock de ese PDF.${result.warnings[0] ? ` ${result.warnings[0]}` : ""}` };
  return { provider, rows: result.rows, warnings: result.warnings };
}

const units = (rows: PriceRow[]) => rows.reduce((k, r) => k + (r.stock ?? 0), 0);

export async function previewStockUpload(deps: Pick<UploadDeps, "prices" | "portal">, file: UploadFile): Promise<UploadPreviewResult> {
  const bad = checkUploadFile("stock", { name: file.name, size: file.bytes.length }, file.bytes);
  if (bad) return { ok: false, error: bad };
  const p = await parseStock(deps.prices, file);
  if ("error" in p) return { ok: false, error: p.error };
  const date = p.rows.reduce((m, r) => (r.priceDate > m ? r.priceDate : m), "");
  const resumen = [`${n(p.rows.length)} productos · ${n(units(p.rows))} unidades · stock del ${fmtIso(date)}`];
  const prio = (await deps.portal.listMatchProducts()).filter((m) => m.prioridad);
  if (prio.length) {
    const codes = new Set(prio.map((m) => m.code.toUpperCase()));
    const inFile = p.rows.filter((r) => r.code && codes.has(r.code.toUpperCase()));
    resumen.push(`Prioritarios: ${n(inFile.length)} de ${n(prio.length)} en el archivo, ${n(units(inFile))} unidades`);
  }
  const avisos: string[] = [];
  const current = (await deps.prices.dataSummary()).sources.filter((s) => s.kind === "stock");
  const curRows = current.reduce((k, s) => k + s.rows, 0);
  const curDate = current.reduce((m, s) => (s.lastPriceDate > m ? s.lastPriceDate : m), "");
  resumen.push(curRows ? `Hoy hay ${n(curRows)} productos de stock (el más reciente, del ${fmtIso(curDate)})` : "Hoy no hay stock cargado");
  // un PDF de stock reemplaza todo el stock propio; si es parcial, se elige
  const plan = await planStock(deps.prices, p);
  let opciones: UploadPreview["opciones"];
  if (plan.parcial) {
    resumen.push(`Con «Reemplazar todo»: ${counts(plan.actualizados, plan.nuevos, plan.enCeroTodo.length)}. Con «Solo actualizar»: ${counts(plan.actualizados, plan.nuevos, plan.enCeroSolo.length)}.`);
    avisos.push(`Este archivo trae ${n(plan.trae)} de los ${n(plan.conStockHoy)} productos que hoy tienen stock (${pctText(plan.pct)}, menos del ${plan.minPct}%). ¿Está completo? No se reemplaza solo: elige.`);
    if (plan.enCeroTodo.length) avisos.push(`Si reemplazas todo, quedan en 0: ${zeroNames(plan.enCeroTodo)}`);
    opciones = [
      { modo: "todo", label: "Reemplazar todo" },
      { modo: "solo", label: "Solo actualizar los que trae" },
    ];
  } else {
    resumen.push(`Al confirmar: ${counts(plan.actualizados, plan.nuevos, plan.enCeroTodo.length)} (este archivo reemplaza todo el stock propio).`);
    if (plan.enCeroTodo.length) avisos.push(`Quedan en 0: ${zeroNames(plan.enCeroTodo)}`);
  }
  if (curDate && date && date < curDate) avisos.push(`Este archivo (del ${fmtIso(date)}) es más viejo que el stock más reciente cargado (del ${fmtIso(curDate)}).`);
  avisos.push(...p.warnings.slice(0, 3));
  const rows = [...p.rows].sort((a, b) => (b.stock ?? 0) - (a.stock ?? 0));
  return {
    ok: true,
    kind: "stock",
    fileName: file.name,
    hash: sha256(file.bytes),
    titulo: `Stock propio de ${p.provider}`,
    resumen,
    avisos,
    columnas: ["Código", "Producto", "Unidades", "Almacenes"],
    filas: rows.slice(0, SHOWN).map((r) => [
      r.code ?? "—",
      [r.sizeDisplay || r.description, r.ply ? `${r.ply}PR` : "", r.brand, r.model].filter(Boolean).join(" "),
      r.stock === null ? "—" : n(r.stock),
      r.stockByWarehouse ? Object.entries(r.stockByWarehouse).map(([w, k]) => `${w} ${n(k)}`).join(" · ") : "—",
    ]),
    masFilas: Math.max(0, rows.length - SHOWN),
    ...(opciones ? { opciones } : {}),
  };
}

export async function commitStockUpload(deps: UploadDeps, file: UploadFile, expectedHash: string, opts: { modo?: StockLoadMode } = {}): Promise<UploadCommitResult> {
  if (sha256(file.bytes) !== expectedHash) return { ok: false, error: "El archivo cambió desde la vista previa. Vuelve a previsualizarlo." };
  const bad = checkUploadFile("stock", { name: file.name, size: file.bytes.length }, file.bytes);
  if (bad) return { ok: false, error: bad };
  const p = await parseStock(deps.prices, file);
  if ("error" in p) return { ok: false, error: p.error };
  // la misma escritura que el bot (finishIngest): reemplaza todo el stock propio, o solo los que trae si así se eligió
  const plan = await planStock(deps.prices, p);
  if (plan.parcial && !opts.modo) return { ok: false, error: "Este archivo trae pocos de los productos que hoy tienen stock: elige «Reemplazar todo» o «Solo actualizar los que trae»." };
  const done = await applyOwnStockLoad(deps.prices, plan, opts.modo ?? "todo");
  const match = await recalcMatchAfterStockLoad(deps.portal, deps.prices, deps.log);
  await recordLoadSafely(deps.portal, { fuente: fuenteDePrecios(p.provider, "stock"), archivo: file.name, filas: p.rows.length, canal: "portal", user: deps.user }, deps.log);
  const solo = done.modo === "solo" ? " Solo se actualizaron los que trae el archivo." : "";
  return { ok: true, mensaje: `Guardé ${n(p.rows.length)} productos de stock (${n(units(p.rows))} unidades) de ${p.provider}: ${stockLoadCounts(done)}.${solo}${match ? " Match Venta quedó recalculado." : ""}` };
}

// ── proveedores ──

export async function previewSuppliersUpload(deps: Pick<UploadDeps, "prices">, file: UploadFile): Promise<UploadPreviewResult> {
  const bad = checkUploadFile("proveedores", { name: file.name, size: file.bytes.length }, file.bytes);
  if (bad) return { ok: false, error: bad };
  let r: Awaited<ReturnType<typeof importSuppliers>>;
  try {
    r = await importSuppliers(deps.prices, file.bytes, { dryRun: true });
  } catch (err) {
    return { ok: false, error: `No se pudo leer el Excel: ${(err as Error).message}` };
  }
  if (!r.suppliers.length) return { ok: false, error: r.warnings[0] ?? "No encontré proveedores en ese Excel (columnas EMPRESA, CONTACTO, TELEFONO, CORREO, MARCAS)." };
  const known = new Set((await deps.prices.listSuppliers()).map((x) => x.key));
  const nuevos = r.suppliers.filter((x) => !known.has(x.key)).length;
  return {
    ok: true,
    kind: "proveedores",
    fileName: file.name,
    hash: sha256(file.bytes),
    titulo: "Proveedores",
    resumen: [`${n(r.suppliers.length)} proveedores: ${n(nuevos)} nuevos, ${n(r.suppliers.length - nuevos)} se actualizan`, "Las condiciones de pago y entrega recordadas de cada proveedor se conservan."],
    avisos: r.warnings.slice(0, 5),
    columnas: ["Proveedor", "Contacto", "Marcas", "Lista en el cotizador"],
    filas: r.suppliers.slice(0, SHOWN).map((x) => [x.name, x.contact ?? "—", x.brands.join(", ") || "—", x.provider ?? "—"]),
    masFilas: Math.max(0, r.suppliers.length - SHOWN),
  };
}

export async function commitSuppliersUpload(deps: UploadDeps, file: UploadFile, expectedHash: string): Promise<UploadCommitResult> {
  if (sha256(file.bytes) !== expectedHash) return { ok: false, error: "El archivo cambió desde la vista previa. Vuelve a previsualizarlo." };
  const bad = checkUploadFile("proveedores", { name: file.name, size: file.bytes.length }, file.bytes);
  if (bad) return { ok: false, error: bad };
  const r = await importSuppliers(deps.prices, file.bytes);
  if (!r.suppliers.length) return { ok: false, error: r.warnings[0] ?? "No encontré proveedores en ese Excel." };
  await recordLoadSafely(deps.portal, { fuente: FUENTE.proveedores, archivo: file.name, filas: r.suppliers.length, canal: "portal", user: deps.user }, deps.log);
  return { ok: true, mensaje: `Proveedores: ${n(r.inserted)} nuevos, ${n(r.updated)} actualizados.` };
}

// ── contactos de clientes ──

export async function previewContactsUpload(deps: Pick<UploadDeps, "portal" | "user">, file: UploadFile): Promise<UploadPreviewResult> {
  const bad = checkUploadFile("contactos", { name: file.name, size: file.bytes.length }, file.bytes);
  if (bad) return { ok: false, error: bad };
  const parsed = await readContactsFile(file.bytes, file.name);
  if (parsed.error) return { ok: false, error: parsed.error };
  const r = await importContacts(deps.portal, parsed.rows, { userId: deps.user.id, dryRun: true });
  const avisos: string[] = [];
  if (r.desconocidas.length) avisos.push(`${n(r.desconocidas.length)} filas con una empresa que no está en el portal (no se importan).`);
  if (r.invalidas.length) avisos.push(`${n(r.invalidas.length)} filas inválidas (sin nombre, correo ni celular, o con datos que no sirven).`);
  const valid = parsed.rows.filter((x) => !x.invalida);
  return {
    ok: true,
    kind: "contactos",
    fileName: file.name,
    hash: sha256(file.bytes),
    titulo: "Contactos de clientes",
    resumen: [importSummary(r), "No se borra ningún contacto: misma empresa y mismo correo, celular o nombre = se completa el que ya está."],
    avisos,
    columnas: ["Fila", "Empresa", "Nombre", "Cargo", "Correo", "Celular"],
    filas: valid.slice(0, SHOWN).map((x) => [String(x.fila), x.ruc ?? x.razon ?? "—", x.nombre ?? "—", x.cargo ?? "—", x.email ? "sí" : "—", x.telefono ? "sí" : "—"]),
    masFilas: Math.max(0, valid.length - SHOWN),
  };
}

export async function commitContactsUpload(deps: UploadDeps, file: UploadFile, expectedHash: string): Promise<UploadCommitResult> {
  if (sha256(file.bytes) !== expectedHash) return { ok: false, error: "El archivo cambió desde la vista previa. Vuelve a previsualizarlo." };
  const bad = checkUploadFile("contactos", { name: file.name, size: file.bytes.length }, file.bytes);
  if (bad) return { ok: false, error: bad };
  const parsed = await readContactsFile(file.bytes, file.name);
  if (parsed.error) return { ok: false, error: parsed.error };
  const r = await importContacts(deps.portal, parsed.rows, { userId: deps.user.id });
  await deps.portal.flush();
  await recordLoadSafely(deps.portal, { fuente: FUENTE.contactos, archivo: file.name, filas: r.creados + r.actualizados, canal: "portal", user: deps.user }, deps.log);
  return { ok: true, mensaje: `Listo: ${importSummary(r)}` };
}

export async function previewUpload(kind: UploadKind, deps: Pick<UploadDeps, "prices" | "portal" | "user">, file: UploadFile): Promise<UploadPreviewResult> {
  if (kind === "stock") return previewStockUpload(deps, file);
  if (kind === "proveedores") return previewSuppliersUpload(deps, file);
  return previewContactsUpload(deps, file);
}

export async function commitUpload(kind: UploadKind, deps: UploadDeps, file: UploadFile, expectedHash: string, opts: { modo?: StockLoadMode } = {}): Promise<UploadCommitResult> {
  if (kind === "stock") return commitStockUpload(deps, file, expectedHash, opts);
  if (kind === "proveedores") return commitSuppliersUpload(deps, file, expectedHash);
  return commitContactsUpload(deps, file, expectedHash);
}
