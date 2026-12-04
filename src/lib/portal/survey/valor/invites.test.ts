/**
 * Corrida N, punto 3 — invitaciones a la encuesta de valor: lista de clientes reales por rol, filtros, estados, CCO,
 * mailto, Excel/CSV de combinación con enlaces personales, WhatsApp, recordatorio y "marcar como invitados".
 */
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { hashSurveyToken } from "../tokens";
import { loadValorConfig } from "./config";
import { ccoGroups, ccoWarning, fillTemplate, greeting, inviteTemplate, mailtoHref, peruMobile, whatsappUrl } from "./invite-texts";
import { FX_ENV, FX_RUC, inviteFixture } from "./invites.fixture";
import {
  contactCoverage,
  directSendEnabled,
  ensureValueLinksBatch,
  filterInviteRows,
  inviteProgress,
  inviteSigner,
  loadInviteData,
  markInvited,
  markInvitedMessage,
  mergeCsv,
  mergeRows,
  mergeXlsx,
  parseInviteFilter,
  rowEmails,
  sendDirectInvites,
} from "./invites";
import { ensureValueLink } from "./tokens";

const NOW = new Date("2026-12-04T15:00:00Z");
const DAY = 86_400_000;
const cfg = loadValorConfig({ force: true });
const load = (f: Awaited<ReturnType<typeof inviteFixture>>, user = f.sup, opts: { now?: Date; withLinks?: boolean } = {}) =>
  loadInviteData(f.store, user, { now: opts.now ?? NOW, env: FX_ENV, cfg, withLinks: opts.withLinks });

describe("lista de clientes reales", () => {
  it("supervisor: las empresas con ventas reales; sin demo, sin leasing, sin DNI; los RUC fuera del portal aparte", async () => {
    const f = await inviteFixture();
    const d = await load(f);
    expect(d.rows.map((r) => r.ruc)).toEqual([FX_RUC.beta, FX_RUC.delta, FX_RUC.gamma, FX_RUC.alfa]);
    expect(d.sinEmpresa.map((r) => r.ruc)).toEqual([FX_RUC.fuera]);
    expect(d.otrosDocumentos).toBe(1);
    const alfa = d.rows.find((r) => r.ruc === FX_RUC.alfa)!;
    expect(alfa.ownerName).toBe("Frank Prueba");
    expect(alfa.ultimaCompra).toBe("2026-11-20");
    expect(alfa.contacts.map((c) => c.celular)).toEqual(["51987654321", "51912345678"]);
  });
  it("vendedor: solo las suyas (y nada de los RUC fuera del portal); técnico: nada", async () => {
    const f = await inviteFixture();
    const frank = await load(f, f.frank);
    expect(frank.rows.map((r) => r.ruc).sort()).toEqual([FX_RUC.alfa, FX_RUC.beta]);
    expect(frank.sinEmpresa).toEqual([]);
    expect((await load(f, f.rosa)).rows.map((r) => r.ruc)).toEqual([FX_RUC.gamma]);
    expect((await load(f, f.tec)).rows).toEqual([]);
  });
  it("filtros: vendedor, tamaño de flota, última compra, departamento, texto", async () => {
    const f = await inviteFixture();
    const { rows } = await load(f);
    const by = (sp: Record<string, string>) => filterInviteRows(rows, parseInviteFilter(sp), NOW).map((r) => r.ruc).sort();
    expect(by({ vendedor: String(f.frank.id) })).toEqual([FX_RUC.alfa, FX_RUC.beta]);
    expect(by({ vendedor: "sin" })).toEqual([FX_RUC.delta]);
    expect(by({ flota: "menor" })).toEqual([FX_RUC.delta]);
    expect(by({ flota: "10-29" })).toEqual([FX_RUC.alfa]);
    expect(by({ flota: "30-99" })).toEqual([FX_RUC.beta]);
    expect(by({ flota: "100+" })).toEqual([FX_RUC.gamma]);
    expect(by({ compra: "3" })).toEqual([FX_RUC.alfa, FX_RUC.delta]);
    expect(by({ compra: "6" })).toEqual([FX_RUC.alfa, FX_RUC.beta, FX_RUC.delta]);
    expect(by({ compra: "antes" })).toEqual([FX_RUC.gamma]);
    expect(by({ dep: "lima" })).toEqual([FX_RUC.alfa, FX_RUC.gamma]);
    expect(by({ q: "beta" })).toEqual([FX_RUC.beta]);
    expect(by({ q: "99999903" })).toEqual([FX_RUC.gamma]);
    expect(by({ flota: "nada", compra: "x" })).toHaveLength(4);
  });
  it("orden por razón social con los números en orden natural (2 antes que 10)", async () => {
    const f = await inviteFixture();
    const { ids } = await f.store.upsertCompanies([
      { ruc: "20888000010", razonSocial: "ZETA 10 S.A.C." },
      { ruc: "20888000002", razonSocial: "ZETA 2 S.A.C." },
    ]);
    await f.store.insertSales(Object.keys(ids).map((ruc) => ({ fecha: "2026-11-01", ruc, cantidad: 1, origen: "excel" })));
    expect((await load(f)).rows.slice(-2).map((r) => r.razonSocial)).toEqual(["ZETA 2 S.A.C.", "ZETA 10 S.A.C."]);
  });
  it("cuántos tienen correo o celular y cuántos no", async () => {
    const f = await inviteFixture();
    expect(contactCoverage((await load(f)).rows)).toEqual({ clientes: 4, conContacto: 2, sinContacto: 2, conCorreo: 2, conCelular: 1 });
  });
});

describe("estados", () => {
  it("sin invitar -> invitado -> abrió -> parcial -> respondió; las respuestas y aperturas de prueba no cuentan", async () => {
    const f = await inviteFixture();
    const estado = async () => (await load(f)).rows.find((r) => r.ruc === FX_RUC.alfa)!.estado;
    expect(await estado()).toBe("sin_invitar");
    await markInvited(f.store, f.sup, { companyIds: [f.ids.alfa], canal: "correo_cco", tipo: "invitacion", now: NOW });
    expect(await estado()).toBe("invitado");
    const link = await ensureValueLink(f.store, f.ids.alfa, { env: FX_ENV });
    // una respuesta de prueba (usuario del portal) no mueve el estado
    await f.store.createValueResponse({ origen: "empresa", linkId: link.link.id, companyId: f.ids.alfa, respondentHash: "p1", esPrueba: true, pruebaMotivo: "sesion" });
    expect(await estado()).toBe("invitado");
    await f.store.markValueLinkOpened(link.link.id, NOW);
    expect(await estado()).toBe("abrio");
    const r = await f.store.createValueResponse({ origen: "empresa", linkId: link.link.id, companyId: f.ids.alfa, respondentHash: "r1", answers: { cargo: "dueno" } });
    expect(await estado()).toBe("parcial");
    await f.store.saveValueResponse(r.id, { answers: { mas: ["precio", "stock", "credito"], nps: 9 }, completar: true }, NOW);
    expect(await estado()).toBe("respondio");
    const p = inviteProgress((await load(f)).rows);
    expect(p).toMatchObject({ clientes: 4, invitados: 1, abrieron: 1, respondieron: 1, tasa: 100 });
  });
  it("una respuesta de prueba completa sola deja la empresa sin invitar", async () => {
    const f = await inviteFixture();
    await f.store.createValueResponse({ origen: "empresa", companyId: f.ids.gamma, respondentHash: "t1", esPrueba: true });
    expect((await load(f)).rows.find((r) => r.ruc === FX_RUC.gamma)!.estado).toBe("sin_invitar");
  });
});

describe("marcar como invitados y recordatorio", () => {
  it("registra fecha, canal, tipo y usuario; el vendedor no marca empresas ajenas", async () => {
    const f = await inviteFixture();
    const r = await markInvited(f.store, f.frank, { companyIds: [f.ids.alfa, f.ids.gamma], canal: "whatsapp", tipo: "invitacion", now: NOW });
    expect(r).toEqual({ registradas: 1, omitidas: 1 });
    const inv = await f.store.listValueInvites();
    expect(inv).toHaveLength(1);
    expect(inv[0]).toMatchObject({ companyId: f.ids.alfa, canal: "whatsapp", tipo: "invitacion", userId: f.frank.id, createdAt: NOW });
    const row = (await load(f, f.frank)).rows.find((x) => x.companyId === f.ids.alfa)!;
    expect(row.invitadoAt).toEqual(NOW);
    expect(row.invitadoCanal).toBe("whatsapp");
  });
  it("mensaje del resultado, en singular y plural", () => {
    expect(markInvitedMessage({ registradas: 1, omitidas: 0 }, "invitacion")).toBe("1 cliente marcado como invitado.");
    expect(markInvitedMessage({ registradas: 56, omitidas: 0 }, "invitacion")).toBe("56 clientes marcados como invitados.");
    expect(markInvitedMessage({ registradas: 2, omitidas: 1 }, "recordatorio")).toBe("2 recordatorios registrados (1 sin registrar: ya tenía su recordatorio o no es de su cartera).");
    expect(markInvitedMessage({ registradas: 0, omitidas: 3 }, "recordatorio")).toBe("0 recordatorios registrados (3 sin registrar: ya tenían su recordatorio o no son de su cartera).");
  });
  it("a los 5 días aparece en 'Invitados sin responder'; un solo recordatorio", async () => {
    const f = await inviteFixture();
    const t0 = new Date(NOW.getTime() - 5 * DAY);
    await markInvited(f.store, f.sup, { companyIds: [f.ids.alfa, f.ids.gamma], canal: "correo_cco", tipo: "invitacion", now: t0 });
    const pend = async (now: Date) => (await load(f, f.sup, { now })).rows.filter((r) => r.recordatorioPendiente).map((r) => r.ruc).sort();
    expect(await pend(new Date(NOW.getTime() - 1000))).toEqual([]);
    expect(await pend(NOW)).toEqual([FX_RUC.gamma, FX_RUC.alfa].sort());
    // gamma respondió: ya no le toca
    await f.store.createValueResponse({ origen: "empresa", companyId: f.ids.gamma, respondentHash: "g1" });
    const rg = (await f.store.listValueResponses({ companyId: f.ids.gamma }))[0];
    await f.store.saveValueResponse(rg.id, { answers: { nps: 8 }, completar: true }, NOW);
    expect(await pend(NOW)).toEqual([FX_RUC.alfa]);
    const r1 = await markInvited(f.store, f.sup, { companyIds: [f.ids.alfa], canal: "whatsapp", tipo: "recordatorio", now: NOW });
    expect(r1.registradas).toBe(1);
    expect(await pend(new Date(NOW.getTime() + 30 * DAY))).toEqual([]);
    // un segundo recordatorio no se registra
    const r2 = await markInvited(f.store, f.sup, { companyIds: [f.ids.alfa], canal: "whatsapp", tipo: "recordatorio", now: NOW });
    expect(r2).toEqual({ registradas: 0, omitidas: 1 });
    expect((await f.store.listValueInvites()).filter((i) => i.tipo === "recordatorio")).toHaveLength(1);
  });
});

describe("un solo correo para todos (CCO)", () => {
  it("grupos de 40, sin repetidos, con aviso si pasan de 40", () => {
    const emails = Array.from({ length: 95 }, (_, i) => `c${i}@x.example`);
    const groups = ccoGroups([...emails, "C0@X.example"], cfg.invitaciones.grupoCco);
    expect(groups.map((g) => g.length)).toEqual([40, 40, 15]);
    expect(ccoWarning(95, cfg.invitaciones.avisoCco, cfg.invitaciones.grupoCco)).toMatch(/95 correos.*3 correos.*40/);
    expect(ccoWarning(40, cfg.invitaciones.avisoCco, cfg.invitaciones.grupoCco)).toBeNull();
  });
  it("mailto solo con la lista corta, con CCO, asunto y cuerpo", () => {
    const short = ["a@x.example", "b@x.example"];
    const href = mailtoHref(short, "Asunto ñ", "Hola\nenlace", cfg.invitaciones.maxMailto)!;
    expect(href.startsWith("mailto:?bcc=a%40x.example,b%40x.example&subject=Asunto%20%C3%B1&body=Hola%0Aenlace")).toBe(true);
    expect(mailtoHref(Array.from({ length: cfg.invitaciones.maxMailto + 1 }, (_, i) => `c${i}@x.example`), "a", "b", cfg.invitaciones.maxMailto)).toBeNull();
    expect(mailtoHref([], "a", "b", 15)).toBeNull();
  });
  it("correos de las empresas elegidas: todos sus contactos con correo", async () => {
    const f = await inviteFixture();
    expect(rowEmails((await load(f)).rows)).toEqual(["gonzalo@gamma.example", "ana@alfa.example", "luis@alfa.example"]);
  });
});

describe("textos", () => {
  const signer = inviteSigner({ nombre: "Frank Prueba", rol: "vendedor", whatsapp: "51900000001" }, cfg);
  it("firma con nombre, cargo (config) y celular", () => {
    expect(signer).toEqual({ nombre: "Frank Prueba", cargo: "Asesor comercial", celular: "900 000 001" });
  });
  it("invitación: saludo, por qué a él, 10 preguntas y 3 minutos, enlace, qué recibe, firma", () => {
    const t = fillTemplate(inviteTemplate("invitacion", signer), { saludo: greeting("Ana Alfa", "ALFA"), empresa: "ALFA", enlace: "https://x/encuesta/v/abc" });
    expect(t).toMatch(/^Estimado\/a Ana Alfa:/);
    expect(t).toContain("ALFA es cliente de 360 Tyres");
    expect(t).toContain("Son 10 preguntas y toma 3 minutos desde el celular");
    expect(t).toContain("https://x/encuesta/v/abc");
    expect(t).toContain("resumen de resultados");
    expect(t).toContain("inspección gratuita de su flota");
    expect(t).toContain("Frank Prueba\nAsesor comercial · 360 Tyres\nCelular: 900 000 001");
    const general = inviteTemplate("invitacion", signer, { general: true });
    expect(general).not.toContain("{saludo}");
    expect(general).not.toContain("{empresa}");
    const rec = inviteTemplate("recordatorio", signer);
    expect(rec.length).toBeLessThan(inviteTemplate("invitacion", signer).length);
    expect(greeting(null, "BETA")).toBe("Estimados señores de BETA");
  });
});

describe("WhatsApp uno por uno", () => {
  it("número normalizado a Perú y el mensaje con el enlace personal", () => {
    expect(peruMobile("987 654 321")).toBe("51987654321");
    expect(peruMobile("+51 987-654-321")).toBe("51987654321");
    expect(peruMobile("0051987654321")).toBe("51987654321");
    expect(peruMobile("01 444 5555 / 987654321")).toBe("51987654321");
    expect(peruMobile("01 444 5555")).toBeNull();
    const url = whatsappUrl("987 654 321", "Hola https://x/encuesta/v/abc")!;
    expect(url).toBe("https://wa.me/51987654321?text=Hola%20https%3A%2F%2Fx%2Fencuesta%2Fv%2Fabc");
    expect(whatsappUrl("01 444 5555", "x")).toBeNull();
  });
});

describe("correos personalizados (Excel/CSV de combinación)", () => {
  it("una fila por contacto con el enlace personal de su empresa (el mismo de ensureValueLink, que abre esa empresa)", async () => {
    const f = await inviteFixture();
    const d = await load(f, f.sup, { withLinks: true });
    const rows = mergeRows(d.rows);
    expect(rows.map((r) => [r.razonSocial, r.contacto, r.correo, r.celular])).toEqual([
      ["BETA CARGA E.I.R.L.", "Berta Beta", "", "01 444 5555"],
      ["DELTA BUSES S.R.L.", "", "", ""],
      ["GAMMA LOGISTICA S.A.", "Gonzalo Gamma", "gonzalo@gamma.example", ""],
      ["TRANSPORTES ALFA S.A.C.", "Ana Alfa", "ana@alfa.example", "987 654 321"],
      ["TRANSPORTES ALFA S.A.C.", "Luis Alfa", "luis@alfa.example", "912 345 678"],
    ]);
    for (const r of rows) {
      const company = (await f.store.getCompanyByRuc(r.ruc))!;
      const own = await ensureValueLink(f.store, company.id, { env: FX_ENV });
      expect(r.enlace).toBe(own.url);
      const token = r.enlace.split("/").pop()!;
      expect((await f.store.getValueLinkByTokenHash(hashSurveyToken(token)))!.companyId).toBe(company.id);
    }
    expect(rows[3].saludo).toBe("Estimado/a Ana Alfa");
    // Excel
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await mergeXlsx(rows)) as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    expect((ws.getRow(1).values as unknown[]).slice(1)).toEqual(["Razon_social", "Contacto", "Correo", "Celular", "Enlace", "Saludo", "RUC"]);
    expect(ws.getRow(5).getCell(5).value).toBe(rows[3].enlace);
    // CSV
    const csv = mergeCsv(rows);
    expect(csv.startsWith("﻿Razon_social,Contacto,Correo,Celular,Enlace,Saludo,RUC\r\n")).toBe(true);
    expect(csv).toContain(`TRANSPORTES ALFA S.A.C.,Ana Alfa,ana@alfa.example,987 654 321,${rows[3].enlace},Estimado/a Ana Alfa,${FX_RUC.alfa}`);
  });
  it("CSV: una celda que empieza con = no es fórmula", () => {
    const csv = mergeCsv([{ ruc: "1", razonSocial: "=HYPERLINK(1)", contacto: "a, b", correo: "", celular: "", enlace: "", saludo: "" }]);
    expect(csv).toContain(`"'=HYPERLINK(1)","a, b"`);
  });
  it("ensureValueLinksBatch da lo mismo que ensureValueLink una por una y no crea enlaces de más", async () => {
    const f = await inviteFixture();
    const ids = Object.values(f.ids);
    const a = await ensureValueLinksBatch(f.store, ids, { env: FX_ENV });
    const b = await ensureValueLinksBatch(f.store, ids, { env: FX_ENV });
    for (const id of ids) {
      expect(b.get(id)!.url).toBe(a.get(id)!.url);
      expect((await ensureValueLink(f.store, id, { env: FX_ENV })).url).toBe(a.get(id)!.url);
    }
    expect(await f.store.listValueLinks()).toHaveLength(ids.length);
  });
});

describe("envío directo (preparado y apagado)", () => {
  it("apagado por config o sin remitente; encendido envía con el mismo texto y registra correo_portal", async () => {
    const f = await inviteFixture();
    const env = { ...FX_ENV, RESEND_API_KEY: "re_x", EMAIL_FROM: "encuestas@360tyres.pe" };
    expect(directSendEnabled(cfg, env)).toBe(false);
    const on = { ...cfg, invitaciones: { ...cfg.invitaciones, envioDirecto: true } };
    expect(directSendEnabled(on, FX_ENV)).toBe(false);
    expect(directSendEnabled(on, env)).toBe(true);
    const sent: { to: string; text: string }[] = [];
    const d = await load(f);
    const tpl = inviteTemplate("invitacion", inviteSigner(f.sup, cfg));
    const off = await sendDirectInvites(f.store, f.sup, { rows: d.rows, tipo: "invitacion", subject: "s", template: tpl, env, cfg, now: NOW, sendEmail: async (m) => (sent.push(m), { sent: true, to: m.to }) });
    expect(off.enviados).toBe(0);
    const r = await sendDirectInvites(f.store, f.sup, { rows: d.rows, tipo: "invitacion", subject: "s", template: tpl, env, cfg: on, now: NOW, sendEmail: async (m) => (sent.push(m), { sent: true, to: m.to }) });
    expect(r).toEqual({ enviados: 3, sinCorreo: 2, errores: [] });
    expect(sent[0].text).toContain("Estimado/a Gonzalo Gamma");
    expect(sent[0].text).toContain((await ensureValueLink(f.store, f.ids.gamma, { env: FX_ENV })).url);
    expect((await f.store.listValueInvites()).map((i) => i.canal)).toEqual(["correo_portal", "correo_portal"]);
  });
});

describe("estado de la encuesta de cada entrega", () => {
  const cfgEntrega = { afterSaleDays: 7, windowDays: 7, cooldownMonths: 6, expiresDays: 30 };
  it("apagada: qué falta para encenderla, sin nombres de variables", async () => {
    const { deliverySurveyStatus } = await import("./invites-entrega");
    const off = deliverySurveyStatus({}, cfgEntrega);
    expect(off.auto).toBe(false);
    expect(off.falta).toHaveLength(2);
    expect(off.lineas.join(" ")).toContain("hace 7 días");
    expect([...off.lineas, ...off.falta].join(" ")).not.toMatch(/SURVEY_AUTO|RESEND|EMAIL_/);
    const on = deliverySurveyStatus({ SURVEY_AUTO: "1", RESEND_API_KEY: "re_x", EMAIL_FROM: "a@360tyres-correo.pe" }, cfgEntrega);
    expect(on).toMatchObject({ auto: true, emailReady: true, falta: [] });
  });
});
