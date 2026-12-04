/**
 * Corrida O — error real de producción (25/11): "OC 5915 TE PRISMA", "OC 5915 PRISMA" y "OC 5915 TECNOLOGIAS ECOLOGICAS
 * PRISMA SAC" respondían "No encontré «5915 PRISMA» en el padrón": el número de la orden se tomaba como parte del nombre.
 * Empresas con los nombres reales del padrón (RUC de la de Frank, el de producción; la otra, inventado).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SettingsSchema, type Settings } from "../../settings";
import { JsonStore } from "../../store/json-store";
import { FakeWhatsAppClient, type OutboundMessage } from "../../whatsapp/client";
import { BotHandler } from "../../whatsapp/handler";
import type { InboundMessage } from "../../whatsapp/webhook";
import { JsonPortalStore } from "../store";
import type { PortalUser } from "../store/types";
import { findCompanies } from "./companies";
import { configureOrderBot, OC_STEP, parseOcCommand } from "./commands/oc";
import { configureReportBot } from "./report";
import { getPending } from "./state";

const settings: Settings = SettingsSchema.parse({
  company: { name: "Professional Tyres", tradeName: "360° Tyres", signatureName: "360 by Professional Tyres", taxId: "RUC: 20565716396" },
  pricing: { currency: "USD", taxPct: 18, own: { pricesIncludeTax: true, maxDiscountPct: 20, defaultDiscountPct: 0 }, provider: { marginPct: 15, pricesIncludeTax: false }, exchangeRates: { PEN: 3.75 }, stalePriceDays: 30 },
  quote: { numberFormat: "COT-{NNNN}", counterStart: 1, validityDays: 7 },
  salespeople: { "51900000001": { name: "Frank Rodríguez" } },
});
const FRANK = "51900000001";

describe("parseOcCommand: el número de orden en cualquier posición", () => {
  const cases: [string, string, string | null][] = [
    ["5915 TE PRISMA", "TE PRISMA", "5915"],
    ["5915 PRISMA", "PRISMA", "5915"],
    ["5915 TECNOLOGIAS ECOLOGICAS PRISMA SAC", "TECNOLOGIAS ECOLOGICAS PRISMA SAC", "5915"],
    ["prisma 5915", "prisma", "5915"],
    ["2359-2026 logística intermodal", "logística intermodal", "2359-2026"],
    ["logística intermodal del Perú sac 2359-2026", "logística intermodal del Perú sac", "2359-2026"],
    ["5915, Prisma.", "Prisma", "5915"],
    ["n° 5915 prisma", "prisma", "5915"],
    // 11 dígitos = RUC, no número de orden
    ["20502221796", "20502221796", null],
    ["5915 20502221796", "20502221796", "5915"],
    ["prisma", "prisma", null],
  ];
  for (const [args, empresa, numero] of cases) {
    it(`"${args}"`, () => {
      const p = parseOcCommand(args);
      expect(p.empresa.replace(/[.,]+$/, "")).toBe(empresa);
      expect(p.numero).toBe(numero);
    });
  }
});

let portal: JsonPortalStore;
let frank: PortalUser;
let ids: Record<string, number>;

beforeEach(async () => {
  portal = JsonPortalStore.memory();
  frank = await portal.upsertUser({ nombre: "Frank Rodríguez", whatsapp: FRANK, rol: "vendedor" });
  const r = await portal.upsertCompanies([
    { ruc: "20502221796", razonSocial: "TECNOLOGIAS ECOLOGICAS PRISMA SAC", unidades: 336 },
    { ruc: "20999000201", razonSocial: "PRISMA CONTRATISTAS GENERALES S.A.C.", unidades: 17 },
    { ruc: "20999000202", razonSocial: "LOGISTICA INTERMODAL DEL PERU SAC", unidades: 40 },
    { ruc: "20999000203", razonSocial: "TRANSPORTES EL PRISMA E.I.R.L.", unidades: 400 },
  ]);
  ids = r.ids as Record<string, number>;
  await portal.setOwner(ids["20502221796"]!, frank.id);
  await portal.setOwner(ids["20999000202"]!, frank.id);
});

describe("findCompanies: SAC/S.A.C., iniciales y las del vendedor primero", () => {
  it("«TECNOLOGIAS ECOLOGICAS PRISMA S.A.C.» encuentra la de razón social con SAC", async () => {
    const r = await findCompanies(portal, "TECNOLOGIAS ECOLOGICAS PRISMA S.A.C.");
    expect(r.rows.map((c) => c.ruc)).toEqual(["20502221796"]);
  });
  it("«TE PRISMA»: iniciales (TECNOLOGIAS ECOLOGICAS y también TRANSPORTES EL); la del vendedor primero", async () => {
    const r = await findCompanies(portal, "TE PRISMA", 5, { ownerUserId: frank.id });
    expect(r.rows.map((c) => c.ruc).sort()).toEqual(["20502221796", "20999000203"]);
    expect(r.rows[0]!.ruc).toBe("20502221796");
  });
  it("«PRISMA»: las del vendedor primero", async () => {
    const r = await findCompanies(portal, "PRISMA", 5, { ownerUserId: frank.id });
    expect(r.total).toBe(3);
    expect(r.rows[0]!.ruc).toBe("20502221796");
  });
});

describe("bot: los tres mensajes literales de producción", () => {
  let client: FakeWhatsAppClient;
  let bot: BotHandler;
  beforeEach(() => {
    process.env.LLM_DISABLED = "1";
    client = new FakeWhatsAppClient();
    const prices = JsonStore.memory();
    configureOrderBot({ priceStore: prices, settings });
    bot = new BotHandler({ client, store: prices, settings, portalStore: portal });
  });
  afterEach(() => {
    configureOrderBot(null);
    configureReportBot({});
    delete process.env.LLM_DISABLED;
  });
  let seq = 0;
  async function say(body: string): Promise<string> {
    const before = client.sent.length;
    const msg: InboundMessage = { id: `wamid.ocn${++seq}`, from: FRANK, timestamp: "1", type: "text", text: body, forwarded: false };
    await bot.handle(msg);
    return client.sent
      .slice(before)
      .map((m: OutboundMessage) => m.body ?? "")
      .join("\n");
  }
  for (const msg of ["OC 5915 TE PRISMA", "OC 5915 PRISMA", "OC 5915 TECNOLOGIAS ECOLOGICAS PRISMA SAC", "oc prisma 5915"]) {
    it(`"${msg}" -> pedido de TECNOLOGIAS ECOLOGICAS PRISMA con la OC 5915, sin volver a preguntarla`, async () => {
      const out = await say(msg);
      expect(out).not.toContain("en el padrón");
      expect(out).not.toMatch(/Encontré \d+ empresas/);
      expect(out).toContain("PRISMA");
      const pending = (await getPending(portal, FRANK, new Date())) as { kind?: string; companyId?: number; numero?: string | null } | null;
      expect(pending?.kind).toBe(OC_STEP);
      expect(pending?.companyId).toBe(ids["20502221796"]);
      expect(pending?.numero).toBe("5915");
    });
  }
  it("«oc 2359-2026 logística intermodal» y el mensaje real «Oc logística intermodal del Perú sac 2359-2026»", async () => {
    for (const msg of ["oc 2359-2026 logística intermodal", "Oc logística intermodal del Perú sac 2359-2026"]) {
      await say("cancelar");
      const out = await say(msg);
      expect(out).not.toContain("en el padrón");
      const pending = (await getPending(portal, FRANK, new Date())) as { companyId?: number; numero?: string | null } | null;
      expect(pending?.companyId).toBe(ids["20999000202"]);
      expect(pending?.numero).toBe("2359-2026");
    }
  });
});
