/**
 * Corrida U, sección 6 — `sin contactar` por el bot (escrito y por voz): al vendedor sus empresas sin contactar con cómo
 * agendarles; al supervisor cuántas por vendedor con el enlace a Reparto de cartera. Reloj inyectado.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JsonPortalStore } from "../store";
import { addDays } from "../ui/time";
import { parsePortalCommand, routePortal } from ".";
import { configureReportBot } from "./report";

const NOW = new Date("2026-12-17T15:00:00Z");
const FRANK = "51900000001";
const JUAN = "51900000009";
const ENV = { PORTAL_BASE_URL: "https://portal.example.pe", PORTAL_SESSION_SECRET: "test-secret-0123456789abcdef", LLM_DISABLED: "1" };
let store: JsonPortalStore;
let out: string[];
const saved = process.env.LLM_DISABLED;

beforeEach(async () => {
  process.env.LLM_DISABLED = "1";
  store = JsonPortalStore.memory();
  out = [];
  configureReportBot({ llm: null, logMessage: async () => undefined });
  const frank = await store.upsertUser({ nombre: "Frank Rodríguez", whatsapp: FRANK, rol: "vendedor" });
  await store.upsertUser({ nombre: "Juan Supervisor", whatsapp: JUAN, rol: "supervisor" });
  const { ids } = await store.upsertCompanies([
    { ruc: "20999100001", razonSocial: "ANCRO S.R.L." },
    { ruc: "20999100002", razonSocial: "MOVIL BUS S.A.C" },
  ]);
  for (const id of Object.values(ids)) {
    await store.setOwner(id, frank.id);
    await store.addActivity({ companyId: id, tipo: "nota", texto: "Juan asignó la empresa a Frank.", data: { evento: "asignacion" }, occurredAt: addDays(NOW, -8) });
  }
});

afterEach(() => {
  configureReportBot(null);
  if (saved === undefined) delete process.env.LLM_DISABLED;
  else process.env.LLM_DISABLED = saved;
});

async function send(text: string, from = FRANK): Promise<string> {
  const before = out.length;
  await routePortal({ from, text, store, now: NOW, env: ENV, reply: async (b) => void out.push(b), sendDocument: async () => undefined });
  return out.slice(before).join("\n");
}

describe("sin contactar", () => {
  it("se reconoce escrito de varias formas", () => {
    for (const t of ["sin contactar", "Sin contactar", "mis empresas sin contactar", "clientes sin contacto", "empresas asignadas sin contactar"]) expect(parsePortalCommand(t)?.name, t).toBe("sin_contactar");
  });

  it("vendedor: sus empresas, cuántos días y cómo agendarles", async () => {
    const r = await send("sin contactar");
    expect(r).toContain("📵 *Sin contactar* (2)");
    expect(r).toContain("• ANCRO");
    expect(r).toContain("asignada hace 8 días, sin ningún contacto");
    expect(r).toContain("https://portal.example.pe/portal/agenda#sin-contactar");
  });

  it("supervisor: cuántas por vendedor y el enlace a Reparto de cartera", async () => {
    const r = await send("sin contactar", JUAN);
    expect(r).toContain("• Frank Rodríguez: *2*");
    expect(r).toContain("https://portal.example.pe/portal/reparto");
  });
});
