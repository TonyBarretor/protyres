/**
 * Guion de Frank con el modelo real (05/12): "Visité Labocer, hablé con Ana Torres, jefa de logística; les interesa
 * Fenixway" -> el modelo propuso la próxima acción "Seguimiento con Labocer para precisar medidas y volumen" (no se dijo)
 * y el bot preguntaba "¿Para cuándo es…?" sin dejar confirmar. Una próxima acción que no se dijo (sin fecha y sin
 * ninguna palabra de acción futura en lo dicho) no se propone.
 */
import { describe, expect, it } from "vitest";
import { reconcile, type ExtractContext, type ExtractedReport } from "./extract";

const CTX: ExtractContext = { now: new Date("2026-12-05T15:00:00Z"), vendedor: { id: 7, nombre: "Frank" }, companies: [{ id: 1, razonSocial: "LABOCER S.A.C.", ruc: "20100521734" }] };
const BASE: ExtractedReport = {
  empresa: { nombre: "Labocer" },
  tipo: "visita",
  contacto: { nombre: "Ana Torres", cargo: "jefa de logística" },
  interes: { medidas: [], marcasActuales: [], marcasInteres: ["Fenixway"], volumen: null },
  proximaAccion: { texto: "Seguimiento con Labocer para precisar medidas y volumen", fecha: null },
  etapaSugerida: "visita_realizada",
  ocurrioEn: null,
  confianza: "alta",
  faltantes: [],
} as unknown as ExtractedReport;

describe("próxima acción que no se dijo", () => {
  it("se descarta; una dicha (aunque sin fecha) se queda", () => {
    expect(reconcile(BASE, "Visité Labocer, hablé con Ana Torres, jefa de logística; les interesa Fenixway", CTX).proximaAccion).toBeNull();
    expect(reconcile({ ...BASE, proximaAccion: { texto: "Enviar cotización", fecha: null } }, "Visité Labocer; quedamos en mandarles la cotización", CTX).proximaAccion).toEqual({ texto: "Enviar cotización", fecha: null });
  });
});
