/**
 * Corrida M — el bloque "Contactos y visitas" del Tablero (ContactosSummary): indicadores con "muestra pequeña", filas por
 * vendedor solo para el equipo, sin tablas ni nombres técnicos. Store JSON en memoria.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { completeNextAction, scheduleNextAction } from "@/lib/portal/agenda";
import { atLimaHour } from "@/lib/portal/agenda/fechas";
import { loadContactosDashboard } from "@/lib/portal/dashboard/contactos-load";
import { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import { ContactosSummary } from "./ContactosSummary";

const NOW = new Date("2026-12-11T15:00:00Z");
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/g, " ").replace(/\s+/g, " ");
const TECH = /companyId|userId|esPaso|no_contesto|cliente_cancelo|\bnull\b|undefined|NaN/;

async function world() {
  const store = JsonPortalStore.memory();
  const frank = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
  const ana = await store.upsertUser({ nombre: "Ana Prueba", whatsapp: "51900000003", rol: "vendedor" });
  const { ids } = await store.upsertCompanies([
    { ruc: "20100000001", razonSocial: "TRANSPORTES PRISMA SAC" },
    { ruc: "20100000002", razonSocial: "DELTA CARGO SAC" },
  ]);
  await store.setOwner(ids["20100000001"], frank.id);
  await store.setOwner(ids["20100000002"], ana.id);
  const user = { id: frank.id, nombre: frank.nombre, rol: frank.rol };
  const s = await scheduleNextAction(store, { companyId: ids["20100000001"], tipo: "llamar", user, dueAt: atLimaHour("2026-12-09", "10:00")!, origen: "agenda", now: atLimaHour("2026-12-08", "10:00")! });
  if (!s.ok) throw new Error(s.text);
  await completeNextAction(store, { actionId: s.action.id, user, resultado: "no_contesto", now: atLimaHour("2026-12-09", "11:00")! });
  return { store, frank };
}

describe("Tablero: bloque Contactos y visitas", () => {
  it("equipo: tarjetas, muestra pequeña, filas por vendedor y empresas sin próximo paso", async () => {
    const w = await world();
    const d = await loadContactosDashboard(w.store, { scope: { kind: "equipo" }, users: w.store.listUsers(), now: NOW });
    const html = renderToStaticMarkup(<ContactosSummary d={d} q={{}} />);
    const t = text(html);
    expect(t).toContain("Contactos hechos");
    expect(t).toContain("Contacto efectivo muestra pequeña (1)");
    expect(t).toContain("0 %");
    expect(t).toContain("Por vendedor");
    expect(t).toContain("Frank Prueba");
    expect(t).toContain("Ana Prueba");
    expect(t).toContain("Empresas sin próximo paso (2)");
    expect(t).toContain("Embudo");
    expect(html).not.toContain("<table");
    expect(t).not.toMatch(TECH);
  });

  it("vendedor: sin filas de otros vendedores; enlaces de semana conservan el vendedor elegido", async () => {
    const w = await world();
    const d = await loadContactosDashboard(w.store, { scope: { kind: "usuario", userId: w.frank.id }, users: [], now: NOW });
    const html = renderToStaticMarkup(<ContactosSummary d={d} q={{ vendedor: w.frank.id }} />);
    expect(text(html)).not.toContain("Por vendedor");
    expect(text(html)).not.toContain("Ana Prueba");
    expect(html).toContain(`/portal/tablero?vendedor=${w.frank.id}&amp;semana=`);
  });
});
