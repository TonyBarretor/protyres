/**
 * Corrida N — exportación a Excel de las respuestas de la encuesta de valor: una fila por persona (parciales incluidas,
 * con su estado), con las etiquetas de la configuración. Nunca trae respuestas de prueba (el conjunto ya viene sin ellas y
 * aquí se vuelve a filtrar por si acaso). El alcance por rol lo da el conjunto (loadValorDataset).
 */
import ExcelJS from "exceljs";
import { sectorLabel } from "../../ui/labels";
import type { PortalUser } from "../../store/types";
import { atributoLabel, opcionLabel, type ValorConfig } from "./config";
import type { ValorItem } from "./dataset";
import { npsGroup } from "../summary";
import { destacaLabel, mejorarLabel } from "../atencion";
import { flotaBucket, segmentValueLabel } from "./segments";

export interface ExportColumn {
  header: string;
  key: string;
  width: number;
}

/** `atencion`: columnas de la atención del asesor (solo supervisor y administrador; el vendedor nunca las recibe). */
export function valorExportColumns(cfg: ValorConfig, opts: { atencion?: boolean } = {}): ExportColumn[] {
  const n = cfg.preguntas.mas.elegir;
  const m = cfg.preguntas.menos.elegir;
  const k = cfg.preguntas.masCompra.elegir;
  const cols: ExportColumn[] = [
    { header: "N.º", key: "id", width: 7 },
    { header: "Estado", key: "estado", width: 10 },
    { header: "Enlace", key: "origen", width: 10 },
    { header: "Empezó", key: "inicio", width: 17 },
    { header: "Terminó", key: "fin", width: 17 },
    { header: "RUC", key: "ruc", width: 13 },
    { header: "Razón social", key: "empresa", width: 34 },
    { header: "Empresa escrita (enlace general)", key: "empresaTexto", width: 26 },
    { header: "Vendedor", key: "vendedor", width: 18 },
    { header: "Sector", key: "sector", width: 11 },
    { header: "Departamento", key: "dpto", width: 14 },
    { header: "Unidades", key: "unidades", width: 9 },
    { header: "Tamaño de flota", key: "flota", width: 13 },
    { header: "Cargo", key: "cargo", width: 24 },
  ];
  for (let i = 1; i <= n; i++) cols.push({ header: `Más importante ${i}`, key: `mas${i}`, width: 28 }, { header: `Nota 360 Tyres ${i} (1-5)`, key: `nota${i}`, width: 10 });
  for (let i = 1; i <= m; i++) cols.push({ header: `Menos importante ${i}`, key: `menos${i}`, width: 28 });
  cols.push({ header: "Por qué nos compró la primera vez", key: "primeraVez", width: 26 });
  cols.push({ header: "Otros proveedores y marcas", key: "competidores", width: 30 });
  for (const f of cfg.preguntas.competencia.filas) cols.push({ header: `Frente a ese proveedor: ${f.label}`, key: `cmp_${f.id}`, width: 12 });
  cols.push({ header: "Parte de su compra", key: "participacion", width: 22 });
  for (let i = 1; i <= k; i++) cols.push({ header: `Para comprarnos más ${i}`, key: `masCompra${i}`, width: 24 });
  cols.push(
    { header: "Recomendación (0-10)", key: "nps", width: 10 },
    { header: "Grupo", key: "grupo", width: 10 },
    { header: "Por qué esa nota", key: "npsPorque", width: 34 },
    { header: "Qué extrañaría", key: "extranaria", width: 34 },
    { header: "Cómo mide el rendimiento", key: "mide", width: 20 },
    { header: "Inspección gratuita", key: "inspeccion", width: 16 },
    { header: "Nombre (inspección)", key: "inspeccionNombre", width: 20 },
    { header: "Celular (inspección)", key: "inspeccionCelular", width: 14 },
    { header: "Horario (inspección)", key: "inspeccionHorario", width: 16 },
  );
  if (opts.atencion)
    cols.push(
      { header: "Atención del asesor (1-5)", key: "atencion", width: 10 },
      { header: "Atención: destaca / debería mejorar", key: "atencionTemas", width: 34 },
      { header: "Comentario sobre el asesor", key: "atencionComentario", width: 30 },
    );
  return cols;
}

const withOtro = (label: string, id: string | undefined, otro: string | undefined) => (id === "otro" && otro?.trim() ? `${label}: ${otro.trim()}` : label);
/** Excel no guarda zona horaria: la hora de Lima (UTC−5, sin horario de verano) como si fuera UTC. */
const limaCell = (d: Date | null): Date | null => (d ? new Date(d.getTime() - 5 * 3600_000) : null);
const GRUPO = { promotor: "Promotor", pasivo: "Pasivo", detractor: "Detractor" };

export function valorExportRows(items: ValorItem[], cfg: ValorConfig, users: Pick<PortalUser, "id" | "nombre">[]): Record<string, string | number | Date | null>[] {
  return items
    .filter((it) => !it.r.esPrueba)
    .sort((a, b) => a.r.id - b.r.id)
    .map(({ r, company }) => {
      const a = r.answers;
      const row: Record<string, string | number | Date | null> = {
        id: r.id,
        estado: r.estado === "completa" ? "Completa" : "Parcial",
        origen: r.origen === "empresa" ? "Personal" : "General",
        inicio: limaCell(r.startedAt),
        fin: limaCell(r.completedAt),
        ruc: company?.ruc ?? null,
        empresa: company?.razonSocial ?? null,
        empresaTexto: r.empresaTexto,
        vendedor: company?.ownerUserId != null ? (users.find((u) => u.id === company.ownerUserId)?.nombre ?? `#${company.ownerUserId}`) : null,
        sector: company?.sector ? sectorLabel(company.sector) : null,
        dpto: company?.departamento ?? null,
        unidades: company?.unidades ?? null,
        flota: company ? segmentValueLabel("flota", flotaBucket(company.unidades), { cfg, users }) : null,
        cargo: a.cargo ? withOtro(opcionLabel("cargo", a.cargo, cfg), a.cargo, a.cargoOtro) : null,
        primeraVez: a.primeraVez ? withOtro(opcionLabel("primeraVez", a.primeraVez, cfg), a.primeraVez, a.primeraVezOtro) : null,
        competidores: a.competidores?.trim() || null,
        participacion: a.participacion ? opcionLabel("participacion", a.participacion, cfg) : null,
        nps: typeof a.nps === "number" ? a.nps : null,
        grupo: typeof a.nps === "number" ? GRUPO[npsGroup(a.nps)] : null,
        npsPorque: a.npsPorque?.trim() || null,
        extranaria: a.extranaria?.trim() || null,
        mide: a.mide ? opcionLabel("mide", a.mide, cfg) : null,
        inspeccion: a.inspeccion ? opcionLabel("inspeccion", a.inspeccion, cfg) : null,
        inspeccionNombre: a.inspeccionNombre?.trim() || null,
        inspeccionCelular: a.inspeccionCelular?.trim() || null,
        inspeccionHorario: a.inspeccionHorario?.trim() || null,
        atencion: typeof a.atencion === "number" ? a.atencion : null,
        atencionTemas: [...(a.atencionDestaca ?? []).map(destacaLabel), ...(a.atencionMejorar ?? []).map(mejorarLabel)].join(", ") || null,
        atencionComentario: a.atencionComentario?.trim() || null,
      };
      (a.mas ?? []).forEach((id, i) => {
        row[`mas${i + 1}`] = atributoLabel(id, cfg);
        const nota = a.notas?.[id];
        row[`nota${i + 1}`] = typeof nota === "number" ? nota : null;
      });
      (a.menos ?? []).forEach((id, i) => (row[`menos${i + 1}`] = atributoLabel(id, cfg)));
      (a.masCompra ?? []).forEach((id, i) => (row[`masCompra${i + 1}`] = withOtro(opcionLabel("masCompra", id, cfg), id, a.masCompraOtro)));
      for (const f of cfg.preguntas.competencia.filas) {
        const v = a.comparacion?.[f.id];
        row[`cmp_${f.id}`] = v ? (cfg.preguntas.competencia.valores.find((x) => x.id === v)?.label ?? v) : null;
      }
      return row;
    });
}

export async function buildValorWorkbook(items: ValorItem[], cfg: ValorConfig, users: Pick<PortalUser, "id" | "nombre">[], opts: { atencion?: boolean } = {}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Portal 360 Tyres";
  const ws = wb.addWorksheet("Respuestas", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = valorExportColumns(cfg, opts).map((c) => ({ header: c.header, key: c.key, width: c.width }));
  ws.getRow(1).font = { bold: true };
  for (const row of valorExportRows(items, cfg, users)) ws.addRow(row);
  for (const key of ["inicio", "fin"]) ws.getColumn(key).numFmt = "dd/mm/yyyy hh:mm";
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export function valorExportFileName(now: Date): string {
  return `encuesta-valor-${now.toISOString().slice(0, 10)}.xlsx`;
}
