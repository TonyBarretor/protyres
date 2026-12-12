/**
 * Corrida M — aviso al completarse una encuesta (onSurveyCompleted), respuestas nuevas por usuario (globo y marca de
 * vista), anonimato de la atención del asesor, dirección de respuesta de los correos y firma de postventa. Todo con el
 * store en memoria y envíos simulados (nunca sale nada real).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { FakeWhatsAppClient } from "../../whatsapp/client";
import { noticesOf } from "../bot/state";
import { buildDailyDigest } from "../notify/daily";
import { JsonPortalStore } from "../store";
import type { PortalUser } from "../store/types";
import { atencionFor, atencionRowsFromEntrega, parseAtencion, stripValorAtencion } from "./atencion";
import { correoStatus } from "./correo-status";
import type { SurveyEmailInput, SurveyEmailSender } from "./email";
import { DEFAULT_FIRMA, firmaLine, loadEncuestasConfig, loadSurveyFirma, parseFirma, saveSurveyFirma, surveyReplyTo, type EncuestasConfig } from "./encuestas-config";
import { previewManualSurvey, sendManualSurvey } from "./manual";
import { forwardText, invitationEmail } from "./messages";
import { callTaskText, entregaEvent, notifySurveyCompletedSafe, onSurveyCompleted, sampleSurveyEvent, type SurveyCompletedEvent } from "./notify";
import type { SurveyFormLike } from "./questions";
import { markSurveyResponsesSeen, refOf, unseenSurveyResponses } from "./seen";
import { createSurveyLink, submitSurvey } from "./service";
import { entregaResults } from "./summary";
import { valorExportColumns, valorExportRows } from "./valor/export";
import { buildValorDataset } from "./valor/dataset";
import { loadValorConfig } from "./valor/config";

const NOW = new Date("2026-12-10T15:00:00.000Z");
const ENV_MAIL = { PORTAL_BASE_URL: "https://portal.example.pe", RESEND_API_KEY: "re_test", EMAIL_FROM: "Cotizaciones 360 <cotizaciones@envios.example-360.pe>" };
const WINDOW_ERR = new Error("WhatsApp API 400: (#131047) Re-engagement message");

function cfg(over: Partial<EncuestasConfig> = {}): EncuestasConfig {
  return { ...loadEncuestasConfig(), avisarA: [], avisos: { correo: true, whatsapp: true }, whatsappRespuestas: "51987654321", ...over };
}

function form(fields: Record<string, string | string[]>): SurveyFormLike {
  return {
    get: (k) => {
      const v = fields[k];
      return v === undefined ? null : Array.isArray(v) ? (v[0] ?? null) : v;
    },
    getAll: (k) => {
      const v = fields[k];
      return v === undefined ? [] : Array.isArray(v) ? v : [v];
    },
  };
}

const GOOD = { nps: "9", valora: ["rapidez", "stock"], satisfaccion: "5", referencia: "si" };

let store: JsonPortalStore;
let frank: PortalUser;
let ana: PortalUser;
let sup: PortalUser;
let admin: PortalUser;
let prisma: number;
let otra: number;

beforeEach(async () => {
  store = JsonPortalStore.memory();
  frank = await store.upsertUser({ nombre: "Frank Rodríguez", whatsapp: "51900000001", rol: "vendedor" });
  ana = await store.upsertUser({ nombre: "Ana Vendedora", whatsapp: "51900000002", rol: "vendedor" });
  sup = await store.upsertUser({ nombre: "Sofía Supervisora", whatsapp: "51900000003", rol: "supervisor" });
  admin = await store.upsertUser({ nombre: "Tony Admin", whatsapp: "51900000004", rol: "admin" });
  const r = await store.upsertCompanies([
    { ruc: "20999999911", razonSocial: "PRISMA TRANSPORTES PRUEBA S.A.C." },
    { ruc: "20999999912", razonSocial: "OTRA EMPRESA PRUEBA S.A.C." },
  ]);
  prisma = r.ids["20999999911"];
  otra = r.ids["20999999912"];
  await store.updateCompany(prisma, { esCliente: true, ownerUserId: frank.id });
  await store.updateCompany(otra, { esCliente: true, ownerUserId: ana.id });
});

/** Crea una encuesta de la empresa y la responde con `fields`. */
async function answer(companyId: number, fields: Record<string, string | string[]>, opts: { at?: Date; prueba?: string | null } = {}) {
  const owner = (await store.getCompany(companyId))!.ownerUserId;
  const link = (await createSurveyLink(store, { companyId, canal: "manual", now: new Date((opts.at ?? NOW).getTime() - 3 * 86400000), firma: firmaLine(DEFAULT_FIRMA), vendedorId: owner }))!;
  await store.markSurveySent(link.survey.id, new Date((opts.at ?? NOW).getTime() - 3 * 86400000), "manual");
  const r = await submitSurvey(store, link.token, form(fields), opts.at ?? NOW, { pruebaMotivo: opts.prueba ?? null });
  if (!r.ok) throw new Error(`no se guardó: ${JSON.stringify(r)}`);
  return r;
}

function mailer() {
  const mails: SurveyEmailInput[] = [];
  const send: SurveyEmailSender = async (m) => (mails.push(m), { sent: true, to: m.to });
  return { mails, send };
}

describe("onSurveyCompleted: aviso por cada canal", () => {
  it("correo a la lista (asunto con empresa y recomendación), WhatsApp al supervisor y al administrador (no al vendedor), portal por el globo", async () => {
    const r = await answer(prisma, { ...GOOD, atencion: "5", atencionDestaca: ["rapido"] });
    const wa = new FakeWhatsAppClient();
    const { mails, send } = mailer();
    const ev = await entregaEvent(store, r.survey, r.answer);
    const rep = await onSurveyCompleted({ store, env: ENV_MAIL, whatsapp: wa, sendEmail: send, config: cfg({ avisarA: ["postventa@example.pe", "jefe@example.pe"] }), now: NOW, log: () => undefined }, ev);
    expect(rep.prueba).toBe(false);
    expect(mails.map((m) => m.to)).toEqual(["postventa@example.pe", "jefe@example.pe"]);
    expect(mails[0]!.subject).toBe("Nueva respuesta de encuesta: PRISMA TRANSPORTES PRUEBA S.A.C. · recomendación 9/10");
    expect(mails[0]!.text).toContain("Lo más valorado: Rapidez de atención, Disponibilidad de stock");
    expect(mails[0]!.text).toContain(`https://portal.example.pe/portal/empresas/${prisma}#encuestas`);
    expect(mails[0]!.fromName).toBe("Postventa 360 Tyres");
    const to = wa.sent.map((m) => m.to).sort();
    expect(to).toEqual([sup.whatsapp, admin.whatsapp].sort());
    expect(to).not.toContain(frank.whatsapp);
    expect(wa.sent[0]!.body).toContain("PRISMA TRANSPORTES PRUEBA S.A.C.");
    expect(wa.sent[0]!.body).toContain("recomendación *9/10*");
    // portal: el vendedor dueño, el supervisor y el admin la ven como nueva; la otra vendedora no
    expect((await unseenSurveyResponses(store, frank, { now: NOW })).count).toBe(1);
    expect((await unseenSurveyResponses(store, sup, { now: NOW })).count).toBe(1);
    expect((await unseenSurveyResponses(store, admin, { now: NOW })).count).toBe(1);
    expect((await unseenSurveyResponses(store, ana, { now: NOW })).count).toBe(0);
  });

  it("lista vacía: no envía correo y lo dice (y /portal/datos: sin destinatarios)", async () => {
    const r = await answer(prisma, GOOD);
    const { mails, send } = mailer();
    const rep = await onSurveyCompleted({ store, env: ENV_MAIL, whatsapp: null, sendEmail: send, config: cfg(), now: NOW, log: () => undefined }, await entregaEvent(store, r.survey, r.answer));
    expect(mails).toHaveLength(0);
    expect(rep.canales.find((c) => c.canal === "correo")).toMatchObject({ status: "sin_destinatarios" });
    expect(rep.canales.find((c) => c.canal === "whatsapp")).toMatchObject({ status: "no_configurado" });
    const st = correoStatus(ENV_MAIL, cfg(), DEFAULT_FIRMA);
    expect(st.lineas.join(" ")).toContain("Avisos de encuesta por correo: sin destinatarios");
    // SURVEY_NOTIFY_TO se suma a la lista
    const st2 = correoStatus({ ...ENV_MAIL, SURVEY_NOTIFY_TO: "a@example.pe; b@example.pe" }, cfg(), DEFAULT_FIRMA);
    expect(st2.avisosA).toEqual(["a@example.pe", "b@example.pe"]);
  });

  it("un canal caído no rompe el guardado ni los demás canales", async () => {
    const link = (await createSurveyLink(store, { companyId: prisma, canal: "manual", now: NOW }))!;
    const r = await submitSurvey(store, link.token, form(GOOD), NOW);
    expect(r.ok).toBe(true);
    const wa = new FakeWhatsAppClient();
    let calls = 0;
    wa.onSend = () => {
      if (calls++ === 0) throw new Error("WhatsApp API 500: caído");
    };
    const boom: SurveyEmailSender = async () => Promise.reject(new Error("Resend caído"));
    const logs: string[] = [];
    if (!r.ok) throw new Error("no se guardó");
    const rep = await notifySurveyCompletedSafe(store, () => entregaEvent(store, r.survey, r.answer), {
      env: ENV_MAIL,
      whatsapp: wa,
      sendEmail: boom,
      config: cfg({ avisarA: ["postventa@example.pe"] }),
      log: (m) => logs.push(m),
    });
    expect(rep!.canales.find((c) => c.canal === "correo")).toMatchObject({ status: "error", detalle: "Resend caído" });
    // el primer WhatsApp falló, el segundo salió
    expect(rep!.canales.filter((c) => c.canal === "whatsapp").map((c) => c.status)).toEqual(["error", "enviado"]);
    expect(logs.some((l) => l.includes("Resend caído"))).toBe(true);
    // la respuesta quedó guardada
    expect(await store.listSurveyResponses({ companyId: prisma })).toHaveLength(1);
    // y si armar el evento lanza, tampoco rompe nada
    expect(await notifySurveyCompletedSafe(store, async () => Promise.reject(new Error("x")), { log: () => undefined })).toBeNull();
  });

  it("ventana de 24 h: el WhatsApp que no se puede entregar queda como aviso pendiente y entra en el resumen diario", async () => {
    const r = await answer(prisma, { ...GOOD, nps: "4" });
    const wa = new FakeWhatsAppClient();
    wa.onSend = () => {
      throw WINDOW_ERR;
    };
    const rep = await onSurveyCompleted({ store, env: ENV_MAIL, whatsapp: wa, config: cfg(), now: NOW, log: () => undefined }, await entregaEvent(store, r.survey, r.answer));
    expect(rep.canales.filter((c) => c.canal === "whatsapp").every((c) => c.status === "aviso_pendiente")).toBe(true);
    const pend = noticesOf(await store.getPortalConversation(sup.whatsapp!));
    expect(pend).toHaveLength(1);
    expect(pend[0]!.text).toContain("Atender hoy");
    const digest = await buildDailyDigest(store, sup, NOW);
    expect(digest!.text).toContain("*Encuestas respondidas*");
    expect(digest!.text).toContain("Atender hoy");
  });

  it("detractor (0–6) o atención 1–2: 'Atender hoy' y la tarea de llamada", async () => {
    const tasks: string[] = [];
    const createCallTask = async ({ texto }: { texto: string }) => void tasks.push(texto);
    const det = await answer(prisma, { ...GOOD, nps: "3" });
    const rep = await onSurveyCompleted({ store, env: {}, config: cfg(), createCallTask, log: () => undefined }, await entregaEvent(store, det.survey, det.answer));
    expect(rep.atenderHoy).toBe(true);
    const baja = await answer(otra, { ...GOOD, nps: "10", atencion: "2", atencionMejorar: ["tarda"] });
    await onSurveyCompleted({ store, env: {}, config: cfg(), createCallTask, log: () => undefined }, await entregaEvent(store, baja.survey, baja.answer));
    const bien = await answer(otra, { ...GOOD, nps: "9", atencion: "4" });
    const rep3 = await onSurveyCompleted({ store, env: {}, config: cfg(), createCallTask, log: () => undefined }, await entregaEvent(store, bien.survey, bien.answer));
    expect(rep3.atenderHoy).toBe(false);
    expect(tasks).toEqual([callTaskText("PRISMA TRANSPORTES PRUEBA S.A.C."), callTaskText("OTRA EMPRESA PRUEBA S.A.C.")]);
    expect(tasks[0]).toBe("Llamar a PRISMA TRANSPORTES PRUEBA S.A.C.: respondió con nota baja");
  });

  it("detractor: la tarea 'Llamar a <empresa>: respondió con nota baja' queda en la Agenda del supervisor (next_actions tipo encuesta), una sola vez", async () => {
    const det = await answer(prisma, { ...GOOD, nps: "3" });
    const ev = await entregaEvent(store, det.survey, det.answer);
    await onSurveyCompleted({ store, env: {}, config: cfg(), now: NOW, log: () => undefined }, ev);
    await onSurveyCompleted({ store, env: {}, config: cfg(), now: NOW, log: () => undefined }, ev); // el aviso repetido no duplica
    const tareas = (await store.listNextActions({ companyId: prisma })).filter((a) => a.tipo === "encuesta");
    expect(tareas).toHaveLength(1);
    expect(tareas[0]).toMatchObject({ userId: sup.id, estado: "pendiente", esPaso: false, origen: "sistema", origenRef: `entrega:${det.answer.id}`, nota: callTaskText("PRISMA TRANSPORTES PRUEBA S.A.C.") });
    // un promotor no crea tarea
    const bien = await answer(otra, { ...GOOD, nps: "10" });
    await onSurveyCompleted({ store, env: {}, config: cfg(), now: NOW, log: () => undefined }, await entregaEvent(store, bien.survey, bien.answer));
    expect((await store.listNextActions({ companyId: otra })).filter((a) => a.tipo === "encuesta")).toHaveLength(0);
  });

  it("respuesta de prueba (sesión del portal o ?prueba=1): no avisa afuera, deja una línea en el registro y no cuenta", async () => {
    const r = await answer(prisma, GOOD, { prueba: "parametro" });
    const wa = new FakeWhatsAppClient();
    const { mails, send } = mailer();
    const logs: string[] = [];
    const rep = await onSurveyCompleted({ store, env: ENV_MAIL, whatsapp: wa, sendEmail: send, config: cfg({ avisarA: ["postventa@example.pe"] }), log: (m) => logs.push(m) }, await entregaEvent(store, r.survey, r.answer));
    expect(rep).toMatchObject({ prueba: true, canales: [] });
    expect(mails).toHaveLength(0);
    expect(wa.sent).toHaveLength(0);
    expect(logs.join("\n")).toMatch(/respuesta de prueba \(parametro\); sin avisos externos/);
    expect(await store.listSurveyResponses({ companyId: prisma })).toHaveLength(0);
    expect(await store.listSurveyResponses({ companyId: prisma, incluirPruebas: true })).toHaveLength(1);
    expect((await unseenSurveyResponses(store, sup, { now: NOW })).count).toBe(0);
  });

  it("aviso de prueba de /portal/datos: correo y WhatsApp de ejemplo a los destinatarios", async () => {
    const wa = new FakeWhatsAppClient();
    const { mails, send } = mailer();
    const rep = await onSurveyCompleted({ store, env: ENV_MAIL, whatsapp: wa, sendEmail: send, config: cfg({ avisarA: ["postventa@example.pe"] }), log: () => undefined }, sampleSurveyEvent(NOW));
    expect(rep.prueba).toBe(false);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.subject).toContain("aviso de prueba");
    expect(wa.sent).toHaveLength(2);
  });
});

describe("respuestas nuevas: globo y marca de vista por usuario", () => {
  it("abrir la respuesta la marca vista solo para ese usuario", async () => {
    await answer(prisma, GOOD);
    await answer(otra, GOOD);
    expect((await unseenSurveyResponses(store, sup, { now: NOW })).count).toBe(2);
    const f = await unseenSurveyResponses(store, frank, { now: NOW });
    expect(f.count).toBe(1);
    await markSurveyResponsesSeen(store, frank, f.items.map(refOf), NOW);
    await markSurveyResponsesSeen(store, frank, f.items.map(refOf), NOW); // idempotente
    expect((await unseenSurveyResponses(store, frank, { now: NOW })).count).toBe(0);
    // el supervisor sigue viéndolas como nuevas
    expect((await unseenSurveyResponses(store, sup, { now: NOW })).count).toBe(2);
    // fuera de la ventana de días ya no cuentan
    expect((await unseenSurveyResponses(store, sup, { now: new Date(NOW.getTime() + 40 * 86400000) })).count).toBe(0);
  });

  it("la tarjeta trae empresa, recomendación, lo más valorado y 'Atender hoy'", async () => {
    await answer(prisma, { ...GOOD, nps: "5" });
    const [item] = (await unseenSurveyResponses(store, sup, { now: NOW })).items;
    expect(item).toMatchObject({ kind: "entrega", empresa: "PRISMA TRANSPORTES PRUEBA S.A.C.", recomendacion: 5, grupo: "detractor", atenderHoy: true });
    expect(item!.valora[0]).toBe("Rapidez de atención");
  });

  it("encuesta de valor completa también cuenta (y sus respuestas de prueba no)", async () => {
    const vr = await store.createValueResponse({ origen: "empresa", companyId: prisma, respondentHash: "h1", answers: { mas: ["precio"], nps: 9 }, at: NOW });
    await store.saveValueResponse(vr.id, { completar: true }, NOW);
    const pr = await store.createValueResponse({ origen: "empresa", companyId: prisma, respondentHash: "h2", answers: { nps: 2 }, esPrueba: true, pruebaMotivo: "sesion", at: NOW });
    await store.saveValueResponse(pr.id, { completar: true }, NOW);
    const u = await unseenSurveyResponses(store, frank, { now: NOW });
    expect(u.items.map((i) => i.kind)).toEqual(["valor"]);
  });
});

describe("anonimato de la atención del asesor", () => {
  it("el vendedor no recibe la nota por cliente (avisos, datos y exportación); el supervisor sí", async () => {
    await answer(prisma, { ...GOOD, nps: "9", atencion: "2", atencionMejorar: ["tarda", "seguimiento"], atencionComentario: "No devuelve las llamadas" });
    const fr = (await unseenSurveyResponses(store, frank, { now: NOW })).items[0]!;
    expect(fr.atencion).toBeNull();
    // su "Atender hoy" no delata la nota de su atención
    expect(fr.atenderHoy).toBe(false);
    const sv = (await unseenSurveyResponses(store, sup, { now: NOW })).items[0]!;
    expect(sv).toMatchObject({ atencion: 2, atenderHoy: true });

    const rows = atencionRowsFromEntrega(await store.listSurveyResponses({}));
    const own = atencionFor(frank, rows);
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ userId: frank.id, n: 1, promedio: 2, muestraPequena: true, comentarios: [] });
    expect(own[0]!.mejorar.map((t) => t.label)).toEqual(["No hace seguimiento", "Tarda en responder"]);
    expect(JSON.stringify(own)).not.toContain("companyId");
    const todos = atencionFor(sup, rows);
    expect(todos[0]!.comentarios.map((c) => c.texto)).toEqual(["No devuelve las llamadas"]);
    // otra vendedora no ve la de Frank
    expect(atencionFor(ana, rows)).toEqual([]);
  });

  it("encuesta de valor: el conjunto del vendedor y su Excel van sin la atención", async () => {
    const vcfg = loadValorConfig();
    const company = (await store.getCompany(prisma))!;
    const r = await store.createValueResponse({ origen: "empresa", companyId: prisma, respondentHash: "h9", answers: { nps: 8, atencion: 1, atencionMejorar: ["tarda"], atencionComentario: "Nunca viene", atencionUserId: frank.id }, at: NOW });
    const input = { responses: [r], invites: [], links: [], companies: [company], users: [frank, sup] };
    const dsV = buildValorDataset(frank, input);
    expect(dsV.items[0]!.r.answers.atencion).toBeUndefined();
    const cols = valorExportColumns(vcfg, { atencion: dsV.scope === "todo" }).map((c) => c.header);
    expect(cols.some((h) => /Atención/.test(h))).toBe(false);
    expect(JSON.stringify(valorExportRows(dsV.items, vcfg, [frank]))).not.toContain("Nunca viene");
    const dsS = buildValorDataset(sup, input);
    expect(dsS.items[0]!.r.answers.atencion).toBe(1);
    expect(valorExportColumns(vcfg, { atencion: dsS.scope === "todo" }).map((c) => c.header)).toContain("Atención del asesor (1-5)");
    expect(stripValorAtencion({ nps: 3, atencion: 1, atencionUserId: 4 })).toEqual({ nps: 3 });
  });
});

describe("pregunta de atención del asesor y sus ramas", () => {
  it("4–5 guarda solo 'qué destaca'; 1–3 solo 'qué mejorar' y el comentario; vacía es válida", () => {
    expect(parseAtencion(form({}))).toEqual({ ok: true, value: { atencion: null, destaca: [], mejorar: [], comentario: null } });
    expect(parseAtencion(form({ atencion: "5", atencionDestaca: ["rapido", "asesora"], atencionMejorar: ["tarda"], atencionComentario: "x" }))).toEqual({
      ok: true,
      value: { atencion: 5, destaca: ["rapido", "asesora"], mejorar: [], comentario: null },
    });
    expect(parseAtencion(form({ atencion: "2", atencionDestaca: ["rapido"], atencionMejorar: ["tarda"], atencionComentario: "  Tarda   mucho " }))).toEqual({
      ok: true,
      value: { atencion: 2, destaca: [], mejorar: ["tarda"], comentario: "Tarda mucho" },
    });
    expect(parseAtencion(form({ atencion: "6" }))).toEqual({ ok: false, errors: ["atencion"] });
    expect(parseAtencion(form({ atencion: "4", atencionDestaca: ["rapido", "producto", "cumple"] }))).toEqual({ ok: false, errors: ["atencion_max"] });
    expect(parseAtencion(form({ atencion: "1", atencionMejorar: ["hackeo"] }))).toEqual({ ok: false, errors: ["atencion_max"] });
  });

  it("se guarda con la respuesta y se atribuye al vendedor dueño al crear la encuesta", async () => {
    const r = await answer(prisma, { ...GOOD, atencion: "4", atencionDestaca: ["producto"] });
    const [resp] = await store.listSurveyResponses({ companyId: prisma });
    expect(resp).toMatchObject({ atencion: 4, atencionDestaca: ["producto"], atencionMejorar: [], vendedorId: frank.id, firma: "Dpto. de Postventa · 360 Tyres" });
    expect(r.answer.esPrueba).toBe(false);
  });
});

describe("firma de postventa", () => {
  it("en el mensaje de WhatsApp, el correo y el asunto; nunca el vendedor", () => {
    const inv = { razonSocial: "PRISMA", url: "https://x/encuesta/abc", expiresAt: NOW, contactName: "Rosa" };
    const wa = forwardText(inv);
    const mail = invitationEmail(inv);
    for (const t of [wa, mail.text, mail.html, mail.subject]) expect(t).toContain("Dpto. de Postventa");
    expect(mail.subject).toContain("Dpto. de Postventa · 360 Tyres");
    const otra = { nombre: "Calidad", area: "360 Tyres", remitente: "Calidad 360" };
    expect(forwardText({ ...inv, firma: otra })).toContain("Calidad · 360 Tyres");
    expect(invitationEmail({ ...inv, firma: otra }).subject).toContain("Calidad · 360 Tyres");
  });

  it("el administrador la cambia sin desplegar (base) y cada encuesta guarda con cuál salió", async () => {
    expect(await loadSurveyFirma(store)).toEqual(DEFAULT_FIRMA);
    const p = parseFirma({ nombre: "Área de Calidad", area: "360 Tyres", remitente: "Calidad 360 Tyres" });
    expect(p.ok).toBe(true);
    expect(parseFirma({ nombre: "", area: "", remitente: "x" }).ok).toBe(false);
    expect(parseFirma({ nombre: "<script>", area: "", remitente: "x" }).ok).toBe(false);
    if (!p.ok) throw new Error("firma inválida");
    await saveSurveyFirma(store, p.firma, admin.id);
    expect((await loadSurveyFirma(store)).nombre).toBe("Área de Calidad");
    const company = (await store.getCompany(prisma))!;
    const contact = await store.addContact({ companyId: prisma, nombre: "Rosa", telefono: "987 654 321" });
    const sent = await sendManualSurvey(store, { company, contact, user: frank, expiresDays: 30, env: {}, now: NOW });
    expect(sent.survey.firma).toBe("Área de Calidad · 360 Tyres");
    expect(sent.mode === "whatsapp" && sent.text).toContain("Área de Calidad · 360 Tyres");
    expect(sent.mode === "whatsapp" && sent.text).not.toContain("Frank");
    // tasa por firma
    const res = entregaResults([...(await store.listSurveys()), { enviadaAt: NOW, estado: "respondida", firma: null }], []);
    expect(res.porFirma.map((f) => f.firma)).toEqual(["Área de Calidad · 360 Tyres", "Sin firma registrada"]);
  });
});

describe("envío desde la ficha: con y sin contacto", () => {
  it("con celular: WhatsApp con el mensaje y el enlace; con correo y envío activo: correo; sin nada: enlace", async () => {
    const company = (await store.getCompany(prisma))!;
    const cel = await store.addContact({ companyId: prisma, nombre: "Rosa", telefono: "+51 987 654 321", email: "rosa@example.pe" });
    const mail = await store.addContact({ companyId: prisma, nombre: "Luis", email: "luis@example.pe" });
    const nada = await store.addContact({ companyId: prisma, nombre: "Pepe" });
    const p1 = previewManualSurvey(company, cel, frank, 30, ENV_MAIL, NOW);
    expect(p1).toMatchObject({ mode: "whatsapp", phone: "51987654321", otro: "email" });
    expect(previewManualSurvey(company, cel, frank, 30, ENV_MAIL, NOW, { canal: "email" })).toMatchObject({ mode: "email", otro: "whatsapp" });
    expect(previewManualSurvey(company, mail, frank, 30, ENV_MAIL, NOW)).toMatchObject({ mode: "email" });
    expect(previewManualSurvey(company, mail, frank, 30, {}, NOW)).toMatchObject({ mode: "link" });
    expect(previewManualSurvey(company, nada, frank, 30, ENV_MAIL, NOW)).toMatchObject({ mode: "link", motivo: "Pepe no tiene celular ni correo." });
    expect(previewManualSurvey(company, null, frank, 30, ENV_MAIL, NOW)).toMatchObject({ mode: "link", motivo: "La empresa no tiene contactos." });

    const { mails, send } = mailer();
    const viaMail = await sendManualSurvey(store, { company, contact: mail, user: frank, expiresDays: 30, env: ENV_MAIL, now: NOW, sendEmail: send });
    expect(viaMail.mode).toBe("email");
    expect(mails[0]!.fromName).toBe("Postventa 360 Tyres");
    const viaWa = await sendManualSurvey(store, { company, contact: cel, user: frank, expiresDays: 30, env: ENV_MAIL, now: NOW, sendEmail: send, canal: "whatsapp" });
    expect(viaWa).toMatchObject({ mode: "whatsapp", phone: "51987654321" });
    expect(viaWa.mode !== "email" && viaWa.text).toContain(viaWa.mode !== "email" ? viaWa.url : "");
  });
});

describe("dirección de respuesta de los correos de encuesta", () => {
  const c = cfg();
  it("SURVEY_REPLY_TO; si no, la primera de los avisos; si tampoco, pie con el WhatsApp", async () => {
    expect(surveyReplyTo({ SURVEY_REPLY_TO: "postventa@example.pe", SURVEY_NOTIFY_TO: "jefe@example.pe" }, c)).toEqual({ kind: "reply_to", email: "postventa@example.pe", origen: "SURVEY_REPLY_TO" });
    expect(surveyReplyTo({ SURVEY_NOTIFY_TO: "jefe@example.pe, otro@example.pe" }, c)).toEqual({ kind: "reply_to", email: "jefe@example.pe", origen: "avisos" });
    expect(surveyReplyTo({}, cfg({ avisarA: ["cfg@example.pe"] }))).toMatchObject({ kind: "reply_to", email: "cfg@example.pe" });
    expect(surveyReplyTo({}, c)).toEqual({ kind: "sin_buzon", pie: "Este buzón no recibe respuestas; escríbanos por WhatsApp al +51 987 654 321." });
  });

  it("el correo de la ficha lleva Reply-To o, sin buzón, el pie", async () => {
    const company = (await store.getCompany(prisma))!;
    const luis = await store.addContact({ companyId: prisma, nombre: "Luis", email: "luis@example.pe" });
    const { mails, send } = mailer();
    await sendManualSurvey(store, { company, contact: luis, user: frank, expiresDays: 30, env: { ...ENV_MAIL, SURVEY_REPLY_TO: "postventa@example.pe" }, now: NOW, sendEmail: send });
    expect(mails[0]!.replyTo).toBe("postventa@example.pe");
    expect(mails[0]!.text).not.toContain("no recibe respuestas");
    await sendManualSurvey(store, { company, contact: luis, user: frank, expiresDays: 30, env: ENV_MAIL, now: NOW, sendEmail: send, replyTo: surveyReplyTo({}, c) });
    expect(mails[1]!.replyTo ?? null).toBeNull();
    expect(mails[1]!.text).toContain("Este buzón no recibe respuestas; escríbanos por WhatsApp al +51 987 654 321.");
  });
});

describe("resultados de la entrega como indicadores", () => {
  it("tasa sobre enviadas y 'muestra pequeña' con menos de 5", async () => {
    await answer(prisma, { ...GOOD, nps: "3" });
    await answer(otra, GOOD);
    const r = entregaResults(await store.listSurveys(), await store.listSurveyResponses({}));
    expect(r).toMatchObject({ enviadas: 2, respondidas: 2, tasa: 100, muestraPequena: true, pctReferencia: 100 });
    expect(r.summary.nps).toBe(0);
  });
});

export type { SurveyCompletedEvent };
