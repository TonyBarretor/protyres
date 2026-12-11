/**
 * Corrida M (sección 12, punto 4) — la lista de flota del cliente (su relación de unidades en Excel o CSV): la vía más
 * rápida para conocer los modelos.
 *
 * Columnas, con cualquier nombre razonable (sin importar mayúsculas, tildes ni espacios): placa (obligatoria), marca,
 * modelo, año, medida de llanta y posición. La fila de encabezados puede estar en cualquiera de las primeras 20 filas.
 *
 * Al importar (con vista previa: "Revisar" no guarda nada), cada placa se cruza con el padrón:
 *  - de esta empresa (padrón o cargada a mano): se guarda su modelo (origen "lista del cliente", confirmado) y, si vienen,
 *    la medida y la posición declaradas (la medida declarada manda sobre la del modelo y la inferida);
 *  - en el padrón de OTRA empresa: no se toca (se lista);
 *  - en ningún lado: se agrega como vehículo cargado a mano (marca, año y medida) con su modelo.
 * Volver a importar el mismo archivo no duplica nada.
 */
import { loadCsv, loadExcel, type Matrix } from "../../ingest/tabular";
import { fold } from "../../tyre/brands";
import { syncManualCounts } from "../companies/manual";
import type { Company, PortalStore, PortalUser } from "../store/types";
import { canonicalTyre, cleanModelo, placaDisplay, placaKey } from "./keys";
import { listaResumen, type ListaImportResult } from "./lista-resumen";
import { canEditModelo, NO_EDITA_MODELO, quitarMarca, recalcTrasModelo, type ModeloDeps } from "./service";

export type ListaField = "placa" | "marca" | "modelo" | "anio" | "medida" | "posicion";

/** Sobre el encabezado plegado (fold). El orden importa: "marca y modelo" es modelo; "año de fabricación" es año. */
const HEADER_RULES: [ListaField, RegExp][] = [
  ["placa", /^(?:n(?:ro|um|umero)?\s*(?:de\s+)?)?(?:placa|placas|plca|matricula|patente|unidad\s+placa|placa\s+(?:de\s+)?(?:rodaje|unidad|vehiculo))(?:\s+.*)?$/],
  ["medida", /^(?:medida|medidas|medida\s+(?:de\s+)?(?:llanta|neumatico|llantas|neumaticos)|llanta|llantas|neumatico|neumaticos|aro|dimension|size)(?:\s+.*)?$/],
  ["posicion", /^(?:posicion|posiciones|pos|eje|ubicacion\s+(?:de\s+)?(?:llanta|neumatico))(?:\s+.*)?$/],
  ["modelo", /^(?:modelo|modelos|marca\s+y\s+modelo|modelo\s+(?:del\s+)?(?:vehiculo|unidad|camion|bus))(?:\s+.*)?$/],
  ["marca", /^(?:marca|marcas|marca\s+(?:del\s+)?(?:vehiculo|unidad|camion|bus)|fabricante)$/],
  ["anio", /^(?:ano|anio|year|ano\s+(?:de\s+)?(?:fabricacion|fab|modelo)|a\s*o|fabricacion|ano\s+fab)$/],
];

export function listaHeaderField(cell: string): ListaField | null {
  const t = fold(cell ?? "").trim();
  if (!t) return null;
  for (const [f, re] of HEADER_RULES) if (re.test(t)) return f;
  return null;
}

export interface ListaHeader {
  row: number;
  cols: Partial<Record<ListaField, number>>;
}

/** Primera fila (de las 20 primeras) con placa y algún dato más (marca, modelo, año o medida). */
export function detectListaHeader(rows: Matrix): ListaHeader | null {
  for (let r = 0; r < Math.min(rows.length, 20); r++) {
    const cols: ListaHeader["cols"] = {};
    (rows[r] ?? []).forEach((cell, i) => {
      const f = listaHeaderField(cell);
      if (f && cols[f] === undefined) cols[f] = i;
    });
    if (cols.placa !== undefined && (cols.marca !== undefined || cols.modelo !== undefined || cols.anio !== undefined || cols.medida !== undefined)) return { row: r, cols };
  }
  return null;
}

export interface ListaRow {
  fila: number;
  placa: string;
  marca: string | null;
  modelo: string | null;
  anio: number | null;
  /** Canónica; null si no vino o no se entendió (ver `aviso`). */
  medida: string | null;
  posicion: string | null;
  /** Por qué la fila no sirve (null = válida). */
  invalida: string | null;
  /** Algo que no se tomó (una medida que no se entendió). */
  aviso: string | null;
}

const clean = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim() || null;

export function parseListaMatrix(rows: Matrix, now = new Date()): { rows: ListaRow[]; error: string | null } {
  const h = detectListaHeader(rows);
  if (!h) return { rows: [], error: "No encontré los encabezados: hace falta una columna de placa y otra de marca, modelo, año o medida." };
  const out: ListaRow[] = [];
  const maxYear = now.getUTCFullYear() + 1;
  for (let r = h.row + 1; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const get = (i: number | undefined) => (i === undefined ? null : clean(row[i]));
    if (!row.some((c) => clean(c))) continue;
    const placaRaw = get(h.cols.placa);
    const placa = placaKey(placaRaw);
    const anioRaw = get(h.cols.anio);
    const anioN = anioRaw ? Number.parseInt(anioRaw.replace(/\D/g, ""), 10) : NaN;
    const medidaRaw = get(h.cols.medida);
    const medida = canonicalTyre(medidaRaw);
    const p: ListaRow = {
      fila: r + 1,
      placa,
      marca: get(h.cols.marca),
      modelo: cleanModelo(get(h.cols.modelo)) || null,
      anio: Number.isInteger(anioN) && anioN >= 1950 && anioN <= maxYear ? anioN : null,
      medida,
      posicion: get(h.cols.posicion)?.slice(0, 60) ?? null,
      invalida: null,
      aviso: medidaRaw && !medida ? `medida no reconocida (${medidaRaw})` : null,
    };
    if (!placa) p.invalida = "sin placa";
    else if (!/^[A-Z0-9]{5,8}$/.test(placa)) p.invalida = `placa no válida (${placaRaw})`;
    else if (!p.modelo && !p.medida && !p.marca && p.anio === null) p.invalida = "sin marca, modelo, año ni medida";
    out.push(p);
  }
  return { rows: out, error: null };
}

/** .xlsx (firma ZIP) o CSV; la primera hoja con encabezados reconocibles. */
export async function readListaFile(bytes: Buffer, fileName: string, now = new Date()): Promise<{ rows: ListaRow[]; error: string | null }> {
  const isZip = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (/\.xlsx$/i.test(fileName) || isZip) {
    if (!isZip) return { rows: [], error: "El archivo no es un Excel (.xlsx) válido." };
    let first: { rows: ListaRow[]; error: string | null } | null = null;
    for (const sheet of await loadExcel(bytes)) {
      const r = parseListaMatrix(sheet.rows, now);
      if (!r.error) return r;
      first ??= r;
    }
    return first ?? { rows: [], error: "El Excel no tiene hojas." };
  }
  if (!/\.(csv|txt)$/i.test(fileName)) return { rows: [], error: "Sube un archivo .xlsx o .csv." };
  let text = bytes.toString("utf8");
  if (text.includes("�")) text = bytes.toString("latin1");
  return parseListaMatrix(loadCsv(text)[0]?.rows ?? [], now);
}

export { listaResumen, type ListaImportResult } from "./lista-resumen";

/** Importa (o revisa, `dryRun`) la lista de flota del cliente para esa empresa. */
export async function importarListaFlota(
  store: PortalStore,
  user: Pick<PortalUser, "id" | "nombre" | "rol" | "activo">,
  company: Company,
  rows: ListaRow[],
  opts: ModeloDeps & { dryRun: boolean },
): Promise<{ ok: true; result: ListaImportResult } | { ok: false; error: string }> {
  if (!canEditModelo(user, company)) return { ok: false, error: NO_EDITA_MODELO };
  const valid = rows.filter((r) => !r.invalida);
  // la última fila de cada placa gana
  const byPlaca = new Map<string, ListaRow>();
  for (const r of valid) byPlaca.set(r.placa, r);
  const result: ListaImportResult = {
    dryRun: opts.dryRun,
    filas: rows.length,
    actualizadas: [],
    nuevas: [],
    otraEmpresa: [],
    sinDatos: [],
    invalidas: rows.filter((r) => r.invalida).map((r) => ({ fila: r.fila, motivo: r.invalida! })),
    avisos: rows.filter((r) => r.aviso).map((r) => ({ fila: r.fila, motivo: r.aviso! })),
    conModelo: 0,
    conMedida: 0,
  };
  const found = await store.findFleetByPlacas([...byPlaca.keys()]);
  const mine = new Map<string, { marca: string | null }>();
  const others = new Map<string, number>();
  for (const v of found) {
    const k = placaKey(v.placa);
    if (v.companyId === company.id) mine.set(k, { marca: v.marca });
    else if (!mine.has(k)) others.set(k, v.companyId);
  }
  const otherCompanies = new Map<number, string>();
  for (const id of new Set(others.values())) otherCompanies.set(id, (await store.getCompany(id))?.razonSocial ?? `#${id}`);
  const at = opts.now ?? new Date();
  const models: Parameters<PortalStore["saveVehicleModels"]>[0] = [];
  const nuevas: ListaRow[] = [];
  for (const [k, r] of byPlaca) {
    if (mine.has(k)) {
      // del padrón: lo que se guarda es su modelo (con la medida y la posición declaradas); sin modelo no hay qué guardar
      if (!r.modelo) {
        result.sinDatos.push(placaDisplay(k));
        continue;
      }
      result.actualizadas.push(placaDisplay(k));
    } else if (others.has(k)) {
      result.otraEmpresa.push({ placa: placaDisplay(k), razonSocial: otherCompanies.get(others.get(k)!) ?? "" });
      continue;
    } else {
      result.nuevas.push(placaDisplay(k));
      nuevas.push(r);
    }
    if (r.modelo) result.conModelo++;
    if (r.medida) result.conMedida++;
    const marca = mine.get(k)?.marca ?? r.marca;
    // una placa nueva sin modelo igual entra (con su medida, en el vehículo cargado a mano)
    if (r.modelo) models.push({ placa: k, marca, modelo: quitarMarca(r.modelo, marca) || r.modelo, origen: "lista_cliente", probable: false, medida: r.medida, posicion: r.posicion, userId: user.id, at });
  }
  if (opts.dryRun) return { ok: true, result };
  for (const r of nuevas) {
    const add = await store.addManualVehicle(company.id, { placa: r.placa, marca: r.marca, clase: null, ejes: null, llantas: null, medida: r.medida, anio: r.anio });
    if (!add.ok) result.otraEmpresa.push({ placa: placaDisplay(r.placa), razonSocial: (await store.getCompany(add.companyId))?.razonSocial ?? "" });
  }
  if (nuevas.length) await syncManualCounts(store, (await store.getCompany(company.id)) ?? company);
  if (models.length) await store.saveVehicleModels(models);
  await store.addActivity({
    companyId: company.id,
    userId: user.id,
    tipo: "nota",
    texto: `${user.nombre} importó la lista de flota del cliente: ${listaResumen(result)}`,
    canal: "portal",
    data: { evento: "lista_flota", actualizadas: result.actualizadas.length, nuevas: result.nuevas.length, conModelo: result.conModelo },
    occurredAt: at,
  });
  await recalcTrasModelo(store, [company.id], opts);
  return { ok: true, result };
}
