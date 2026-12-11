/**
 * Corrida M (sección 12, puntos 3 y 7) — el bloque "Flota por marca" de la ficha con el store en memoria: columna Modelo
 * ("varios" si difiere), indicador "Modelos conocidos", el asistente (placa sugerida, "Consultar en SUNARP" como enlace al
 * sitio oficial en otra pestaña, campo con sugerencias de la marca, casilla "aplicar a todo el grupo" marcada) y las
 * tarjetas del teléfono. Quien no puede editar no ve formularios. Datos inventados.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import type { FleetVehicleInput } from "@/lib/portal/store/types";
import { groupByBrand } from "@/lib/portal/ui/fleet";
import { guardarModeloPlaca } from "@/lib/portal/vehiculo/service";

vi.mock("./modelo-actions", () => ({ guardarModeloAction: async () => undefined, importarListaAction: async () => ({ ok: false, error: "x" }) }));

const veh = (cid: number, placa: string, marca: string, anio: number): FleetVehicleInput => ({
  companyId: cid,
  placa,
  marca,
  clase: "OMNIBUS",
  anio,
  ejes: 2,
  llantas: 6,
  llantasFuente: null,
  pesoBruto: null,
  chasis: null,
  departamento: "LIMA",
  origen: "pasajeros",
  medidaProbable: "295/80R22.5",
  confianza: "media",
});

async function data(withModels: boolean) {
  const store = JsonPortalStore.memory();
  const frank = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
  const r = await store.upsertCompanies([
    { ruc: "20999000111", razonSocial: "TRANSPORTES PRUEBA BUS S.A.C.", sector: "pasajeros", departamento: "LIMA", unidades: 8 },
    { ruc: "20999000222", razonSocial: "OTRA DEMO S.A.C.", sector: "pasajeros", departamento: "LIMA", unidades: 1 },
  ]);
  const id = r.ids["20999000111"];
  await store.upsertFleet([
    ...["PBA101", "PBA102", "PBA103", "PBA104"].map((p) => veh(id, p, "MERCEDES BENZ", 2018)),
    ...["PBA201", "PBA202"].map((p) => veh(id, p, "MERCEDES BENZ", 2012)),
    ...["PBB301", "PBB302"].map((p) => veh(id, p, "VOLVO", 2019)),
    veh(r.ids["20999000222"], "OTR001", "MERCEDES BENZ", 2018),
  ]);
  await store.setOwner(id, frank.id);
  let company = (await store.getCompany(id))!;
  if (withModels) {
    // otra empresa ya registró un modelo Mercedes: sale como sugerencia
    const sup = await store.upsertUser({ nombre: "Sara", whatsapp: "51900000003", rol: "supervisor" });
    await guardarModeloPlaca(store, sup, (await store.getCompany(r.ids["20999000222"]))!, { placa: "OTR001", modelo: "O 500 RS", origen: "sunarp_usuario", aplicarGrupo: false, canal: "portal" });
    await guardarModeloPlaca(store, frank, company, { placa: "PBA101", modelo: "O 500 U", origen: "sunarp_usuario", aplicarGrupo: true, canal: "portal" });
    await guardarModeloPlaca(store, frank, company, { placa: "PBA201", modelo: "OF 1721", origen: "sunarp_usuario", aplicarGrupo: true, canal: "portal" });
    company = (await store.getCompany(id))!;
  }
  return { store, company, brands: groupByBrand(await store.fleetByBrand(id)), vehicles: await store.fleetModelView(id), sugerencias: await store.modelSuggestions(id) };
}

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("ficha: Flota por marca con modelos", () => {
  it("indicador, columna Modelo con «varios», asistente con SUNARP como enlace, sugerencias y la casilla marcada", async () => {
    const { FlotaBlock } = await import("./FlotaBlock");
    const d = await data(true);
    const html = renderToStaticMarkup(<FlotaBlock company={d.company} brands={d.brands} vehicles={d.vehicles} sugerencias={d.sugerencias} canEdit canTabla={false} />);
    const t = text(html);
    expect(t).toContain("75% Modelos conocidos 6 de 8 unidades de la flota");
    expect(t).toContain("Con 1 consulta cubres el 100% de la flota de TRANSPORTES PRUEBA BUS S.A.C. Marca");
    // Mercedes: dos modelos -> "varios"; Volvo sin modelo
    expect(html).toMatch(/<td>MERCEDES BENZ<\/td><td><span class="pt-muted">varios<\/span>/);
    expect(html).toMatch(/<td>VOLVO<\/td><td><span class="pt-muted">—<\/span>/);
    // asistente: solo el grupo sin consultar (Volvo), con su placa, el enlace y el formulario
    expect(t).toContain("1 grupo sin consultar");
    expect(t).toContain("VOLVO · OMNIBUS · 2019 · 2 ejes");
    expect(t).toContain("Placa sugerida PBB-301");
    expect(html).toContain('href="https://consultavehicular.sunarp.gob.pe/" target="_blank" rel="noopener noreferrer"');
    expect(html).toMatch(/<input type="checkbox" name="aplicarGrupo" checked=""\/>/);
    expect(t).toContain("Aplicar a todo el grupo (2 unid.) como modelo probable");
    expect(t).toContain("Importar lista de flota del cliente");
    // tarjetas del teléfono (sin tabla)
    expect(html).toContain('<ul class="vh-cards" aria-label="Flota por marca">');
    expect(t).toContain("Modelo: varios");
  });

  it("sugerencias de modelos ya registrados para la marca (también de otras empresas)", async () => {
    const d = await data(true);
    expect(d.sugerencias.filter((s) => s.marcaKey === "MERCEDESBENZ").map((s) => [s.modelo, s.vehiculos])).toEqual([
      ["O 500 U", 4],
      ["OF 1721", 2],
      ["O 500 RS", 1],
    ]);
  });

  it("sin modelos: 0% y el plan; sin permiso, ni formularios ni botón", async () => {
    const { FlotaBlock } = await import("./FlotaBlock");
    const d = await data(false);
    const html = renderToStaticMarkup(<FlotaBlock company={d.company} brands={d.brands} vehicles={d.vehicles} sugerencias={d.sugerencias} canEdit={false} canTabla={false} />);
    const t = text(html);
    expect(t).toContain("0% Modelos conocidos 0 de 8 unidades de la flota");
    expect(t).toContain("Con 3 consultas cubres el 100% de la flota de TRANSPORTES PRUEBA BUS S.A.C. Marca");
    expect(html).not.toContain("Consultar en SUNARP");
    expect(html).not.toContain("<form");
  });
});
