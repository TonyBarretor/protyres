/**
 * Corrida U, sección 5.2 — candidatas del store (JSON en memoria): el mejor Match de cada empresa sin dueño, las de más
 * flota del padrón aunque no hagan match, lo de SUNAT (para excluir las de baja o no habidas) y la ubicación efectiva.
 */
import { describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store/json-portal-store";
import type { MatchResultInput, SunatRecordInput } from "../store/types";
import { defaultCarteraConfig } from "./config";
import { cargarCandidatas } from "./candidatas";
import { criteriosDesde, proponerCartera } from "./proponer";

const piezas = { tipoVia: null, nombreVia: null, tipoZona: null, nombreZona: null, numero: null, interior: null, lote: null, dpto: null, manzana: null, kilometro: null };
const sunat = (ruc: string, over: Partial<SunatRecordInput> = {}): SunatRecordInput => ({
  ruc,
  encontrado: true,
  razonSocial: null,
  estado: "ACTIVO",
  condicion: "HABIDO",
  ubigeo: "150103",
  departamento: "LIMA",
  provincia: "LIMA",
  distrito: "ATE",
  direccion: "Av. Prueba 1, Ate, Lima",
  piezas,
  anexos: 0,
  fecha: "2026-11-23",
  ...over,
});

describe("cargarCandidatas", () => {
  it("Match y flota de las sin dueño; SUNAT y ubicación efectiva; la propuesta excluye la de baja", async () => {
    const store = JsonPortalStore.memory();
    const ana = await store.upsertUser({ nombre: "Ana Prueba", whatsapp: "51900000002", rol: "vendedor" });
    const { ids } = await store.upsertCompanies([
      { ruc: "20100000001", razonSocial: "MATCH ALTO SAC", departamento: "LIMA", unidades: 40 },
      { ruc: "20100000002", razonSocial: "GRANDE SIN MATCH SAC", departamento: "LIMA", unidades: 300 },
      { ruc: "20100000003", razonSocial: "DE BAJA SAC", departamento: "LIMA", unidades: 500 },
      { ruc: "20100000004", razonSocial: "CON DUENO SAC", departamento: "LIMA", unidades: 800 },
    ]);
    await store.setOwner(ids["20100000004"], ana.id);
    await store.upsertSunat([sunat("20100000001"), sunat("20100000003", { estado: "BAJA DE OFICIO" })]);
    await store.seedMatchProducts([{ code: "P1", aplicacion: null, prioridad: true }]);
    const row = (ruc: string, razonSocial: string, pct: number): MatchResultInput => ({ productCode: "P1", medida: "295/80R22.5", companyId: ids[ruc], ruc, razonSocial, tipo: "directo", pct, llantasMedida: 10, unidadesMedida: 5, podriaLlevar: 4, yaCompro: false, excluida: null, detalle: { desglose: "" } as never });
    await store.saveMatchRun({ motivo: "prueba", productos: 1, empresas: 3, filas: 3, duracionMs: 0, data: {} }, [row("20100000001", "MATCH ALTO SAC", 82), row("20100000004", "CON DUENO SAC", 95)]);

    const cands = await cargarCandidatas(store);
    const by = new Map(cands.map((c) => [c.ruc, c]));
    expect(by.has("20100000004")).toBe(false);
    expect(by.get("20100000001")).toMatchObject({ matchPct: 82, unidades: 40, departamento: "LIMA", distrito: "ATE", sunat: { estado: "ACTIVO", condicion: "HABIDO" } });
    expect(by.get("20100000002")).toMatchObject({ matchPct: null, unidades: 300 });
    expect(by.get("20100000003")?.sunat?.estado).toBe("BAJA DE OFICIO");

    // el sector del cliente (parte "sector"): confirmado en una, sugerido en otra
    await store.setSectorConfirmado(ids["20100000002"], "mineria", ana.id);
    await store.setSectoresSugeridos([{ companyId: ids["20100000001"], sector: "construccion", motivo: "prueba" }]);
    const conSector = new Map((await cargarCandidatas(store)).map((c) => [c.ruc, c.sector]));
    expect(conSector.get("20100000001")).toBe("construccion");
    expect(conSector.get("20100000002")).toBe("mineria");
    expect(conSector.get("20100000003")).toBeNull();

    const cfg = defaultCarteraConfig();
    const p = proponerCartera(cands, criteriosDesde({ cantidad: 10 }), { capacidadRestante: 20, maxPorReparto: cfg.maxPorReparto, excluirSunat: cfg.excluirSunat });
    expect(p.items.map((i) => i.razonSocial)).toEqual(["MATCH ALTO SAC", "GRANDE SIN MATCH SAC"]);
    expect(p.descartadas.sunat).toBe(1);
  });
});
