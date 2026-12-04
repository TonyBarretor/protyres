/**
 * Corrida N — resultados de la encuesta de valor con un conjunto conocido (_test/known.ts). Los números esperados están
 * calculados a mano: 6 respuestas completas reales (R1..R6), una parcial (P7) y una de prueba (T8, excluida).
 */
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { loadValorConfig } from "./config";
import { buildValorDataset } from "./dataset";
import { buildValorWorkbook, valorExportColumns, valorExportRows } from "./export";
import { buildFindings } from "./findings";
import { choiceResult, competition, computeValorResults, importancePerformance, npsResult, participation, segmentBreakdown, valueScores, zonaDe } from "./metrics";
import { parseCompetitors } from "./competitors";
import { applySegment, insufficientText, parseSegment, segmentOptions } from "./segments";
import { FRANK, KNOWN, LUCIA, SUPER, USERS } from "./_test/known";

const cfg = loadValorConfig({ force: true });
const ds = buildValorDataset(SUPER, KNOWN);
const close = (a: number | null, b: number) => expect(a).toBeCloseTo(b, 6);

describe("conjunto y alcance por rol", () => {
  it("las de prueba nunca entran; supervisor ve todo (también el enlace general sin empresa)", () => {
    expect(ds.items.map((x) => x.r.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(ds.scope).toBe("todo");
  });
  it("el vendedor ve solo sus empresas: ni las de otro vendedor ni las sin empresa", () => {
    const f = buildValorDataset(FRANK, KNOWN);
    expect(f.items.map((x) => x.r.id)).toEqual([1, 2, 3, 4, 5]);
    expect(f.invites.map((i) => i.companyId).sort()).toEqual([1, 2, 3, 3]);
    expect(f.scope).toBe("propio");
    const l = buildValorDataset(LUCIA, KNOWN);
    expect(l.items.map((x) => x.r.id)).toEqual([7]);
    expect(l.invites.map((i) => i.companyId).sort()).toEqual([5, 7]);
  });
});

describe("participación", () => {
  it("invitados, abrieron, parciales, completas, tasa y por canal", () => {
    const p = participation(ds);
    expect(p.invitados).toBe(6); // c1 c2 c3 c5 c6 c7
    expect(p.recordatorios).toBe(1);
    expect(p.abrieron).toBe(5); // c1..c5
    expect(p.parciales).toBe(1);
    expect(p.completas).toBe(6);
    expect(p.empresasRespondieron).toBe(4); // c1 c2 c3 c4
    close(p.tasa, 50); // invitadas que respondieron: c1 c2 c3 de 6
    expect(p.general).toEqual({ completas: 1, parciales: 0, sinEmpresa: 1 });
    expect(p.empresasVariasPersonas).toBe(1);
    const by = Object.fromEntries(p.porCanal.map((c) => [c.canal, c]));
    expect(by.correo_cco).toMatchObject({ invitados: 2, abrieron: 2, respondieron: 1, parciales: 1 });
    close(by.correo_cco!.tasa, 50);
    expect(by.whatsapp).toMatchObject({ invitados: 3, abrieron: 2, respondieron: 2, parciales: 0 });
    close(by.whatsapp!.tasa, 200 / 3);
    expect(by.correo_personal).toMatchObject({ invitados: 1, abrieron: 0, respondieron: 0 });
    expect(by.correo_portal).toBeUndefined();
  });
});

describe("qué valoran", () => {
  it("puntaje = % más − % menos sobre las 6 completas, ordenado (empates: más elegido, luego la configuración)", () => {
    const s = valueScores(ds.items, cfg);
    expect(s.n).toBe(6);
    expect(s.atributos.map((a) => a.id)).toEqual(["precio", "stock", "entrega", "credito", "cpk", "garantia", "asesoria", "servicio", "vendedor", "documentos", "reencauche", "marca"]);
    const by = Object.fromEntries(s.atributos.map((a) => [a.id, a]));
    expect(by.precio).toMatchObject({ mas: 5, menos: 0 });
    close(by.precio!.puntaje, 500 / 6);
    expect(by.stock).toMatchObject({ mas: 5, menos: 1 });
    close(by.stock!.puntaje, 400 / 6);
    close(by.entrega!.puntaje, 400 / 6);
    close(by.marca!.puntaje, -500 / 6);
    close(by.reencauche!.puntaje, -50);
    close(by.asesoria!.puntaje, 0);
  });
});

describe("importancia frente a desempeño", () => {
  it("nota media solo de quienes lo eligieron; zona con al menos 5 notas", () => {
    const ip = importancePerformance(ds.items, cfg);
    const by = Object.fromEntries(ip.atributos.map((a) => [a.id, a]));
    expect(by.precio).toMatchObject({ notaN: 5, zona: "urgente" });
    close(by.precio!.nota, 2.8);
    expect(by.stock).toMatchObject({ notaN: 5, zona: "fortaleza" });
    close(by.stock!.nota, 4.6);
    expect(by.entrega).toMatchObject({ notaN: 4, zona: null }); // 4.5 pero pocas notas
    close(by.entrega!.nota, 4.5);
    expect(by.credito).toMatchObject({ notaN: 2, zona: null });
    expect(by.marca).toMatchObject({ notaN: 0, nota: null, zona: null });
  });
  it("las cuatro zonas y sus bordes (cortes de la configuración: importancia 0, nota 4)", () => {
    expect(zonaDe(10, 4.5, cfg)).toBe("fortaleza");
    expect(zonaDe(0, 4, cfg)).toBe("fortaleza");
    expect(zonaDe(10, 3.9, cfg)).toBe("urgente");
    expect(zonaDe(-0.1, 4, cfg)).toBe("no_invertir");
    expect(zonaDe(-20, 2, cfg)).toBe("indiferente");
  });
});

describe("NPS", () => {
  it("valor, distribución y motivos (la parcial con 0 no cuenta)", () => {
    const n = npsResult(ds.items);
    expect(n).toMatchObject({ n: 6, promotores: 3, pasivos: 1, detractores: 2 });
    close(n.valor, 100 / 6);
    expect(n.distribucion).toEqual([0, 0, 0, 1, 0, 0, 1, 1, 0, 1, 2]);
    expect(n.motivos.map((m) => [m.nps, m.texto])).toEqual([
      [3, "Demoró la entrega"],
      [6, "Precio alto"],
    ]);
  });
});

describe("preguntas 5, 7 y 8", () => {
  it("por qué nos eligieron (con otro), parte de la compra (en orden de escala) y qué falta para comprar más", () => {
    const p5 = choiceResult(ds.items, "primeraVez", cfg);
    expect(p5.n).toBe(6);
    expect(p5.opciones.map((o) => [o.id, o.n])).toEqual([
      ["precio", 2],
      ["stock", 1],
      ["visita", 1],
      ["credito", 1],
      ["otro", 1],
      ["recomendacion", 0],
      ["asesoria", 0],
    ]);
    close(p5.opciones[0]!.pct, 100 / 3);
    expect(p5.otros).toEqual([{ responseId: 3, texto: "Por un amigo" }]);
    const p7 = choiceResult(ds.items, "participacion", cfg, { ordenar: false });
    expect(p7.opciones.map((o) => [o.id, o.n])).toEqual([
      ["menos_cuarto", 2],
      ["cuarto_mitad", 2],
      ["mas_mitad", 1],
      ["casi_todo", 1],
    ]);
    const p8 = choiceResult(ds.items, "masCompra", cfg);
    expect(p8.n).toBe(6);
    expect(p8.opciones.slice(0, 2).map((o) => [o.id, o.n])).toEqual([
      ["precio", 3],
      ["credito", 2],
    ]);
    close(p8.opciones[0]!.pct, 50);
    expect(p8.otros).toEqual([{ responseId: 3, texto: "Visitas en provincia" }]);
  });
});

describe("competencia", () => {
  it("mejor/igual/peor por fila y proveedores y marcas agrupados", () => {
    const c = competition(ds.items, cfg);
    expect(c.filas).toEqual([
      { id: "precio", label: "Precio", mejor: 0, igual: 1, peor: 2, n: 3 },
      { id: "entrega", label: "Entrega", mejor: 2, igual: 0, peor: 0, n: 2 },
      { id: "asesoria", label: "Asesoría", mejor: 0, igual: 1, peor: 0, n: 1 },
    ]);
    expect(c.conTexto).toBe(2);
    expect(c.proveedores).toEqual([{ nombre: "Llantas del Sur", veces: 2 }]);
    expect(c.marcas).toEqual([
      { nombre: "Bridgestone", veces: 1 },
      { nombre: "Goodyear", veces: 1 },
      { nombre: "Michelin", veces: 1 },
    ]);
  });
  it("texto libre: marcas conocidas con variantes, relleno fuera, palabras comunes no son marca", () => {
    expect(parseCompetitors("le compramos a Comercial Ruedas Perú, michellin y bridgeston")).toEqual({
      marcas: ["Michelin", "Bridgestone"],
      proveedores: [{ key: "comercial ruedas peru", nombre: "Comercial Ruedas Perú" }],
    });
    expect(parseCompetitors("En general a varios").marcas).toEqual([]);
    expect(parseCompetitors("Varios").proveedores).toEqual([]);
    expect(parseCompetitors("General Tire de Llantas Norte")).toEqual({ marcas: ["General"], proveedores: [{ key: "llantas norte", nombre: "Llantas Norte" }] });
  });
});

describe("segmentos y muestra insuficiente", () => {
  it("filtra por cada dimensión; sin empresa cuenta en el total y sale como 'sin empresa'", () => {
    expect(applySegment(ds.items, parseSegment({ cargo: "dueno" })).map((x) => x.r.id)).toEqual([1, 4, 5, 7]);
    expect(applySegment(ds.items, parseSegment({ flota: "10-29" })).map((x) => x.r.id)).toEqual([1, 2, 5]);
    expect(applySegment(ds.items, parseSegment({ flota: "100+" })).map((x) => x.r.id)).toEqual([4]);
    expect(applySegment(ds.items, parseSegment({ sector: "sin_empresa" })).map((x) => x.r.id)).toEqual([6]);
    expect(applySegment(ds.items, parseSegment({ dpto: "PUNO" })).map((x) => x.r.id)).toEqual([5, 7]);
    expect(applySegment(ds.items, parseSegment({ vendedor: "1" })).map((x) => x.r.id)).toEqual([1, 2, 3, 4, 5]);
    expect(applySegment(ds.items, parseSegment({ parte: "menos_cuarto" })).map((x) => x.r.id)).toEqual([1, 4, 7]);
    expect(applySegment(ds.items, parseSegment({ cargo: "dueno", flota: "10-29" })).map((x) => x.r.id)).toEqual([1, 5]);
    const opts = segmentOptions(ds.items, "flota", { cfg, users: USERS });
    expect(opts.map((o) => [o.value, o.n])).toEqual([
      ["10-29", 3],
      ["30-99", 1],
      ["100+", 1],
      ["sin_empresa", 1],
    ]);
  });
  it("con menos de 5 completas no hay porcentajes ni puntajes, en cada segmento", () => {
    for (const [dim, values] of Object.entries({ cargo: ["dueno", "flota", "compras"], flota: ["10-29", "30-99", "100+", "sin_empresa"], dpto: ["LIMA", "PUNO", "sin_empresa"], parte: ["menos_cuarto"] })) {
      for (const v of values) {
        const res = computeValorResults(applySegment(ds.items, { [dim]: v }), cfg);
        expect(res.suficiente, `${dim}=${v}`).toBe(false);
        expect(buildFindings(res, cfg), `${dim}=${v}`).toEqual([]);
      }
    }
    const frank = computeValorResults(applySegment(ds.items, { vendedor: "1" }), cfg);
    expect(frank.n).toBe(5);
    expect(frank.suficiente).toBe(true);
    const rows = segmentBreakdown(ds.items, "vendedor", cfg, USERS);
    expect(rows.map((r) => [r.label, r.n, r.suficiente])).toEqual([
      ["Frank Rodríguez", 5, true],
      ["Lucía Paredes", 0, false],
      ["Sin empresa (enlace general)", 1, false],
    ]);
    expect(rows[0]!.top?.id).toBe("precio");
    expect(rows[1]!.nps).toBeNull();
    expect(rows[1]!.top).toBeNull();
    expect(insufficientText(1)).toBe("muestra insuficiente (1)");
    const byCargo = segmentBreakdown(ds.items, "cargo", cfg, USERS);
    expect(byCargo.every((r) => !r.suficiente && r.nps === null && r.top === null)).toBe(true);
  });
});

describe("resumen para compartir", () => {
  it("5 hallazgos en lenguaje llano, sin nombres de clientes", () => {
    const res = computeValorResults(ds.items, cfg);
    const f = buildFindings(res, cfg);
    expect(f).toHaveLength(5);
    expect(f[0]!.titulo).toBe("Lo que más pesa: precio");
    expect(f[0]!.texto).toContain("83%");
    expect(f[1]!.titulo).toBe("Nuestra fortaleza: stock de mi medida");
    expect(f[2]!.titulo).toBe("Lo urgente: precio");
    expect(f[3]!.titulo).toBe("Recomendación (NPS): +17");
    expect(f[4]!.titulo).toBe("Para que nos compren más: mejor precio");
    const all = JSON.stringify(f);
    for (const c of KNOWN.companies) expect(all).not.toContain(c.razonSocial);
    for (const w of ["ALFA", "Kallpa", "Juan", "Llantas del Sur", "Precio alto", "RESPUESTA DE PRUEBA"]) expect(all).not.toContain(w);
  });
});

describe("exportación a Excel", () => {
  it("una fila por persona (parcial incluida), columnas con etiquetas, nunca las de prueba", async () => {
    const withTest = [...ds.items, { r: KNOWN.responses[7]!, company: KNOWN.companies[5]! }];
    const rows = valorExportRows(withTest, cfg, USERS);
    expect(rows.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const buf = await buildValorWorkbook(withTest, cfg, USERS);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("Respuestas")!;
    const headers = (ws.getRow(1).values as unknown[]).slice(1);
    expect(headers).toEqual(valorExportColumns(cfg).map((c) => c.header));
    expect(headers).toContain("Más importante 1");
    expect(headers).toContain("Recomendación (0-10)");
    expect(ws.rowCount).toBe(8);
    const text = JSON.stringify(ws.getSheetValues());
    expect(text).not.toContain("RESPUESTA DE PRUEBA");
    const col = (h: string) => headers.indexOf(h) + 1;
    const r1 = ws.getRow(2);
    expect(r1.getCell(col("Razón social")).value).toBe("EMPRESA INVENTADA ALFA S.A.C.");
    expect(r1.getCell(col("Más importante 1")).value).toBe("Precio por llanta");
    expect(r1.getCell(col("Nota 360 Tyres 1 (1-5)")).value).toBe(2);
    expect(r1.getCell(col("Vendedor")).value).toBe("Frank Rodríguez");
    expect(r1.getCell(col("Tamaño de flota")).value).toBe("10 a 29");
    const r6 = ws.getRow(7);
    expect(r6.getCell(col("Enlace")).value).toBe("General");
    expect(r6.getCell(col("Empresa escrita (enlace general)")).value).toBe("Transportes Kallpa");
    expect(ws.getRow(8).getCell(col("Estado")).value).toBe("Parcial");
  });
});
