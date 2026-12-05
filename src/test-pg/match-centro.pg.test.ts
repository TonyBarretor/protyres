/**
 * Corrida P — lo que Match Venta, Prospectos, "mejores" y Hoy agregaron al store, contra Postgres real (JSON = Postgres):
 *  - searchCompanies con filtro por avance del paso 1 y por tipo de cliente (confirmado o sugerido con las reglas: RUC de
 *    leasing, palabras de revendedor en la razón social, solo insumos = taller, 1 o 2 líneas sin flota = ocasional);
 *  - bestCompanies con el tipo de cliente;
 *  - matchInputs de algunas empresas, con el tipo confirmado;
 *  - las filas de Match Venta con las coordenadas del centro y el tipo confirmado;
 *  - el recálculo de una sola empresa tras confirmar su sondeo (replaceMatchResultsForCompany) y el resultado CONFIRMADO.
 */
import { SunatSchema } from "../lib/portal/sunat/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BANK, cfg, load, NOW, sale, world } from "../lib/portal/match/__fixtures__/world";
import { matchesForProduct, recalcMatchEmpresa } from "../lib/portal/match";
import { teFaltaParaAvanzar } from "../lib/portal/ui/avanzar";
import { guardarRespuestas } from "../lib/portal/sondeo/service";
import { JsonPortalStore } from "../lib/portal/store/json-portal-store";
import { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { PortalStore, TipoClienteReglas } from "../lib/portal/store/types";
import { testDbUrl, truncateAll } from "./harness";
import { bothTraces, diffTraces } from "./parity";

let pg: PgPortalStore;

beforeAll(async () => {
  await truncateAll(testDbUrl());
  pg = PgPortalStore.connect(testDbUrl());
});
afterAll(async () => {
  await pg?.close();
});

const REGLAS: TipoClienteReglas = { leasingRucs: [BANK], revendedorPalabras: ["llanta", "neumático", "tire", "reencauch", "con espacio"], ocasionalMaxLineas: 2 };
const SUNAT = SunatSchema.parse({ estadosAlerta: [], condicionesAlerta: [], condicionesAviso: [] });

async function scenario(s: PortalStore, trace: (label: string, v: unknown) => void): Promise<void> {
  const w = await world(s);
  const extra = await s.upsertCompanies([
    { ruc: "20000000801", razonSocial: "NEUMÁTICOS Y LLANTAS DEMO SAC", unidades: 0 },
    { ruc: "20000000802", razonSocial: "MAXTIRE DEMO EIRL", unidades: 3 },
    { ruc: "20000000803", razonSocial: "MATIZADOS DEMO SAC", unidades: 0 },
    { ruc: "20000000804", razonSocial: "COLEGIO DEMO", unidades: 0 },
    { ruc: "20000000805", razonSocial: "SIN NADA DEMO", unidades: 0 },
    { ruc: "20000000806", razonSocial: "TRANSPORT IRENE DEMO", unidades: 0 },
  ]);
  await s.insertSales([sale({ ruc: "20000000804", fecha: "2026-05-01", medida: "195R15", cantidad: 4 })]);
  // una línea que no es neumático para el taller: sin unidades que cuenten
  await s.upsertSaleLines([
    {
      fecha: "2026-06-01",
      ruc: "20000000803",
      razonSocial: "MATIZADOS DEMO SAC",
      medida: null,
      marca: "SIKA",
      diseno: null,
      cantidad: 2,
      precioUnitario: 50,
      total: 100,
      vendedor: "Frank",
      origen: "odoo",
      detalle: { lineKey: "F|F009-1|SIKA1|1", tipoDoc: "factura", documento: "F009-1", descripcion: "SIKAFLEX", codigoProducto: "SIKA1", tipoLinea: "otro", docCliente: "ruc", cuentaUnidades: false, excluida: false, precioUnitarioUsd: null, totalUsd: null, margenPct: null },
    },
  ]);
  const ruc = new Map<number, string>(Object.entries({ ...w.ids, ...extra.ids }).map(([r, id]) => [id!, r]));
  const rucs = (rows: { id: number }[]) => rows.map((r) => ruc.get(r.id));

  // ── tipo de cliente en la búsqueda ──
  for (const t of ["leasing", "revendedor", "taller", "ocasional", "flota", "sin_clasificar"] as const) {
    const r = await s.searchCompanies({ tipoCliente: { tipos: [t], reglas: REGLAS }, orderBy: "unidades", pageSize: 50 });
    trace(`tipo.${t}`, { rucs: rucs(r.rows).sort(), total: r.total });
  }
  await s.setTipoCliente(extra.ids["20000000805"]!, "revendedor", w.sup.id);
  await s.setTipoCliente(w.ids["20000000002"]!, "taller", w.sup.id);
  trace("tipo.confirmados", rucs((await s.searchCompanies({ tipoCliente: { tipos: ["revendedor", "taller"], reglas: REGLAS }, pageSize: 50 })).rows).sort());
  trace("tipo.vacio", (await s.searchCompanies({ tipoCliente: { tipos: [], reglas: REGLAS } })).total);
  trace("tipo.pagina2", await s.searchCompanies({ tipoCliente: { tipos: ["flota"], reglas: REGLAS }, pageSize: 2, page: 9 }).then((r) => ({ n: r.rows.length, total: r.total })));

  // ── avance del paso 1 ──
  const buses = w.ids["20000000001"]!;
  const mixta = w.ids["20000000003"]!;
  const chica = w.ids["20000000007"]!;
  await s.addPlace({ companyId: buses, tipo: "patio", direccion: "Km 38", distrito: "Lurín", lat: -12.27, lng: -76.87, origen: "ubicacion", esCentro: true });
  const ofi = await s.addPlace({ companyId: mixta, tipo: "oficina", direccion: "Av. Argentina 200", origen: "fiscal" });
  await s.markPlaceVisited(ofi.id, NOW);
  await s.addPlace({ companyId: chica, tipo: "patio", direccion: "Callao 1", origen: "escrito", esCentro: true });
  await s.addContact({ companyId: chica, nombre: "Dueño Demo", papeles: ["compra"] });
  await s.addContact({ companyId: buses, nombre: "Logística Demo", papeles: ["influye"] });
  const decisor = await s.addContact({ companyId: w.ids["20000000005"]!, nombre: "Alcalde Demo", papeles: [] });
  await s.setDecisorPrincipal(w.ids["20000000005"]!, decisor.id);
  for (const a of ["sin_ubicar", "oficina_visitada", "centro_ubicado", "decisor_identificado"] as const) {
    trace(`avance.${a}`, rucs((await s.searchCompanies({ avance: [a], pageSize: 50 })).rows).sort());
  }
  trace("avance.y.tipo", rucs((await s.searchCompanies({ avance: ["centro_ubicado", "decisor_identificado"], tipoCliente: { tipos: ["flota"], reglas: REGLAS }, pageSize: 50 })).rows).sort());
  trace("company.coords", await s.getCompany(buses).then((c) => [c?.centroLat, c?.centroLng]));

  // ── mejores con tipo ──
  await s.saveScores(
    [...ruc.keys()].map((companyId, i) => ({ companyId, score: 99 - i, nivel: "A", detalle: null })) as never,
    NOW,
  );
  const best = await s.bestCompanies({ userId: w.frank.id, activeSince: NOW, limit: 50, tipoCliente: { tipos: ["flota", "sin_clasificar"], reglas: REGLAS } });
  trace("best.defecto", { rucs: rucs(best.rows), total: best.total });
  trace("best.todos", (await s.bestCompanies({ userId: w.frank.id, activeSince: NOW, limit: 50 })).total);

  // ── Match Venta: entradas de algunas empresas, filas con coordenadas y tipo, recálculo de una empresa ──
  await load(w);
  trace("matchInputs.algunas", (await s.matchInputs([mixta, w.ids["20000000002"]!])).map((c) => [c.ruc, c.unidades, c.tipoCliente, Object.keys(c.medidas).sort()]));
  trace("matchInputs.ninguna", await s.matchInputs([]));
  const filasBuses = await s.listMatchSummaries({ companyIds: [buses] });
  trace("filas.coords", filasBuses.map((r) => [r.productCode, r.centroLat, r.centroLng, r.tipoCliente]));
  trace("filas.tipoConfirmado", (await s.listMatchSummaries({ companyIds: [w.ids["20000000002"]!] })).map((r) => [r.productCode, r.tipoCliente]));
  const frank = (await s.getUser(w.frank.id))!;
  const g = await guardarRespuestas(s, frank, mixta, [{ clave: "medidas", valor: { tipo: "medida", medidas: [{ medida: "12R22.5", unidades: 30 }] } }, { clave: "volumen", valor: { tipo: "numero", numero: 20, periodo: "mes" } }], "portal", { at: NOW });
  trace("sondeo.cambioMatch", g.ok && g.cambioMatch);
  const antes = (await s.listMatchSummaries()).filter((r) => r.companyId !== mixta).map((r) => [r.productCode, r.ruc, r.pct]);
  const r = await recalcMatchEmpresa({ store: s, companyId: mixta, cfg: cfg(), leasingRucs: [BANK], now: NOW });
  trace("recalc.empresa", r?.filas);
  trace("recalc.otras", (await s.listMatchSummaries()).filter((x) => x.companyId !== mixta).map((x) => [x.productCode, x.ruc, x.pct]).length === antes.length);
  trace(
    "recalc.mixta",
    (await s.listMatchResults({ companyIds: [mixta] })).map((x) => [x.productCode, x.pct, x.unidadesMedida, x.llantasMedida, x.detalle.fuente, x.detalle.desglose, x.detalle.confirmado, x.detalle.inferido]),
  );
  trace("recalc.otraVez", await s.replaceMatchResultsForCompany(mixta, []));
  trace("recalc.sinFilas", (await s.listMatchSummaries({ companyIds: [mixta] })).length);
  await recalcMatchEmpresa({ store: s, companyId: mixta, cfg: cfg(), leasingRucs: [BANK], now: NOW });
  const vista = await matchesForProduct(s, w.frank, "T0949", { tipo: "todos" }, { cfg: cfg(), now: NOW, sunat: SUNAT });
  trace("vista.T0949", vista.empresas.map((c) => [c.razonSocial, c.pct, c.confirmado, c.avance?.avance, c.tipoInfo?.tipo, c.tipoInfo?.sugerido]));
  for (const id of [buses, mixta, chica]) await s.setOwner(id, w.frank.id);
  const falta = await teFaltaParaAvanzar(s, w.frank);
  trace("teFalta", { total: falta.total, revisadas: falta.revisadas, items: falta.items.map((i) => [ruc.get(i.companyId), i.faltan, i.clavesFaltan, i.siguiente.texto]) });
}

describe("corrida P: Match Venta, Prospectos, mejores y Hoy (JSON = Postgres)", () => {
  it("mismas salidas observables", async () => {
    const { json, pg: p } = await bothTraces<PortalStore>(JsonPortalStore.memory(), pg, scenario);
    expect(diffTraces(json, p)).toEqual([]);
    // y lo que se espera de las reglas (no solo que coincidan)
    expect(json["tipo.leasing"]).toEqual({ rucs: [BANK], total: 1 });
    expect(json["tipo.revendedor"]).toEqual({ rucs: ["20000000801", "20000000802"], total: 2 });
    expect(json["tipo.taller"]).toEqual({ rucs: ["20000000803"], total: 1 });
    expect(json["tipo.ocasional"]).toEqual({ rucs: ["20000000804"], total: 1 });
    expect(json["tipo.sin_clasificar"]).toEqual({ rucs: ["20000000805", "20000000806"], total: 2 });
    expect(json["avance.decisor_identificado"]).toEqual(["20000000005"]);
    expect(json["avance.oficina_visitada"]).toEqual(["20000000003"]);
    expect(json["avance.centro_ubicado"]).toEqual(["20000000001", "20000000007"]);
    expect(json["recalc.otras"]).toBe(true);
  });
});
