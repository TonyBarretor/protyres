/**
 * Corrida T (parte A): pedido aprobado por correo, la OC llega después. Crear sin OC (botón, frase escrita y por voz),
 * quién aprobó y respaldo, Excel y portal con "Por regularizar — …", tarea "Pedir OC" que se repite, `estado`, regularizar
 * con uno y con varios pendientes, OC que no coincide (avisa sin cambiar nada), *Pedido nuevo* y pausa a mitad y continuar.
 * Empresas, RUC, personas y precios inventados.
 */
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OutboundMessage } from "../../whatsapp/client";
import { parseWebhook, type InboundMessage } from "../../whatsapp/webhook";
import { completeNextAction } from "../agenda/complete";
import { porRegularizarText, parseApproval, parseOcNatural, isSinOcAnswer, splitSinOcTail, pedirOcDue, pedirOcRef } from "../order/sin-oc";
import { buildPedidoXlsx } from "../order/pedido-xlsx";
import { limaDateKey } from "../ui/time";
import { APPROVAL_PROMPT, configureOrderBot, fileWithOc, REG_STEP, regChoice, typedOcNumber, type OcStep } from "./commands/oc";
import { companyStatus } from "./commands/estado";
import { FRANK, ocWorld, type OcWorld } from "./oc-fixture";
import { configureReportBot } from "./report";
import { parsePortalCommand } from "./router";
import { getPending } from "./state";
import type { PortalContext } from "./registry";

const saved: Record<string, string | undefined> = {};
let w: OcWorld;
let seq = 0;
let transcript = "";

beforeEach(async () => {
  for (const k of ["LLM_DISABLED", "PHOTOS_DISABLED", "DEEPGRAM_API_KEY", "PORTAL_SESSION_SECRET", "ANTHROPIC_API_KEY", "QUOTE_LLM_MODE"]) saved[k] = process.env[k];
  process.env.LLM_DISABLED = "1";
  process.env.PHOTOS_DISABLED = "1";
  process.env.PORTAL_SESSION_SECRET = "test-secret-0123456789abcdef";
  process.env.DEEPGRAM_API_KEY = "dg-test-key";
  delete process.env.ANTHROPIC_API_KEY;
  w = await ocWorld();
  const deepgramFetch = (async () =>
    new Response(JSON.stringify({ metadata: { duration: 3 }, results: { channels: [{ alternatives: [{ transcript, confidence: 0.95 }] }] } }), { status: 200, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;
  configureReportBot({ llm: null, deepgramFetch, downloadMedia: async (id: string) => w.client.media.get(id) ?? { data: Buffer.from("ogg"), mimeType: "audio/ogg" }, logMessage: async () => undefined });
});

afterEach(() => {
  configureOrderBot(null);
  configureReportBot(null);
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function press(title: string): InboundMessage {
  const last = w.client.interactives().at(-1);
  const b = last?.type === "button" ? last.buttons.find((x) => x.title === title) : undefined;
  if (!b) throw new Error(`no hay botón «${title}» (último: ${JSON.stringify(last)})`);
  const payload = { entry: [{ changes: [{ field: "messages", value: { messages: [{ id: `wamid.soc${++seq}`, from: FRANK, timestamp: "1", type: "interactive", interactive: { type: "button_reply", button_reply: { id: b.id, title } } }] } }] }] };
  return parseWebhook(payload).messages[0];
}
const voice = (text: string): InboundMessage => {
  transcript = text;
  return { id: `wamid.soc${++seq}`, from: FRANK, timestamp: "1", type: "audio", forwarded: false, media: { id: `aud-${seq}`, mimeType: "audio/ogg" } };
};
const imgMsg = (mediaId: string, caption?: string): InboundMessage => ({ id: `wamid.soc${++seq}`, from: FRANK, timestamp: "1", type: "image", text: caption, forwarded: false, media: { id: mediaId, mimeType: "image/jpeg", caption } });
const docMsg = (mediaId: string, fileName: string, mimeType: string): InboundMessage => ({ id: `wamid.soc${++seq}`, from: FRANK, timestamp: "1", type: "document", forwarded: false, media: { id: mediaId, mimeType, fileName } });
const all = (out: OutboundMessage[]) =>
  out
    .filter((m) => m.kind === "text" || m.kind === "interactive")
    .map((m) => m.body ?? "")
    .join("\n");
const buttons = (out: OutboundMessage[]) => {
  const m = [...out].reverse().find((x) => x.kind === "interactive" || x.kind === "text");
  return m?.interactive?.type === "button" ? m.interactive.buttons.map((b) => b.title) : [];
};
const docs = (out: OutboundMessage[]) => out.filter((m) => m.kind === "document");
async function obsOf(doc: OutboundMessage): Promise<string> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(doc.file! as unknown as ArrayBuffer);
  return String(wb.getWorksheet("Formato de Pedido")!.getCell("C27").value ?? "");
}
const today = () => limaDateKey(new Date());
const ddmmToday = () => `${today().slice(8, 10)}/${today().slice(5, 7)}`;
const ayer = () => limaDateKey(new Date(Date.now() - 86_400_000));
const ROCA_DATA = "fiscal: Av. Industrial 300, Lurín; contacto: Pedro Soto 999888777; contado";

/** Pedido de LA ROCA sin OC hasta el Excel: `oc roca` → *Aún no hay OC* → quién aprobó → ítems → datos → generar. */
async function pedidoSinOc(aprobo = "Juan Pérez, ayer", items = "4 x Fenixway Valor 87 295/80R22.5") {
  let out = await w.say("oc roca");
  expect(buttons(out)).toContain("Aún no hay OC");
  out = await w.say(press("Aún no hay OC"));
  expect(all(out)).toContain("la OC queda *por regularizar*");
  expect(all(out)).toContain(APPROVAL_PROMPT);
  expect(buttons(out)).toEqual(["Saltar"]);
  out = await w.say(aprobo);
  out = await w.say(items);
  expect(all(out)).toContain("Entendí:");
  out = await w.say(ROCA_DATA);
  out = await w.say("generar así");
  return out;
}

describe("pedido sin OC (aprobado por correo)", () => {
  it("crear sin OC: botón, quién aprobó, Excel «Por regularizar», tarea Pedir OC a 3 días hábiles y estado", async () => {
    const out = await pedidoSinOc();
    const [doc] = docs(out);
    expect(doc).toBeTruthy();
    const label = `Por regularizar — aprobado por correo el ${ayer().slice(8, 10)}/${ayer().slice(5, 7)} por Juan Pérez`;
    expect(await obsOf(doc)).toBe(`Observaciones: OC: ${label}`);
    const text = all(out);
    expect(text).toContain("listo (OC por regularizar");
    expect(text).toContain(`🧾 OC: ${label}.`);
    expect(text).not.toContain("OC sin adjunto");
    expect(text).toContain("Te agendé *Pedir OC a E.T. LA ROCA*");

    const [order] = await w.portal.listPurchaseOrders({ companyId: w.roca.id });
    expect(order).toMatchObject({ status: "pedido_generado", numero: null, porRegularizar: true, aprobadoPor: "Juan Pérez", aprobadoEl: ayer(), regularizadaAt: null });
    expect((order.pedido as { files: unknown[] }).files).toHaveLength(1);
    expect(await w.portal.listPurchaseOrders({ porRegularizar: true })).toHaveLength(1);

    const tasks = (await w.portal.listNextActions({ companyId: w.roca.id, estado: "pendiente" })).filter((a) => a.tipo === "pedir_oc");
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ origenRef: pedirOcRef(order.id), userId: w.frank.id, esPaso: false, conHora: false });
    expect(tasks[0].dueAt.toISOString()).toBe(pedirOcDue(new Date()).toISOString());
    const days = (tasks[0].dueAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(2);

    const acts = await w.portal.listActivities({ companyId: w.roca.id });
    expect(acts.find((a) => a.tipo === "oc")?.texto).toContain("OC por regularizar (aprobado por correo)");

    const ctx = { store: w.portal, from: FRANK, now: new Date(), user: w.frank } as unknown as PortalContext;
    expect(await companyStatus(ctx, w.roca)).toContain("7. Pedido a Patricia · OC por regularizar — hecho");
  });

  it("frase escrita con la captura del correo como respaldo; *Saltar* no guarda quién aprobó", async () => {
    w.client.media.set("img-correo", { data: Buffer.from("jpg"), mimeType: "image/jpeg" });
    let out = await w.say(imgMsg("img-correo", "pedido de La Roca sin OC, aprobó por correo"));
    expect(all(out)).toContain("Pedido de *E.T. LA ROCA* aprobado por correo");
    expect(all(out)).toContain("Guardé el respaldo");
    out = await w.say(press("Saltar"));
    expect(all(out)).toContain("Escríbeme los ítems de la OC");
    await w.say("4 x Fenixway Valor 87 295/80R22.5");
    await w.say(ROCA_DATA);
    out = await w.say("generar así");
    expect(await obsOf(docs(out)[0])).toBe("Observaciones: OC: Por regularizar — aprobado por correo");
    const [o] = await w.portal.listPurchaseOrders({ companyId: w.roca.id });
    const full = await w.portal.getPurchaseOrder(o.id);
    expect(full).toMatchObject({ porRegularizar: true, aprobadoPor: null, respaldoMimeType: "image/jpeg", data: null });
    expect(full!.respaldoData).toBe(Buffer.from("jpg").toString("base64"));
    expect("respaldoData" in o).toBe(false); // los listados no traen archivos
  });

  it("por voz: «ZBUSS aprobó por correo, la OC llega después»", async () => {
    let out = await w.say(voice("La Roca aprobó por correo, la OC llega después."));
    expect(all(out)).toContain("Pedido de *E.T. LA ROCA* aprobado por correo");
    out = await w.say(voice("lo aprobó Ana Torres hoy"));
    expect(all(out)).toContain(`✅ Anoté: aprobado por correo el ${ddmmToday()} por Ana Torres.`);
    const step = (await getPending(w.portal, FRANK, new Date())) as OcStep;
    expect(step).toMatchObject({ sinOc: true, aprobadoPor: "Ana Torres", aprobadoEl: today(), askApproval: false });
  });

  it("el n° escrito en medio del pedido lo deja con OC (ya no por regularizar)", async () => {
    await w.say("oc roca");
    await w.say(press("Aún no hay OC"));
    await w.say("saltar");
    const out = await w.say("n° 4500777");
    expect(all(out)).toContain("Anoté la OC *4500777*");
    const step = (await getPending(w.portal, FRANK, new Date())) as OcStep;
    expect(step).toMatchObject({ numero: "4500777", sinOc: false });
    expect((await w.portal.getPurchaseOrder(step.orderId))).toMatchObject({ numero: "4500777", porRegularizar: false });
  });

  it("pausa a mitad (una cotización) y *Continuar*: sigue sin OC y con quién aprobó", async () => {
    await w.say("oc roca");
    await w.say(press("Aún no hay OC"));
    await w.say("Juan Pérez");
    await w.say("4 x Fenixway Valor 87 295/80R22.5");
    let out = await w.say("cotízame 8 llantas Fenixway Valor 87 295/80R22.5 para Transportes Beta");
    expect(all(out)).toContain("Dejaste pendiente: pedido sin OC de E.T. LA ROCA");
    await w.prices.setConversation(FRANK, null);
    out = await w.say("continuar");
    expect(all(out)).toContain("Pedido");
    await w.say(ROCA_DATA);
    out = await w.say("generar así");
    expect(await obsOf(docs(out)[0])).toBe("Observaciones: OC: Por regularizar — aprobado por correo por Juan Pérez");
  });
});

describe("regularizar: `oc <empresa> <n°>` con pedidos sin OC", () => {
  it("con uno: pregunta a cuál (fecha e ítems), guarda número y adjunto, cierra la tarea y manda el Excel actualizado", async () => {
    await pedidoSinOc();
    w.client.media.set("oc-pdf", { data: Buffer.from("%PDF"), mimeType: "application/pdf", fileName: "OC 4500123.pdf" });
    let out = await w.say({ ...docMsg("oc-pdf", "OC 4500123.pdf", "application/pdf"), text: "oc roca 4500123", media: { id: "oc-pdf", mimeType: "application/pdf", fileName: "OC 4500123.pdf", caption: "oc roca 4500123" } });
    expect(all(out)).toContain("Tienes un pedido aprobado por correo sin OC");
    expect(all(out)).toContain(`1. Pedido del ${ddmmToday()} (hoy) — 4 × 295/80R22.5 18PR FENIXWAY VALOR 87 · aprobó Juan Pérez`);
    expect(buttons(out)).toEqual([`Pedido del ${ddmmToday()}`, "Pedido nuevo"]);
    out = await w.say(press(`Pedido del ${ddmmToday()}`));
    expect(all(out)).toContain("✅ OC *4500123* registrada en el pedido");
    expect(all(out)).toContain("Cerré la tarea *Pedir OC*");
    expect(buttons(out)).toEqual(["Sí, coincide", "No coincide"]);
    out = await w.say(press("Sí, coincide"));
    expect(all(out)).toContain("👌 La OC coincide con el pedido.");
    expect(all(out)).toContain("Reenvía a Patricia este Excel actualizado");
    const [doc] = docs(out);
    expect(doc.fileName).toMatch(/ - OC 4500123\.xlsx$/);
    expect(await obsOf(doc)).toBe("Observaciones: OC: 4500123");

    const [o] = await w.portal.listPurchaseOrders({ companyId: w.roca.id });
    expect(o.numero).toBe("4500123");
    expect(o.regularizadaAt).toBeInstanceOf(Date);
    expect((await w.portal.getPurchaseOrder(o.id))!.fileName).toBe("OC 4500123.pdf");
    expect(await w.portal.listPurchaseOrders({ porRegularizar: true })).toHaveLength(0);
    const tasks = (await w.portal.listNextActions({ companyId: w.roca.id })).filter((a) => a.tipo === "pedir_oc");
    expect(tasks.map((t) => [t.estado, t.resultado])).toEqual([["hecha", "oc_regularizada"]]);
    expect(await getPending(w.portal, FRANK, new Date())).toBeNull();
    // ya no hay pedidos sin OC: la siguiente OC es un pedido nuevo
    out = await w.say("oc roca 4500124");
    expect(all(out)).toContain("OC *4500124* de *E.T. LA ROCA* registrada");
  });

  it("con varios: botones por fecha, elegir el segundo; la OC que no coincide avisa las diferencias sin cambiar nada", async () => {
    await pedidoSinOc("Juan Pérez, ayer", "4 x Fenixway Valor 87 295/80R22.5");
    await pedidoSinOc("saltar", "2 x Fenixway Valor 87 295/80R22.5");
    let out = await w.say("oc roca 4500200");
    expect(all(out)).toContain("Tienes 2 pedidos aprobados por correo sin OC");
    expect(all(out)).toContain("1. Pedido del");
    expect(all(out)).toContain("— 2 × 295/80R22.5 18PR FENIXWAY VALOR 87");
    expect(buttons(out)).toEqual([`1. Pedido ${ddmmToday()}`, `2. Pedido ${ddmmToday()}`, "Pedido nuevo"]);
    out = await w.say("el segundo");
    expect(all(out)).toContain("✅ OC *4500200* registrada");
    out = await w.say(press("No coincide"));
    expect(all(out)).toContain("Escríbeme los ítems de la OC *4500200*");
    out = await w.say("6 x Fenixway Valor 87 295/80R22.5");
    expect(all(out)).toContain("⚠️ La OC no coincide con el pedido (no cambié nada");
    expect(all(out)).toContain("*295/80R22.5 18PR FENIXWAY VALOR 87*: 6 en la OC y 4 en el pedido.");
    const orders = await w.portal.listPurchaseOrders({ companyId: w.roca.id });
    const older = orders[orders.length - 1];
    expect(older.numero).toBe("4500200");
    const items = (older.pedido as { files: { data: { items: { cantidad: number }[] } }[] }).files[0].data.items;
    expect(items.map((i) => i.cantidad)).toEqual([4]); // el pedido no cambió
    expect(orders[0]).toMatchObject({ numero: null, porRegularizar: true, regularizadaAt: null });
    // la tarea del otro sigue
    const pend = (await w.portal.listNextActions({ companyId: w.roca.id, estado: "pendiente" })).filter((a) => a.tipo === "pedir_oc");
    expect(pend.map((t) => t.origenRef)).toEqual([pedirOcRef(orders[0].id)]);
  });

  it("*Pedido nuevo*: es otra compra, sigue el pedido normal con ese número", async () => {
    await pedidoSinOc();
    await w.say("oc roca 4500300");
    const out = await w.say(press("Pedido nuevo"));
    expect(all(out)).toContain("OC *4500300* de *E.T. LA ROCA* registrada");
    const step = (await getPending(w.portal, FRANK, new Date())) as OcStep;
    expect(step.numero).toBe("4500300");
    expect(await w.portal.listPurchaseOrders({ porRegularizar: true })).toHaveLength(1);
  });

  it("por voz: «ya llegó la OC de La Roca, es la 4500123» y la elección dictada", async () => {
    await pedidoSinOc();
    let out = await w.say(voice("Ya llegó la OC de La Roca, es la 4500123."));
    expect(all(out)).toContain("OC *4500123* de *E.T. LA ROCA*");
    out = await w.say(voice("el primero"));
    expect(all(out)).toContain("✅ OC *4500123* registrada");
  });

  it("pausa a mitad (una cotización) y *Continuar* repite la pregunta de la OC", async () => {
    await pedidoSinOc();
    await w.say("oc roca 4500400");
    let out = await w.say("cotízame 8 llantas Fenixway Valor 87 295/80R22.5 para Transportes Beta");
    expect(all(out)).toContain("Dejaste pendiente: OC 4500400 de E.T. LA ROCA (falta elegir el pedido)");
    await w.prices.setConversation(FRANK, null);
    out = await w.say("continuar");
    expect(all(out)).toContain("Tienes un pedido aprobado por correo sin OC");
    expect(((await getPending(w.portal, FRANK, new Date())) as { kind: string }).kind).toBe(REG_STEP);
    out = await w.say("1");
    expect(all(out)).toContain("✅ OC *4500400* registrada");
  });

  it("OC en Excel: se compara sola con el pedido", async () => {
    await pedidoSinOc();
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("OC");
    ws.addRow(["Cantidad", "Descripción", "Precio"]);
    ws.addRow([5, "295/80R22.5 18PR FENIXWAY VALOR 87", 400]);
    w.client.media.set("oc-xlsx", { data: Buffer.from(await wb.xlsx.writeBuffer()), mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", fileName: "OC 4500500.xlsx" });
    await w.say("oc roca 4500500");
    await w.say(docMsg("oc-xlsx", "OC 4500500.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"));
    const out = await w.say("1");
    expect(all(out)).toContain("con el adjunto (OC 4500500.xlsx)");
    expect(all(out)).toContain("5 en la OC y 4 en el pedido");
    expect(docs(out)).toHaveLength(1);
  });
});

describe("Agenda: Pedir OC se repite hasta regularizar", () => {
  it("al hacerla sin OC vuelve a agendarse; regularizada, ya no", async () => {
    await pedidoSinOc();
    const [t1] = (await w.portal.listNextActions({ companyId: w.roca.id, estado: "pendiente" })).filter((a) => a.tipo === "pedir_oc");
    const r1 = await completeNextAction(w.portal, { actionId: t1.id, user: w.frank, now: new Date() });
    expect(r1.ok && r1.text).toContain("La OC sigue sin llegar: la vuelvo a agendar");
    const [t2] = (await w.portal.listNextActions({ companyId: w.roca.id, estado: "pendiente" })).filter((a) => a.tipo === "pedir_oc");
    expect(t2).toMatchObject({ origenRef: t1.origenRef, intento: 2, nota: t1.nota });
    await w.say("oc roca 4500600");
    await w.say("1");
    expect((await w.portal.listNextActions({ companyId: w.roca.id, estado: "pendiente" })).filter((a) => a.tipo === "pedir_oc")).toHaveLength(0);
  });
});

describe("textos y frases", () => {
  it("frases de pedido sin OC y de OC que llega (texto o voz); reportes no", () => {
    expect(parseOcNatural("pedido de ZBUSS sin OC, aprobó por correo")).toEqual({ empresa: "zbuss", numero: null, sinOc: true });
    expect(parseOcNatural("ZBUSS aprobó por correo, la OC llega después")).toEqual({ empresa: "zbuss", numero: null, sinOc: true });
    expect(parseOcNatural("Transportes Andes aprobó el pedido por correo.")).toEqual({ empresa: "transportes andes", numero: null, sinOc: true });
    expect(parseOcNatural("ya llegó la OC de ZBUSS, es la 4500123")).toEqual({ empresa: "zbuss", numero: "4500123", sinOc: false });
    expect(parseOcNatural("llegó la OC 4500123 de Zeta Bus")).toEqual({ empresa: "zeta bus", numero: "4500123", sinOc: false });
    expect(parseOcNatural("visité ZBUSS, aprobó por correo la cotización")).toBeNull();
    expect(parseOcNatural("el cliente aprobó por correo")).toBeNull();
    expect(parseOcNatural("sin OC, aprobó por correo")).toBeNull();
    expect(parseOcNatural("pedido de 8 llantas")).toBeNull();
    expect(splitSinOcTail("zbuss sin oc")).toBe("zbuss");
    expect(splitSinOcTail("zbuss, aprobó por correo, la OC llega después")).toBe("zbuss");
    expect(splitSinOcTail("zbuss 4500123")).toBeNull();
    for (const t of ["aún no hay oc", "Aún no hay OC (aprobó por correo)", "no hay OC", "sin OC", "aprobó por correo", "la OC llega después"]) expect([t, isSinOcAnswer(t)]).toEqual([t, true]);
    for (const t of ["sí", "no", "4 x Fenixway", "oc 4500123"]) expect([t, isSinOcAnswer(t)]).toEqual([t, false]);
  });

  it("router: las frases van al comando `oc` con el texto entero", () => {
    expect(parsePortalCommand("pedido de ZBUSS sin OC, aprobó por correo")).toEqual({ name: "oc", args: "pedido de ZBUSS sin OC, aprobó por correo" });
    expect(parsePortalCommand("ya llegó la OC de ZBUSS, es la 4500123")).toEqual({ name: "oc", args: "ya llegó la OC de ZBUSS, es la 4500123" });
    expect(parsePortalCommand("oc zbuss 4500123")).toEqual({ name: "oc", args: "zbuss 4500123" });
    expect(parsePortalCommand("visité ZBUSS, aprobó por correo")?.name).not.toBe("oc");
  });

  it("quién aprobó y cuándo (fechas siempre pasadas)", () => {
    const now = new Date("2026-12-22T15:00:00Z"); // martes
    expect(parseApproval("Juan Pérez, hoy", now)).toEqual({ por: "Juan Pérez", fecha: "2026-12-22" });
    expect(parseApproval("lo aprobó ana torres el 18/12", now)).toEqual({ por: "Ana Torres", fecha: "2026-12-18" });
    expect(parseApproval("ayer, el gerente Luis Rojas", now)).toEqual({ por: "El Gerente Luis Rojas", fecha: "2026-12-21" });
    expect(parseApproval("el lunes", now)).toEqual({ por: null, fecha: "2026-12-21" });
    expect(parseApproval("el viernes por Rosa", now)).toEqual({ por: "Rosa", fecha: "2026-12-18" });
    expect(parseApproval("30/12", now)).toEqual({ por: null, fecha: "2025-12-30" });
    expect(parseApproval("", now)).toBeNull();
    expect(porRegularizarText({ aprobadoPor: "Ana Torres", aprobadoEl: "2026-12-18" })).toBe("Por regularizar — aprobado por correo el 18/12 por Ana Torres");
    expect(porRegularizarText({})).toBe("Por regularizar — aprobado por correo");
  });

  it("elección del pedido, n° escrito y nombre del Excel", () => {
    expect(regChoice("pedido 2", ["18/12", "19/12"])).toBe(1);
    expect(regChoice("el primero", ["18/12", "19/12"])).toBe(0);
    expect(regChoice("el del 19/12", ["18/12", "19/12"])).toBe(1);
    expect(regChoice("3", ["18/12", "19/12"])).toBeNull();
    expect(regChoice("Pedido nuevo", ["18/12"])).toBe("nuevo");
    expect(typedOcNumber("n° 4500123")).toBe("4500123");
    expect(typedOcNumber("OC: 4500-123")).toBe("4500-123");
    expect(typedOcNumber("oc roca")).toBeNull();
    expect(fileWithOc("Pedido ATC - E T LA ROCA - 22-12-2026.xlsx", "4500123")).toBe("Pedido ATC - E T LA ROCA - 22-12-2026 - OC 4500123.xlsx");
  });

  it("Excel: el campo de OC va primero en Observaciones; sin él, como antes", async () => {
    const base = { fecha: "2026-12-22", atc: "Frank", cliente: { razonSocial: "E.T. LA ROCA S.R.L.", ruc: "20999000044" }, items: [{ cantidad: 2, medida: "295/80R22.5", marca: "Fenixway", modelo: "Valor 87", precioUnitarioConIgv: 472 }], observaciones: "llamar antes" };
    const read = async (buf: Buffer | Uint8Array) => {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as unknown as ArrayBuffer);
      return wb.getWorksheet("Formato de Pedido")!.getCell("C27").value;
    };
    expect(await read(await buildPedidoXlsx(base))).toBe("Observaciones: llamar antes");
    expect(await read(await buildPedidoXlsx({ ...base, oc: "Por regularizar — aprobado por correo el 18/12 por Ana" }))).toBe("Observaciones: OC: Por regularizar — aprobado por correo el 18/12 por Ana — llamar antes");
  });
});
