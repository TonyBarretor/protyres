/**
 * Corrida T (hallazgo de la parte C, no reproducido): "libre sin dueño" no habría encontrado «LIBRE SIN DUENO». La
 * búsqueda y el intérprete ya tratan la ñ como n en los dos sentidos: estas pruebas lo dejan fijo.
 */
import { describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store";
import { companyKey, findCompanies } from "./companies";

describe("búsqueda de empresas: ñ = n", () => {
  it("«dueño» encuentra DUENO y «dueno» encuentra DUEÑO", async () => {
    const store = JsonPortalStore.memory();
    await store.upsertCompanies([
      { ruc: "20100000011", razonSocial: "LIBRE SIN DUENO S.A.C." },
      { ruc: "20100000012", razonSocial: "TRANSPORTES PEÑA HERMANOS S.A.C." },
    ]);
    expect(companyKey("Peña")).toBe(companyKey("Pena"));
    expect((await findCompanies(store, "libre sin dueño")).rows.map((c) => c.ruc)).toEqual(["20100000011"]);
    expect((await findCompanies(store, "pena hermanos")).rows.map((c) => c.ruc)).toEqual(["20100000012"]);
    expect((await findCompanies(store, "peña hermanos")).rows.map((c) => c.ruc)).toEqual(["20100000012"]);
  });
});

describe("intérprete: las palabras que «dijo» el vendedor tratan la ñ como n", () => {
  it("el modelo devuelve «LIBRE SIN DUENO» (de la lista de empresas) para «me quiero quedar con libre sin dueño»", async () => {
    const { wordsSaid } = await import("./interprete/validar");
    expect(wordsSaid("LIBRE SIN DUENO", "me quiero quedar con libre sin dueño")).toBe(true);
    expect(wordsSaid("TRANSPORTES PEÑA", "agéndale a transportes pena")).toBe(true);
  });
});
