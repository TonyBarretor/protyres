/**
 * Corrida P, gestión — tablero de los pasos 1 y 2: conteos por vendedor y por semana, relación con el resultado con
 * "muestra insuficiente", proveedores de la competencia agrupados, filtro por tipo de cliente y exportación a Excel.
 */
import ExcelJS from "exceljs";
import { beforeAll, describe, expect, it } from "vitest";
import type { SondeoPregunta, SondeoRespuesta } from "../store/types";
import { competencia, MUESTRA_MINIMA, proveedoresDe, proveedorKey, relacionResultado, type EmpresaPasos } from "./centro";
import { buildCentroWorkbook } from "./centro-export";
import { centroFixture, NOW, type CentroFixture } from "./centro-fixture";
import { loadCentroDashboard } from "./centro-load";
import { parseTipoFiltro, tiposDe } from "./tipo-filtro";

let fx: CentroFixture;
beforeAll(async () => {
  fx = await centroFixture();
});

const defecto = () => parseTipoFiltro({}, "defecto", ["flota", "sin_clasificar"]);

describe("tablero de los pasos 1 y 2", () => {
  it("equipo: cuenta cada paso de las asignadas (Flota y Sin clasificar por defecto), por vendedor", async () => {
    const d = await loadCentroDashboard(fx.store, { scope: { kind: "equipo" }, filtro: defecto(), now: NOW });
    expect(d.asignadas).toBe(10); // F1..F6, FR, M1..M3 (L1 no tiene dueño)
    expect(d.empresas).toBe(9); // sin el revendedor
    expect(d.pasos).toEqual({ oficina: 1, centro: 3, decisor: 6, claves: 2, completo: 1 });
    expect(d.vendedores.map((v) => [v.nombre, v.empresas, v.pasos])).toEqual([
      ["Frank Prueba", 6, { oficina: 1, centro: 2, decisor: 6, claves: 2, completo: 1 }],
      ["Mia Prueba", 3, { oficina: 0, centro: 1, decisor: 0, claves: 0, completo: 0 }],
    ]);
  });

  it("por semana: cada logro en la semana en que ocurrió (lunes a domingo, Lima)", async () => {
    const d = await loadCentroDashboard(fx.store, { scope: { kind: "equipo" }, filtro: defecto(), now: NOW });
    expect(d.semanas).toHaveLength(8);
    expect(d.semanas[7]).toMatchObject({ start: "2026-11-23", end: "2026-11-29", pasos: { oficina: 0, centro: 1, decisor: 0, claves: 1, completo: 0 } });
    expect(d.semanas[6]).toMatchObject({ start: "2026-11-16", pasos: { oficina: 1, centro: 0, decisor: 1, claves: 1, completo: 1 } });
    expect(d.semanas[5]).toMatchObject({ start: "2026-11-09", pasos: { oficina: 0, centro: 1, decisor: 0, claves: 0, completo: 0 } });
    for (const w of d.semanas.slice(0, 5)) expect(Object.values(w.pasos).every((n) => n === 0)).toBe(true);
  });

  it("relación con el resultado: tasas con 5 o más empresas, muestra insuficiente con menos", async () => {
    const d = await loadCentroDashboard(fx.store, { scope: { kind: "equipo" }, filtro: defecto(), now: NOW });
    const g = Object.fromEntries(d.resultado.map((r) => [r.id, r]));
    expect(g.con_decisor).toMatchObject({ empresas: 6, cotizacion: { n: 6, si: 3, pct: 50 }, pedido: { n: 6, si: 1, pct: 17 } });
    expect(g.sin_decisor).toMatchObject({ empresas: 3, cotizacion: { pct: null }, pedido: { pct: null } });
    expect(g.con_claves).toMatchObject({ empresas: 2, cotizacion: { pct: null } });
    // F3 (actividad) y M1 (oportunidad con cotización); la de F4 tiene más de 12 meses
    expect(g.sin_claves).toMatchObject({ empresas: 7, cotizacion: { si: 2, pct: 29 }, pedido: { si: 0, pct: 0 } });
  });

  it("el límite de la muestra es 5", () => {
    const fila = (cotizada: boolean): EmpresaPasos => ({
      companyId: 1,
      ownerUserId: 1,
      tipo: "flota",
      hitos: { oficina: null, centro: null, decisor: NOW, claves: null, completo: null },
      cotizada,
      conPedido: false,
    });
    expect(MUESTRA_MINIMA).toBe(5);
    expect(relacionResultado([fila(true), fila(false), fila(false), fila(false)])[0].cotizacion.pct).toBeNull();
    expect(relacionResultado([fila(true), fila(false), fila(false), fila(false), fila(false)])[0].cotizacion.pct).toBe(20);
  });

  it("un vendedor solo ve lo suyo", async () => {
    const d = await loadCentroDashboard(fx.store, { scope: { kind: "usuario", userId: fx.mia.id }, filtro: defecto(), now: NOW });
    expect(d.empresas).toBe(3);
    expect(d.filas.map((f) => f.companyId).sort()).toEqual([fx.ids.M1, fx.ids.M2, fx.ids.M3].sort());
    expect(d.vendedores).toEqual([]);
    expect(d.competencia.proveedores.map((p) => [p.key, p.empresas])).toEqual([
      ["llantas peru", 1],
      ["neumaticos del sur", 1],
    ]);
  });

  it("filtro por tipo: todos, un tipo, y el tipo se calcula una vez (confirmado o sugerido)", async () => {
    const todos = await loadCentroDashboard(fx.store, { scope: { kind: "usuario", userId: fx.frank.id }, filtro: parseTipoFiltro({ tipo: "todos" }, "defecto"), now: NOW });
    expect(todos.empresas).toBe(7);
    expect(todos.porTipo).toEqual({ flota: 6, revendedor: 1 });
    const rev = await loadCentroDashboard(fx.store, { scope: { kind: "usuario", userId: fx.frank.id }, filtro: parseTipoFiltro({ tipo: "revendedor" }, "defecto"), now: NOW });
    expect(rev.filas.map((f) => f.companyId)).toEqual([fx.ids.FR]);
    // el revendedor usa su juego corto: con "marcas que mueve" le falta el volumen mensual
    expect(rev.pasos.claves).toBe(0);
    expect(parseTipoFiltro({ tipo: "inventado" }, "todos").tipos).toBeNull();
    expect(parseTipoFiltro({}, "defecto", ["flota", "sin_clasificar"]).tipos).toEqual(["flota", "sin_clasificar"]);
    const c = { id: 1, ruc: "20111111111", razonSocial: "TRANSPORTES X", unidades: 0, tipoCliente: "leasing" as const };
    expect(tiposDe([c, { ...c, id: 2, tipoCliente: null }], [], []).get(1)).toBe("leasing");
    expect(tiposDe([c, { ...c, id: 2, tipoCliente: null }], [], []).get(2)).toBe("sin_clasificar");
  });
});

describe("proveedores de la competencia", () => {
  it("agrupa variantes de escritura (tildes, mayúsculas, sufijos, espacios)", () => {
    for (const v of ["Llantas Perú S.A.C.", "LLANTAS PERU SAC", "llantas  peru", "Llantas Peru S. A. C.", "llantas perú sociedad anónima cerrada"]) expect(proveedorKey(v)).toBe("llantas peru");
    expect(proveedorKey("Neumáticos del Sur E.I.R.L.")).toBe("neumaticos del sur");
    expect(proveedorKey("Comercial Andina SRL")).toBe("comercial andina");
    expect(proveedorKey("SAC")).toBe("sac");
    expect(proveedoresDe("Llantas Perú, Neumáticos del Sur / Goodyear; ")).toEqual(["Llantas Perú", "Neumáticos del Sur", "Goodyear"]);
  });

  it("cuenta empresas y llantas al año (al mes × 12); sin volumen va aparte como sin dato", async () => {
    const d = await loadCentroDashboard(fx.store, { scope: { kind: "equipo" }, filtro: defecto(), now: NOW });
    const [llantas, sur] = d.competencia.proveedores;
    expect(llantas).toMatchObject({ key: "llantas peru", empresas: 3, llantasAnio: 40 * 12 + 300, sinDato: 1 });
    expect(llantas.variantes).toHaveLength(2);
    expect(sur).toMatchObject({ key: "neumaticos del sur", empresas: 1, llantasAnio: 0, sinDato: 1 });
    expect(d.competencia.empresasProveedor).toBe(3);
    expect(d.competencia.marcas.map((m) => [m.nombre, m.empresas, m.llantasAnio])).toEqual([
      ["Aeolus", 2, 780],
      ["Goodyear", 1, 480],
    ]);
  });

  it("solo cuenta las empresas pedidas y las preguntas por su clave", () => {
    const p = (id: number, clave: string, tipo: SondeoPregunta["tipo"], unidad: string | null = null): SondeoPregunta => ({
      id,
      juego: "principal",
      clave,
      texto: clave,
      ayuda: null,
      tipo,
      opciones: [],
      unidad,
      detalle: null,
      esClave: true,
      activa: true,
      orden: id,
      updatedBy: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
    const r = (companyId: number, preguntaId: number, valor: SondeoRespuesta["valor"]): SondeoRespuesta => ({ id: companyId * 10 + preguntaId, companyId, preguntaId, valor, origen: "portal", userId: null, createdAt: NOW });
    const preguntas = [p(1, "proveedor", "texto"), p(2, "volumen", "numero", "llantas al mes")];
    const out = competencia([1], preguntas, [r(1, 1, { tipo: "texto", texto: "Proveedor A" }), r(1, 2, { tipo: "numero", numero: 10 }), r(2, 1, { tipo: "texto", texto: "Proveedor A" })]);
    expect(out.proveedores).toEqual([{ key: "proveedor a", nombre: "Proveedor A", variantes: [], empresas: 1, llantasAnio: 120, sinDato: 0 }]);
  });
});

describe("exportación a Excel", () => {
  const read = async (buf: Buffer) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const rows = (name: string) => {
      const ws = wb.getWorksheet(name)!;
      const header = (ws.getRow(1).values as unknown[]).slice(1).map(String);
      const out: Record<string, unknown>[] = [];
      ws.eachRow((row, n) => {
        if (n === 1) return;
        const v = (row.values as unknown[]).slice(1);
        out.push(Object.fromEntries(header.map((h, i) => [h, v[i] ?? ""])));
      });
      return out;
    };
    return { names: wb.worksheets.map((w) => w.name), rows };
  };

  it("tres hojas: lugares, personas y sondeos (todas las empresas por defecto, incluidas las sin dueño con datos)", async () => {
    const x = await read(await buildCentroWorkbook(fx.store, { filtro: parseTipoFiltro({}, "todos") }));
    expect(x.names).toEqual(["Lugares", "Personas", "Sondeos"]);
    const lugares = x.rows("Lugares");
    expect(lugares).toHaveLength(5);
    const patio = lugares.find((l) => l["Dirección"] === "Panamericana Sur km 38")!;
    expect(patio).toMatchObject({ "Razón social": "TRANSPORTES UNO PRUEBA S.A.C.", Vendedor: "Frank Prueba", "Tipo de cliente": "Flota", "Tipo de lugar": "Patio", "Centro de compra": "Sí", "Centro principal": "Sí", Referencia: "portón azul" });
    expect(lugares.find((l) => l["Razón social"] === "EMPRESA LIBRE PRUEBA S.A.C.")).toMatchObject({ Vendedor: "Sin vendedor" });
    const personas = x.rows("Personas");
    expect(personas).toHaveLength(7);
    expect(personas.find((p) => p.Nombre === "Decisor F1")).toMatchObject({ "Celular o teléfono": "51987000111", "Papel en la compra": "Decide", "Decisor principal": "Sí" });
    expect(personas.find((p) => p.Nombre === "Carlos Llantero")).toMatchObject({ "Papel en la compra": "Usa las llantas", Vendedor: "Mia Prueba" });
    const sondeos = x.rows("Sondeos");
    const f1 = sondeos.filter((s) => s["Razón social"] === "TRANSPORTES UNO PRUEBA S.A.C.");
    expect(f1.length).toBe(fx.preguntas.filter((p) => p.juego === "principal" && p.activa).length);
    expect(f1.find((s) => s.Pregunta === "Llantas que compran")).toMatchObject({ Respuesta: "40 al mes", Clave: "Sí", "Cómo se respondió": "Nota de voz", "Quién": "Frank Prueba" });
    expect(sondeos.find((s) => s["Razón social"] === "LLANTAS DEL NORTE PRUEBA E.I.R.L.")).toMatchObject({ Cuestionario: "Sondeo de revendedor", "Tipo de cliente": "Revendedor" });
  });

  it("corrida U: la columna Sector (confirmado, sugerido con «(sugerido)» o Sin clasificar)", async () => {
    await fx.store.setSectoresSugeridos([{ companyId: fx.ids.F1, sector: "mineria", motivo: "prueba" }]);
    await fx.store.setSectorConfirmado(fx.ids.M1, "construccion", fx.mia.id);
    const x = await read(await buildCentroWorkbook(fx.store, { filtro: parseTipoFiltro({}, "todos") }));
    const lugares = x.rows("Lugares");
    expect(lugares.find((l) => l["Razón social"] === "TRANSPORTES UNO PRUEBA S.A.C.")).toMatchObject({ Sector: "Minería (sugerido)" });
    expect(lugares.find((l) => l["Razón social"] === "EMPRESA LIBRE PRUEBA S.A.C.")).toMatchObject({ Sector: "Sin clasificar" });
    expect(x.rows("Sondeos").find((r) => r["Razón social"] === "CARGA UNO MIA S.A.C.")).toMatchObject({ Sector: "Construcción" });
    await fx.store.setSectoresSugeridos([{ companyId: fx.ids.F1, sector: null, motivo: null }]);
    await fx.store.setSectorConfirmado(fx.ids.M1, null, fx.mia.id);
  });

  it("respeta el vendedor y el tipo", async () => {
    const x = await read(await buildCentroWorkbook(fx.store, { filtro: parseTipoFiltro({ tipo: "defecto" }, "todos", ["flota", "sin_clasificar"]), vendedorId: fx.mia.id }));
    expect(new Set(x.rows("Lugares").map((l) => l.Vendedor))).toEqual(new Set(["Mia Prueba"]));
    expect(x.rows("Personas").map((p) => p.Nombre)).toEqual(["Carlos Llantero"]);
    expect(new Set(x.rows("Sondeos").map((s) => s["Razón social"]))).toEqual(new Set(["CARGA UNO MIA S.A.C."]));
  });
});
