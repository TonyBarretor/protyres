/**
 * Corrida P — en /portal/encuestas: filtro por tipo de cliente (invitaciones y resultados) y los datos de personas fuera de
 * las exportaciones del vendedor (el Excel de invitaciones y el de respuestas). En pantalla, el vendedor sigue invitando
 * por contacto igual que antes.
 */
import ExcelJS from "exceljs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import type { PortalUser } from "@/lib/portal/store/types";
import { loadValorConfig } from "@/lib/portal/survey/valor/config";
import { FX_ENV, FX_RUC, inviteFixture, type InviteFixture } from "@/lib/portal/survey/valor/invites.fixture";
import { filterInviteRows, loadInviteData, parseInviteFilter } from "@/lib/portal/survey/valor/invites";
import { seedValorDemo, type ValorDemo } from "@/lib/portal/survey/valor/fixture";
import { JsonPortalStore as Store } from "@/lib/portal/store/json-portal-store";

let store: JsonPortalStore;
let user: PortalUser | null;

vi.mock("@/lib/portal/auth/session", async (orig) => ({ ...(await orig<object>()), requireUser: async () => user, getCurrentUser: async () => user }));
vi.mock("@/lib/portal/store", () => ({ getPortalStore: async () => store }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, replace: () => undefined }),
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/g, " ").replace(/\s+/g, " ");

let inv: InviteFixture;
let valor: { store: JsonPortalStore; demo: ValorDemo };

beforeAll(async () => {
  for (const [k, v] of Object.entries(FX_ENV)) vi.stubEnv(k, v);
  delete process.env.ANTHROPIC_API_KEY;
  inv = await inviteFixture();
  await inv.store.setTipoCliente(inv.ids.beta, "revendedor", inv.sup.id);
  const vs = Store.memory();
  valor = { store: vs, demo: await seedValorDemo(vs) };
});

async function exportInvites(u: PortalUser, ids: number[]) {
  store = inv.store;
  user = u;
  const { POST } = await import("./invitaciones/exportar/route");
  const form = new FormData();
  form.set("ids", ids.join(","));
  form.set("formato", "xlsx");
  const res = await POST(new Request("http://localhost/portal/encuestas/invitaciones/exportar", { method: "POST", body: form }));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await res.arrayBuffer());
  const ws = wb.getWorksheet("Invitaciones")!;
  const header = (ws.getRow(1).values as unknown[]).slice(1).map(String);
  const rows: Record<string, string>[] = [];
  ws.eachRow((r, n) => {
    if (n > 1) rows.push(Object.fromEntries(header.map((h, i) => [h, String((r.values as unknown[])[i + 1] ?? "")])));
  });
  return rows;
}

describe("invitaciones", () => {
  it("el Excel del vendedor no lleva personas: una fila por cliente con su enlace y el saludo general", async () => {
    const rows = await exportInvites(inv.frank, [inv.ids.alfa, inv.ids.beta]);
    expect(rows.map((r) => r.RUC).sort()).toEqual([FX_RUC.alfa, FX_RUC.beta]);
    for (const r of rows) {
      expect(r.Contacto).toBe("");
      expect(r.Correo).toBe("");
      expect(r.Celular).toBe("");
      expect(r.Enlace).toMatch(/^https:\/\/portal\.ejemplo\.pe\//);
    }
    expect(JSON.stringify(rows)).not.toMatch(/Ana Alfa|Luis Alfa|Berta|987654321|ana@alfa/);
  });

  it("el del supervisor sigue con una fila por contacto", async () => {
    const rows = await exportInvites(inv.sup, [inv.ids.alfa]);
    expect(rows.map((r) => r.Contacto)).toEqual(["Ana Alfa", "Luis Alfa"]);
    expect(rows[0].Correo).toBe("ana@alfa.example");
  });

  it("en pantalla el vendedor sigue viendo a quién invitar (WhatsApp y correo por contacto)", async () => {
    store = inv.store;
    user = inv.frank;
    const { InvitacionesTab } = await import("./InvitacionesTab");
    const html = renderToStaticMarkup(await InvitacionesTab({ user: inv.frank, searchParams: { tab: "invitaciones" } }));
    expect(html).toContain("Ana Alfa");
    expect(html).toContain("ana@alfa.example");
    expect(html).toMatch(/wa\.me\/51987654321/);
  });

  it("filtro por tipo de cliente (confirmado o sugerido)", async () => {
    const { rows } = await loadInviteData(inv.store, inv.sup, { env: FX_ENV, cfg: loadValorConfig({ force: true }) });
    expect(Object.fromEntries(rows.map((r) => [r.ruc, r.tipo]))).toEqual({ [FX_RUC.alfa]: "flota", [FX_RUC.beta]: "revendedor", [FX_RUC.gamma]: "flota", [FX_RUC.delta]: "flota" });
    expect(filterInviteRows(rows, parseInviteFilter({ tipo: "revendedor" })).map((r) => r.ruc)).toEqual([FX_RUC.beta]);
    expect(filterInviteRows(rows, parseInviteFilter({ tipo: "nada" }))).toHaveLength(4);
    store = inv.store;
    user = inv.sup;
    const { InvitacionesTab } = await import("./InvitacionesTab");
    const html = renderToStaticMarkup(await InvitacionesTab({ user: inv.sup, searchParams: { tab: "invitaciones", tipo: "revendedor" } }));
    expect(html).toMatch(/<option value="revendedor" selected="">Revendedor<\/option>/);
    expect(html).toContain("BETA CARGA");
    expect(html).not.toContain("TRANSPORTES ALFA");
  });
});

describe("resultados de la encuesta de valor", () => {
  async function download(u: PortalUser) {
    store = valor.store;
    user = u;
    const { GET } = await import("./exportar/route");
    const res = await GET(new Request("http://localhost/portal/encuestas/exportar"));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    const ws = wb.getWorksheet("Respuestas")!;
    const header = (ws.getRow(1).values as unknown[]).slice(1).map(String);
    const col = (h: string) => (ws.getColumn(header.indexOf(h) + 1).values as unknown[]).slice(2).filter((v) => v !== null && v !== undefined && v !== "");
    return { col, rows: ws.rowCount - 1 };
  }

  it("el Excel del vendedor no trae el nombre ni el celular de la inspección; el del supervisor sí", async () => {
    const sup = await download(valor.demo.users.supervisor);
    expect(sup.col("Nombre (inspección)").length).toBeGreaterThan(0);
    expect(sup.col("Celular (inspección)").length).toBeGreaterThan(0);
    const frank = await download(valor.demo.users.frank);
    expect(frank.rows).toBeGreaterThan(0);
    expect(frank.col("Nombre (inspección)")).toEqual([]);
    expect(frank.col("Celular (inspección)")).toEqual([]);
    expect(frank.col("Horario (inspección)").length).toBeGreaterThan(0);
  });

  it("filtro por tipo de cliente en los resultados (y en el enlace de exportación)", async () => {
    store = valor.store;
    const u = valor.demo.users.supervisor;
    user = u;
    const first = valor.demo.companyIds[0];
    await valor.store.setTipoCliente(first, "revendedor", u.id);
    const { ResultadosTab } = await import("./resultados/ResultadosTab");
    const html = renderToStaticMarkup(await ResultadosTab({ user: u, searchParams: { tab: "resultados", tipo: "revendedor" } }));
    const t = text(html);
    expect(html).toContain('name="tipo"');
    expect(t).toContain("Tipo de cliente: Revendedor");
    expect(html).toContain("/portal/encuestas/exportar?tipo=revendedor");
    const todos = text(renderToStaticMarkup(await ResultadosTab({ user: u, searchParams: { tab: "resultados" } })));
    expect(todos).toMatch(/Flota \(\d+\)/);
  });
});
