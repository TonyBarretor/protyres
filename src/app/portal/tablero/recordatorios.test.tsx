/** Corrida S — bloque "Recordatorios" del Tablero (medición): con y sin envíos, sin tablas ni texto técnico. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { hasTechText } from "@/lib/guard/user-text";
import { medicionAvisos } from "@/lib/portal/avisos/correos/medicion";
import { RecordatoriosSummary } from "./RecordatoriosSummary";

const now = new Date("2026-12-16T15:00:00Z");
const visible = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/g, " ").replace(/\s+/g, " ");

describe("RecordatoriosSummary", () => {
  it("sin envíos: el equipo ve que aún no salió ninguno; el vendedor, nada", () => {
    const m = medicionAvisos({ now, sends: [], uses: [], actions: [], appointments: [], activities: [] });
    expect(visible(renderToStaticMarkup(<RecordatoriosSummary m={m} equipo />))).toContain("Aún no se envió ningún recordatorio");
    expect(renderToStaticMarkup(<RecordatoriosSummary m={m} equipo={false} />)).toBe("");
  });

  it("con envíos: enviados por tipo, resueltas desde el correo, antes → después y las semanas", () => {
    const d = (s: string) => new Date(`${s}T15:00:00Z`);
    const send = (id: number, tipo: string, dia: string) => ({ id, userId: 1, tipo, canal: "correo" as const, dedupeKey: `k${id}`, dia, taskKeys: [], actionId: null, asunto: null, estado: "enviado" as const, providerId: null, programadoPara: null, error: null, createdAt: d(dia) });
    const m = medicionAvisos({
      now,
      sends: [send(1, "tu_dia", "2026-12-01"), send(2, "cierre", "2026-12-01"), send(3, "tu_dia", "2026-12-02")],
      uses: [{ jti: "j", userId: 1, taskKey: "na:1", accion: "hecho", resultado: "Hecho", usedAt: d("2026-12-02") }],
      actions: [],
      appointments: [],
      activities: [],
    });
    const html = renderToStaticMarkup(<RecordatoriosSummary m={m} equipo />);
    const t = visible(html);
    expect(t).toContain("Recordatorios");
    expect(t).toContain("activos desde el 01/12");
    expect(t).toMatch(/Enviados 3 Tu día: 2 · ¿Cómo te fue hoy\?: 1/);
    expect(t).toMatch(/Resueltas desde el correo 1/);
    expect(t).toContain("Atrasadas por semana");
    expect(html).not.toContain("<table");
    expect(hasTechText(t)).toBe(false);
  });
});
