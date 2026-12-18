/**
 * Corrida P, gestión — exportación a Excel de lugares, personas y sondeos (una hoja cada uno). Solo supervisor y
 * administrador (el permiso lo verifica la ruta con canExportCentro: es la única exportación con datos de personas).
 *
 * Empresas: las asignadas (con dueño) y las sin dueño que ya tienen lugares o respuestas del sondeo; con `vendedor`, solo
 * las de ese vendedor; con el filtro de tipo de cliente (por defecto todos). Lecturas en una pasada (sin consultas por
 * empresa salvo las pocas sin dueño con datos).
 */
import ExcelJS from "exceljs";
import { LUGAR_LABEL, PAPEL_LABEL } from "../centro/avance";
import { TIPO_CLIENTE_LABEL } from "../centro/tipo-cliente";
import { sectorDe } from "../sector/sector";
import { ensureSondeoPreguntas, valorTexto } from "../sondeo/estado";
import type { Company, PortalStore, TipoCliente } from "../store/types";
import { formatLimaDateTime, limaDateKey } from "../ui/time";
import { loadTipos, pasaTipo, type TipoFiltro } from "./tipo-filtro";

export const CENTRO_HOJAS = ["Lugares", "Personas", "Sondeos"] as const;

const ORIGEN_LUGAR: Record<string, string> = {
  fiscal: "Domicilio fiscal (SUNAT)",
  anexo: "Local anexo (SUNAT)",
  escrito: "Escrito",
  ubicacion: "Estoy aquí (ubicación)",
  whatsapp: "Ubicación de WhatsApp",
  operacion: "Dirección de operación (antes)",
  voz: "Nota de voz",
};
const ORIGEN_RESPUESTA: Record<string, string> = { portal: "Portal", voz: "Nota de voz", bot: "WhatsApp", sistema: "Propuesto por el sistema" };
const JUEGO_LABEL: Record<string, string> = { principal: "Sondeo", revendedor: "Sondeo de revendedor", oficina: "Guion de oficina" };

const fecha = (d: Date | null | undefined) => (d ? formatLimaDateTime(d) : "");
/** Corrida U: "Minería", "Minería (sugerido)" o "Sin clasificar". */
const sectorTexto = (c: Company) => {
  const s = sectorDe(c);
  return s.sugerido && s.id !== "sin_clasificar" ? `${s.label} (sugerido)` : s.label;
};
const siNo = (b: boolean | undefined) => (b ? "Sí" : "");

export interface CentroExportOptions {
  filtro: TipoFiltro;
  /** Solo las empresas de este vendedor. */
  vendedorId?: number | null;
}

export async function buildCentroWorkbook(store: PortalStore, opts: CentroExportOptions): Promise<Buffer> {
  const [owned, users, preguntas, allPlaces, allRespuestas] = await Promise.all([
    store.listOwnedCompanies(opts.vendedorId ?? undefined),
    store.listUsers(),
    ensureSondeoPreguntas(store),
    store.listPlacesFor(),
    store.listSondeoRespuestasFor(),
  ]);
  const companies = new Map<number, Company>(owned.map((c) => [c.id, c]));
  if (!opts.vendedorId) {
    // sin dueño pero con lugares o sondeo (un vendedor puede trabajar una empresa libre)
    const extra = [...new Set([...allPlaces.map((p) => p.companyId), ...allRespuestas.map((r) => r.companyId)])].filter((id) => !companies.has(id));
    for (const c of await Promise.all(extra.map((id) => store.getCompany(id)))) if (c) companies.set(c.id, c);
  }
  const tipos = await loadTipos(store, [...companies.values()]);
  const tipoOf = (id: number): TipoCliente => tipos.get(id) ?? "sin_clasificar";
  for (const id of [...companies.keys()]) if (!pasaTipo(tipoOf(id), opts.filtro)) companies.delete(id);
  const ids = [...companies.keys()];
  const contacts = await store.listContactsFor(ids);
  const userName = new Map(users.map((u) => [u.id, u.nombre]));
  const placeName = new Map(allPlaces.map((p) => [p.id, p.nombre || LUGAR_LABEL[p.tipo]]));
  const pregunta = new Map(preguntas.map((p) => [p.id, p]));
  const empresa = (id: number) => {
    const c = companies.get(id)!;
    return { razonSocial: c.razonSocial, ruc: c.ruc, vendedor: c.ownerUserId !== null ? (userName.get(c.ownerUserId) ?? `Usuario #${c.ownerUserId}`) : "Sin vendedor", tipo: TIPO_CLIENTE_LABEL[tipoOf(id)], rubro: sectorTexto(c) };
  };
  const byEmpresa = <T extends { companyId: number }>(a: T, b: T) => companies.get(a.companyId)!.razonSocial.localeCompare(companies.get(b.companyId)!.razonSocial, "es") || a.companyId - b.companyId;

  const wb = new ExcelJS.Workbook();
  const sheet = (name: string, cols: [string, string, number][]) => {
    const ws = wb.addWorksheet(name);
    ws.columns = cols.map(([key, header, width]) => ({ key, header, width }));
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: "frozen", ySplit: 1 }];
    return ws;
  };
  const base: [string, string, number][] = [
    ["razonSocial", "Razón social", 34],
    ["ruc", "RUC", 13],
    ["vendedor", "Vendedor", 18],
    ["tipo", "Tipo de cliente", 14],
    // corrida U: sector del cliente (rubro); "(sugerido)" si nadie lo confirmó
    ["rubro", "Sector", 22],
  ];

  const lugares = sheet("Lugares", [
    ...base,
    ["lugar", "Tipo de lugar", 16],
    ["nombre", "Nombre", 18],
    ["direccion", "Dirección", 36],
    ["distrito", "Distrito", 16],
    ["referencia", "Referencia", 28],
    ["unidades", "Unidades ahí", 10],
    ["lat", "Latitud", 11],
    ["lng", "Longitud", 11],
    ["centro", "Centro de compra", 10],
    ["principal", "Centro principal", 10],
    ["origen", "De dónde salió", 22],
    ["visitado", "Última visita", 17],
    ["creado", "Registrado", 17],
  ]);
  for (const p of allPlaces.filter((x) => companies.has(x.companyId)).sort(byEmpresa))
    lugares.addRow({
      ...empresa(p.companyId),
      lugar: LUGAR_LABEL[p.tipo],
      nombre: p.nombre ?? "",
      direccion: p.direccion ?? "",
      distrito: p.distrito ?? "",
      referencia: p.referencia ?? "",
      unidades: p.unidades ?? "",
      lat: p.lat ?? "",
      lng: p.lng ?? "",
      centro: siNo(p.esCentro),
      principal: siNo(p.centroPrincipal),
      origen: ORIGEN_LUGAR[p.origen] ?? p.origen,
      visitado: fecha(p.visitadoAt),
      creado: fecha(p.createdAt),
    });

  const personas = sheet("Personas", [
    ...base,
    ["nombre", "Nombre", 26],
    ["cargo", "Cargo", 22],
    ["celular", "Celular o teléfono", 16],
    ["email", "Correo", 26],
    ["papeles", "Papel en la compra", 26],
    ["decisor", "Decisor principal", 10],
    ["lugar", "Dónde está", 18],
    ["notas", "Notas", 28],
    ["creado", "Registrado", 17],
  ]);
  for (const c of contacts.filter((x) => companies.has(x.companyId)).sort(byEmpresa))
    personas.addRow({
      ...empresa(c.companyId),
      nombre: c.nombre,
      cargo: c.cargo ?? "",
      celular: c.telefono ?? "",
      email: c.email ?? "",
      papeles: (c.papeles ?? []).map((p) => PAPEL_LABEL[p]).join(", "),
      decisor: siNo(c.decisorPrincipal),
      lugar: c.lugarId ? (placeName.get(c.lugarId) ?? "") : "",
      notas: c.notas ?? "",
      creado: fecha(c.createdAt),
    });

  const sondeos = sheet("Sondeos", [
    ...base,
    ["juego", "Cuestionario", 16],
    ["pregunta", "Pregunta", 32],
    ["clave", "Clave", 7],
    ["respuesta", "Respuesta", 40],
    ["origen", "Cómo se respondió", 16],
    ["quien", "Quién", 18],
    ["fecha", "Cuándo", 17],
  ]);
  const orden = (id: number) => pregunta.get(id)?.orden ?? 1e6;
  for (const r of allRespuestas.filter((x) => companies.has(x.companyId)).sort((a, b) => byEmpresa(a, b) || orden(a.preguntaId) - orden(b.preguntaId))) {
    const p = pregunta.get(r.preguntaId);
    sondeos.addRow({
      ...empresa(r.companyId),
      juego: p ? (JUEGO_LABEL[p.juego] ?? p.juego) : "",
      pregunta: p ? `${p.texto}${p.activa ? "" : " (desactivada)"}` : `Pregunta #${r.preguntaId}`,
      clave: siNo(p?.esClave),
      respuesta: valorTexto(r.valor, p),
      origen: ORIGEN_RESPUESTA[r.origen] ?? r.origen,
      quien: r.userId !== null ? (userName.get(r.userId) ?? `Usuario #${r.userId}`) : "",
      fecha: fecha(r.createdAt),
    });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export function centroExportFileName(now: Date): string {
  return `centro-de-compra-y-sondeo-${limaDateKey(now)}.xlsx`;
}
