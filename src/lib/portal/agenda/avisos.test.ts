import { describe, expect, it } from "vitest";
import { avisosDeEncuestas } from "./avisos";

const base = { kind: "entrega" as const, responseId: 7, companyId: 12, empresa: "PRISMA", at: new Date("2026-12-10T15:00:00Z"), grupo: null, atencion: null, motivo: null };

describe("avisos de la Agenda: respuestas de encuesta sin ver", () => {
  it("una respuesta nueva es una tarjeta con el texto de la encuesta y el botón a la ficha", () => {
    const [a] = avisosDeEncuestas([{ ...base, recomendacion: 9, valora: ["Rapidez de atención"], atenderHoy: false }]);
    expect(a).toMatchObject({ key: "encuesta:entrega:7", titulo: "PRISMA respondió la encuesta: recomendación 9, valora Rapidez de atención", estado: "Nueva", tono: "aviso", accion: { href: "/portal/empresas/12", label: "Ver respuesta" } });
  });
  it("un detractor va primero, en rojo y con 'Atender hoy'", () => {
    const avisos = avisosDeEncuestas([
      { ...base, responseId: 1, recomendacion: 9, valora: [], atenderHoy: false },
      { ...base, responseId: 2, empresa: "CIVA", recomendacion: 3, valora: [], atenderHoy: true, motivo: "Detractor (3)" },
    ]);
    expect(avisos.map((a) => a.key)).toEqual(["encuesta:entrega:2", "encuesta:entrega:1"]);
    expect(avisos[0]).toMatchObject({ estado: "Atender hoy", tono: "urgente", detalle: "Detractor (3)" });
  });
  it("sin empresa no hay botón", () => {
    expect(avisosDeEncuestas([{ ...base, companyId: null, recomendacion: 8, valora: [], atenderHoy: false }])[0]!.accion).toBeNull();
  });
});
