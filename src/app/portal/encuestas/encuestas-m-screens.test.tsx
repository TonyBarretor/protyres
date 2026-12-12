/**
 * Corrida M — pantallas de encuestas con el store JSON en memoria: el globo de "Encuestas" en el menú, la ficha (anonimato
 * de la atención del asesor en el HTML del vendedor, fechas de envío y respuesta, envío con y sin contacto, abrir marca
 * vista), la pestaña de entrega con indicadores y "muestra pequeña", y la página pública con la firma de postventa y la
 * pregunta de la atención. Solo se reemplazan la sesión, el store, la navegación y las server actions.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { JsonPortalStore } from "@/lib/portal/store";
import type { Company, PortalUser } from "@/lib/portal/store/types";
import { createSurveyLink, submitSurvey } from "@/lib/portal/survey/service";
import { unseenSurveyResponses } from "@/lib/portal/survey/seen";

let store: JsonPortalStore;
let user: PortalUser;
let pathname = "/portal/encuestas";

vi.mock("@/lib/portal/auth/session", async (orig) => ({ ...(await orig<object>()), requireUser: async () => user }));
vi.mock("@/lib/portal/store", async (orig) => ({ ...(await orig<object>()), getPortalStore: async () => store }));
vi.mock("@/lib/portal/store/request-memo", () => ({ requestStore: async () => store }));
vi.mock("next/navigation", () => ({ usePathname: () => pathname, redirect: () => undefined, notFound: () => undefined, useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Map() }));
vi.mock("../actions", () => ({ addContact: async () => undefined }));
vi.mock("../empresas/[id]/survey-actions", () => ({ sendSurveyAction: async () => undefined }));
vi.mock("./entrega-actions", () => ({ saveFirmaAction: async () => undefined, markAllSeenAction: async () => undefined }));
vi.mock("@/app/encuesta/[token]/actions", () => ({ submitSurveyAction: async () => undefined }));

const visible = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/g, " ").replace(/\s+/g, " ");
const NOW = new Date();

let frank: PortalUser;
let sup: PortalUser;
let admin: PortalUser;
let company: Company;

function fd(fields: Record<string, string | string[]>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const x of Array.isArray(v) ? v : [v]) f.append(k, x);
  return f;
}

async function respond(companyId: number, fields: Record<string, string | string[]>) {
  const link = (await createSurveyLink(store, { companyId, canal: "manual", now: new Date(NOW.getTime() - 86400000), vendedorId: frank.id, firma: "Dpto. de Postventa · 360 Tyres" }))!;
  await store.markSurveySent(link.survey.id, new Date(NOW.getTime() - 86400000), "manual");
  const r = await submitSurvey(store, link.token, fd(fields), NOW);
  if (!r.ok) throw new Error("no se guardó");
  return link;
}

beforeEach(async () => {
  store = JsonPortalStore.memory();
  frank = await store.upsertUser({ nombre: "Frank Rodríguez", whatsapp: "51900000001", rol: "vendedor" });
  sup = await store.upsertUser({ nombre: "Sofía Supervisora", whatsapp: "51900000003", rol: "supervisor" });
  admin = await store.upsertUser({ nombre: "Tony Admin", whatsapp: "51900000004", rol: "admin" });
  const r = await store.upsertCompanies([{ ruc: "20999999921", razonSocial: "PRISMA PRUEBA S.A.C." }]);
  await store.updateCompany(r.ids["20999999921"], { esCliente: true, ownerUserId: frank.id });
  company = (await store.getCompany(r.ids["20999999921"]))!;
});

async function ficha(u: PortalUser, sp: Record<string, string> = {}) {
  user = u;
  const { SurveyBlock } = await import("../empresas/[id]/SurveyBlock");
  return renderToStaticMarkup(await SurveyBlock({ company: (await store.getCompany(company.id))!, user: u, searchParams: sp }));
}

describe("menú: globo de Encuestas", () => {
  it("muestra el número de respuestas sin ver; sin nuevas no hay globo", async () => {
    const { Nav } = await import("../_components/Nav");
    const con = renderToStaticMarkup(<Nav encuestas encuestasSinVer={3} />);
    expect(con).toContain('class="pt-nav-globo"');
    expect(con).toContain('aria-label="3 respuestas nuevas"');
    expect(renderToStaticMarkup(<Nav encuestas encuestasSinVer={0} />)).not.toContain("pt-nav-globo");
  });
});

describe("ficha: bloque de encuestas", () => {
  it("el vendedor no ve la nota de su atención en el HTML; el supervisor sí; las dos ven cuándo se envió y respondió", async () => {
    await respond(company.id, { nps: "9", valora: ["rapidez"], satisfaccion: "5", referencia: "si", atencion: "2", atencionMejorar: ["tarda"], atencionComentario: "Nunca contesta" });
    const v = visible(await ficha(frank));
    expect(v).not.toMatch(/Atención del asesor/);
    expect(v).not.toContain("Nunca contesta");
    expect(v).not.toContain("Tarda en responder");
    expect(v).toMatch(/Enviada \d{2}\/\d{2}\/\d{4} · Respondida \d{2}\/\d{2}\/\d{4}/);
    const s = visible(await ficha(sup));
    expect(s).toContain("Atención del asesor: 2/5 (Mala)");
    expect(s).toContain("Nunca contesta");
  });

  it("abrir la ficha marca vistas las respuestas de esa empresa para ese usuario", async () => {
    await respond(company.id, { nps: "9", valora: ["rapidez"], satisfaccion: "5", referencia: "si" });
    expect((await unseenSurveyResponses(store, frank)).count).toBe(1);
    await ficha(frank);
    expect((await unseenSurveyResponses(store, frank)).count).toBe(0);
    expect((await unseenSurveyResponses(store, sup)).count).toBe(1);
  });

  it("sin contactos pide uno ahí mismo; con celular, 'Enviar por WhatsApp' de un toque", async () => {
    const sin = visible(await ficha(frank));
    expect(sin).toContain("Guardar contacto");
    expect(sin).toContain("Celular");
    await store.addContact({ companyId: company.id, nombre: "Rosa", telefono: "987654321" });
    const con = await ficha(frank);
    expect(visible(con)).toContain("Enviar por WhatsApp");
    expect(con).toContain('value="whatsapp" name="canal"');
    expect(visible(con)).toContain("Ver el mensaje antes");
    // la vista previa va firmada por postventa, sin el nombre del vendedor
    const prev = visible(await ficha(frank, { encuesta: "vista" }));
    expect(prev).toContain("Dpto. de Postventa · 360 Tyres");
    expect(prev).not.toContain("Frank Rodríguez ·");
  });
});

describe("pestaña Después de cada entrega", () => {
  it("indicadores en tarjetas con 'muestra pequeña'; atención por vendedor para el supervisor y solo la propia (sin comentarios) para el vendedor", async () => {
    await respond(company.id, { nps: "9", valora: ["rapidez"], satisfaccion: "5", referencia: "si", atencion: "2", atencionMejorar: ["tarda"], atencionComentario: "Nunca contesta" });
    const { EntregaTab } = await import("./EntregaTab");
    user = sup;
    const s = visible(renderToStaticMarkup(await EntregaTab({ user: sup })));
    for (const t of ["¿Cómo vamos?", "Respuestas", "Recomendación (NPS)", "Satisfacción con la entrega", "Autorizan ser referencia", "muestra pequeña (1)", "Lo más valorado", "Atención del vendedor", "Frank Rodríguez", "Nunca contesta"]) expect(s).toContain(t);
    expect(s).not.toContain("Resumen de encuestas");
    // el bloque técnico del envío automático solo lo ve el administrador
    expect(s).not.toContain("Envío automático");
    user = frank;
    const v = visible(renderToStaticMarkup(await EntregaTab({ user: frank })));
    expect(v).toContain("Tu atención");
    expect(v).toContain("Tarda en responder (1)");
    expect(v).not.toContain("Nunca contesta");
    expect(v).not.toContain("Firma de las encuestas");
    user = admin;
    const a = visible(renderToStaticMarkup(await EntregaTab({ user: admin })));
    expect(a).toContain("Envío automático: apagado");
    const { FirmaEditor } = await import("./EntregaTab");
    const f = visible(renderToStaticMarkup(await FirmaEditor()));
    expect(f).toContain("Firma de las encuestas");
    expect(f).toContain("Asunto: Dpto. de Postventa · 360 Tyres:");
    expect(a).toContain("Tasa de respuesta por firma");
  });
});

describe("página pública de la encuesta de entrega", () => {
  it("firmada por postventa, con la pregunta de la atención (sin el nombre del asesor) y sus ramas", async () => {
    const link = (await createSurveyLink(store, { companyId: company.id, canal: "manual", now: NOW }))!;
    const { default: Page } = await import("@/app/encuesta/[token]/page");
    const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ token: link.token }), searchParams: Promise.resolve({}) }));
    const t = visible(html);
    expect(t).toContain("Dpto. de Postventa · 360 Tyres");
    expect(t).toContain("¿Cómo califica la atención de su asesor comercial?");
    expect(t).toContain("1 · Muy mala");
    expect(t).toContain("5 · Excelente");
    expect(t).toContain("Me asesora, no solo vende");
    expect(t).toContain("Poca disponibilidad");
    expect(t).not.toContain("Frank");
    expect(html).toContain('name="atencionDestaca"');
    // ?prueba=1 se arrastra al formulario
    const prueba = renderToStaticMarkup(await Page({ params: Promise.resolve({ token: link.token }), searchParams: Promise.resolve({ prueba: "1" }) }));
    expect(prueba).toContain('name="prueba" value="1"');
    expect(visible(prueba)).toContain("Respuesta de prueba");
  });
});
