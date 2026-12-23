/**
 * Corrida T (parte C, 2e) — aprender de lo no entendido: agrupar por texto (más frecuentes primero), los errores de
 * transcripción aparte, "enseñar" (vocabulario + filas marcadas) y la confirmación una sola vez. Store JSON en memoria.
 */
import { describe, expect, it } from "vitest";
import { findPurposeCap } from "../../../guard/usage";
import { JsonPortalStore } from "../../store";
import { agruparNoEntendidos, cargarNoEntendidos, claveTexto, ensenar, pareceTranscripcion, terminoDe } from "./aprender";

const NOW = new Date("2026-12-22T15:00:00Z");
const at = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

async function seeded() {
  const s = JsonPortalStore.memory();
  const frank = await s.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
  const otro = await s.upsertUser({ nombre: "Otro Prueba", whatsapp: "51900000003", rol: "vendedor" });
  await s.addNoEntendido({ userId: frank.id, phone: "51900000001", texto: "¿Qué hay pa hoy?", resolucion: "sugerencias", at: at(5) });
  await s.addNoEntendido({ userId: otro.id, phone: "51900000003", texto: "que hay pa hoy", resolucion: "comando", comando: "agenda", at: at(2) });
  await s.addNoEntendido({ userId: frank.id, phone: "51900000001", texto: "Qué hay pa hoy", resolucion: "comando", comando: "agenda", at: at(1) });
  await s.addNoEntendido({ userId: frank.id, phone: "51900000001", texto: "estado de seta bus", voz: true, transcripcion: true, resolucion: "nada", at: at(3) });
  await s.addNoEntendido({ userId: frank.id, phone: "51900000001", texto: "algo viejo", resolucion: "nada", at: at(24 * 40) });
  return { s, frank, otro };
}

describe("agrupar", () => {
  it("por texto sin tildes ni signos; más frecuentes primero; vendedores distintos; lo último propuesto", async () => {
    const { s } = await seeded();
    const g = agruparNoEntendidos(await s.listNoEntendidos());
    expect(g[0]).toMatchObject({ clave: "que hay pa hoy", texto: "Qué hay pa hoy", veces: 3, vendedores: 2, comando: "agenda", resolucion: "comando" });
    expect(claveTexto("¿Dónde QUEDA  zbuss?")).toBe("donde queda zbuss");
    expect(terminoDe("¿Qué hay pa hoy?")).toBe("Qué hay pa hoy");
  });

  it("la pantalla: los últimos 30 días y los de transcripción aparte", async () => {
    const { s } = await seeded();
    const p = await cargarNoEntendidos(s, { now: NOW });
    expect(p.escritos.map((g) => g.clave)).toEqual(["que hay pa hoy"]);
    expect(p.transcripcion.map((g) => g.clave)).toEqual(["estado de seta bus"]);
    expect(p.total).toBe(4);
  });
});

describe("enseñar", () => {
  it("guarda el término en el vocabulario y marca las filas", async () => {
    const { s, frank } = await seeded();
    const g = agruparNoEntendidos(await s.listNoEntendidos())[0];
    const r = await ensenar(s, { ids: g.ids, termino: g.texto, significado: "agenda", by: frank.id, at: NOW });
    expect(r).toEqual({ ok: true, mensaje: "Aprendido: «Qué hay pa hoy» = «agenda» (3 mensajes)." });
    expect((await s.listVocabulary()).map((v) => [v.term, v.meaning])).toEqual([["Qué hay pa hoy", "agenda"]]);
    const after = agruparNoEntendidos(await s.listNoEntendidos())[0];
    expect(after.ensenadoComo).toBe("agenda");
  });

  it("sin término, sin significado o iguales: no guarda", async () => {
    const { s } = await seeded();
    expect((await ensenar(s, { ids: [1], termino: " ", significado: "agenda", by: null, at: NOW })).ok).toBe(false);
    expect((await ensenar(s, { ids: [1], termino: "hoy", significado: "", by: null, at: NOW })).ok).toBe(false);
    expect((await ensenar(s, { ids: [1], termino: "¿Agenda?", significado: "agenda", by: null, at: NOW })).ok).toBe(false);
    expect(await s.listVocabulary()).toEqual([]);
  });

  it("la confirmación se guarda una sola vez", async () => {
    const { s } = await seeded();
    expect((await s.setNoEntendidoConfirmado(1, true))?.confirmado).toBe(true);
    expect(await s.setNoEntendidoConfirmado(1, false)).toBeNull();
    expect((await s.listNoEntendidos()).find((r) => r.id === 1)?.confirmado).toBe(true);
  });
});

describe("transcripción", () => {
  it("un nombre que suena a una empresa del vendedor sin estar escrito tal cual", async () => {
    const s = JsonPortalStore.memory();
    const u = await s.upsertUser({ nombre: "Frank", whatsapp: "51900000001", rol: "vendedor" });
    const { ids } = await s.upsertCompanies([{ ruc: "20999300055", razonSocial: "TRANSPORTES ZBUSS S.A.C.", sector: "pasajeros", departamento: "LIMA", unidades: 40, llantasPiso: 240 }]);
    await s.setOwner(ids["20999300055"], u.id);
    expect(await pareceTranscripcion(s, u.id, "estado de septa bus")).toBe(true);
    expect(await pareceTranscripcion(s, u.id, "estado de zbuss")).toBe(false);
    expect(await pareceTranscripcion(s, u.id, "qué tengo para hoy")).toBe(false);
  });
});

describe("tope diario del intérprete (guard/usage.ts)", () => {
  const row = (phone: string, purpose: string, llmCalls: number) => ({ phone, purpose, llmCalls, inputTokens: 0, outputTokens: 0, audioCalls: 0, audioSeconds: 0, costUsd: 0 });
  it("cuenta solo su propósito, por usuario y global", () => {
    const caps = { porUsuario: 2, global: 3 };
    expect(findPurposeCap([row("1", "reporte", 50)], "1", "interprete", caps)).toBeNull();
    expect(findPurposeCap([row("1", "interprete", 2)], "1", "interprete", caps)).toMatchObject({ scope: "usuario", used: 2, limit: 2 });
    expect(findPurposeCap([row("1", "interprete", 1), row("2", "interprete", 2)], "1", "interprete", caps)).toMatchObject({ scope: "global", used: 3 });
    expect(findPurposeCap([row("1", "interprete", 1)], "1", "interprete", caps)).toBeNull();
  });
});
