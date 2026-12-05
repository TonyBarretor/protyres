/** Corrida P — oportunidad sugerida: qué ofrecer (exacto y migración), valor de la cuenta, cada regla de argumento y proveedor ganado. */
import { describe, expect, it } from "vitest";
import { defaultMatchConfig } from "../match/config";
import type { MatchStockProduct } from "../match/stock";
import type { SondeoPregunta, SondeoRespuesta, SondeoValor } from "../store/types";
import { loadSondeoConfig } from "./config";
import { argumentosSugeridos, clientesGanados, mismoProveedor, normProveedor, ofertaStock, precioReferencia, valorCuenta } from "./oportunidad";

const prod = (code: string, size: string, available: number, model = "Modelo"): MatchStockProduct => ({
  code,
  rowId: code,
  provider: "propio",
  size,
  sizeDisplay: size,
  brand: "Fenixway",
  model,
  description: `${size} ${model}`,
  warehouses: {},
  lima: available,
  reserved: 0,
  committed: 0,
  available,
  loadedAt: "2026-11-23",
});

const cfg = defaultMatchConfig({ perfilConvencional: { "22.5": 85, "19.5": 85, "17.5": 85, default: 95 }, migracion: { tolerancia: 0.03, factor: 0.5, maxDiferenciaAnchoMm: 30 } } as never);

describe("qué ofrecer", () => {
  it("calza exacto, migración marcada (mismo aro y diámetro), lo demás no; prioritarios primero", () => {
    const stock = [prod("P1", "11R22.5", 10), prod("P2", "295/80R22.5", 40), prod("P3", "385/65R22.5", 50), prod("P4", "11R22.5", 0), prod("P5", "215/75R17.5", 30)];
    const out = ofertaStock(["11R22.5"], stock, new Set(["P2"]), cfg);
    expect(out.map((o) => [o.code, o.prioritario, o.migracionDesde])).toEqual([
      ["P2", true, "11R22.5"],
      ["P1", false, null],
    ]);
    expect(ofertaStock([], stock, new Set(), cfg)).toEqual([]);
  });
});

describe("cuánto vale la cuenta", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const sale = (fecha: string, precio: number, cantidad = 4) => ({ fecha, precioUnitario: precio, cantidad, isDemo: false, detalle: null });
  it("precio de referencia: cuartiles de lo vendido en 12 meses (sin notas de crédito ni ventas viejas)", () => {
    const p = precioReferencia("11R22.5", [sale("2026-10-01", 1000), sale("2026-09-01", 1100), sale("2026-08-01", 1200), sale("2026-07-01", 1300), sale("2026-06-01", 1400), sale("2024-01-01", 99), sale("2026-10-02", 50, -2)], now);
    expect(p).toEqual({ medida: "11R22.5", min: 1100, max: 1300, ventas: 5 });
    expect(precioReferencia("11R22.5", [sale("2026-10-01", 900)], now)).toEqual({ medida: "11R22.5", min: 900, max: 900, ventas: 1 });
    expect(precioReferencia("11R22.5", [], now)).toBeNull();
  });

  it("llantas al año × precio, como rango, ponderado por unidades; dice de dónde sale y qué medida no tiene precio", () => {
    const v = valorCuenta(
      480,
      [
        { medida: "11R22.5", unidades: null },
        { medida: "12R22.5", unidades: null },
      ],
      [{ medida: "11R22.5", min: 1000, max: 1200, ventas: 8 }, null],
    );
    expect(v).toMatchObject({ min: 480_000, max: 576_000, sinPrecio: ["12R22.5"] });
    expect(v!.texto).toBe("S/ 480,000 a S/ 576,000 al año");
    expect(v!.explicacion).toContain("480 llantas al año (lo que dijeron) × precio de referencia: 11R22.5 S/ 1,000 a S/ 1,200 por llanta (8 ventas nuestras en 12 meses)");
    const pond = valorCuenta(
      100,
      [
        { medida: "A", unidades: 3 },
        { medida: "B", unidades: 1 },
      ],
      [
        { medida: "A", min: 100, max: 100, ventas: 1 },
        { medida: "B", min: 500, max: 500, ventas: 1 },
      ],
    );
    expect(pond).toMatchObject({ min: 20_000, max: 20_000, texto: "S/ 20,000 al año" });
    expect(valorCuenta(null, [{ medida: "A", unidades: null }], [{ medida: "A", min: 1, max: 1, ventas: 1 }])).toBeNull();
  });
});

describe("argumento sugerido (config/sondeo.json)", () => {
  const reglas = loadSondeoConfig({ force: true }).argumentos;
  const claves = ["costo_km", "reencauche", "operacion", "servicio", "proveedor"];
  const preguntas = claves.map((clave, i) => ({ id: i + 1, clave })) as Pick<SondeoPregunta, "id" | "clave">[];
  const resp = (clave: string, valor: SondeoValor): Pick<SondeoRespuesta, "preguntaId" | "valor"> => ({ preguntaId: claves.indexOf(clave) + 1, valor });
  const ids = (rs: Pick<SondeoRespuesta, "preguntaId" | "valor">[], ganados: string[] = []) => argumentosSugeridos(reglas, preguntas, rs, ganados).map((a) => a.id);

  it("no mide costo por kilómetro → inspección con informe (sí lo mide → nada)", () => {
    expect(ids([resp("costo_km", { tipo: "si_no", si: false })])).toEqual(["costo_km"]);
    expect(argumentosSugeridos(reglas, preguntas, [resp("costo_km", { tipo: "si_no", si: false })], [])[0].texto).toContain("inspección con informe");
    expect(ids([resp("costo_km", { tipo: "si_no", si: true })])).toEqual([]);
  });
  it("reencaucha → resaltar el casco", () => {
    expect(ids([resp("reencauche", { tipo: "si_no", si: true })])).toEqual(["reencauche"]);
    expect(ids([resp("reencauche", { tipo: "si_no", si: false })])).toEqual([]);
  });
  it("va a provincias (o ambas) → la aplicación de carretera; local → nada", () => {
    expect(ids([resp("operacion", { tipo: "opcion", opcion: "A provincias" })])).toEqual(["provincias"]);
    expect(ids([resp("operacion", { tipo: "opcion", opcion: "Ambas" })])).toEqual(["provincias"]);
    expect(ids([resp("operacion", { tipo: "opcion", opcion: "Local" })])).toEqual([]);
  });
  it("mina u obra → la llanta para ese uso", () => {
    expect(ids([resp("servicio", { tipo: "opcion", opcion: "Mina" })])).toEqual(["mina"]);
    expect(ids([resp("servicio", { tipo: "opcion", opcion: "Pasajeros" })])).toEqual([]);
  });
  it("proveedor del que ya ganamos clientes → mencionarlo con sus nombres", () => {
    const r = [resp("proveedor", { tipo: "texto", texto: "Llantas JCH" })];
    expect(ids(r, [])).toEqual([]);
    const a = argumentosSugeridos(reglas, preguntas, r, ["TRANSPORTES GANADO SAC"]);
    expect(a.map((x) => x.id)).toEqual(["proveedor"]);
    expect(a[0].texto).toBe("Le compran a Llantas JCH: ya le ganamos clientes a ese proveedor (TRANSPORTES GANADO SAC); menciónalo.");
  });
  it("varias reglas a la vez, en el orden de la config", () => {
    expect(ids([resp("servicio", { tipo: "opcion", opcion: "Mina" }), resp("costo_km", { tipo: "si_no", si: false }), resp("reencauche", { tipo: "si_no", si: true })])).toEqual(["costo_km", "reencauche", "mina"]);
  });
});

describe("ya le ganamos clientes a ese proveedor", () => {
  it("compara sin tildes, mayúsculas ni forma societaria; solo otras empresas que son clientes", () => {
    expect(normProveedor("Llantas JCH S.A.C.")).toBe("llantas jch");
    expect(mismoProveedor("JCH", "Llantas JCH SAC")).toBe(false); // muy corto para contenerse
    expect(mismoProveedor("Neumáticos Lima", "NEUMATICOS LIMA E.I.R.L.")).toBe(true);
    expect(mismoProveedor("Maxtire", "Maxtire Perú")).toBe(true);
    const preguntas = [{ id: 3, clave: "proveedor" }];
    const respuestas = [
      { companyId: 1, preguntaId: 3, valor: { tipo: "texto", texto: "Neumáticos Lima" } as SondeoValor },
      { companyId: 2, preguntaId: 3, valor: { tipo: "texto", texto: "neumaticos lima sac" } as SondeoValor },
      { companyId: 3, preguntaId: 3, valor: { tipo: "texto", texto: "Neumaticos Lima" } as SondeoValor },
      { companyId: 4, preguntaId: 3, valor: { tipo: "texto", texto: "Otro" } as SondeoValor },
    ];
    const empresas = [
      { id: 1, razonSocial: "YO SAC", esCliente: true },
      { id: 2, razonSocial: "CLIENTE DOS SAC", esCliente: true },
      { id: 3, razonSocial: "PROSPECTO TRES SAC", esCliente: false },
      { id: 4, razonSocial: "CLIENTE CUATRO SAC", esCliente: true },
    ];
    expect(clientesGanados(1, "Neumáticos Lima", preguntas, respuestas, empresas)).toEqual(["CLIENTE DOS SAC"]);
    expect(clientesGanados(1, null, preguntas, respuestas, empresas)).toEqual([]);
  });
});
