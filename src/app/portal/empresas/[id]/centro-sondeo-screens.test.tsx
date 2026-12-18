/**
 * Corrida P — la ficha real (server component) y sus acciones con el store JSON en memoria: lugares desde SUNAT, escritos
 * y con "Estoy aquí"; centro principal y Cómo llegar; personas, papeles y decisor principal; avance del paso 1; tipo de
 * cliente; sondeo (responder, confirmar lo propuesto, recalcular Match Venta, preguntas desactivadas aparte); oportunidad
 * sugerida con sus argumentos y el aviso al cotizar; y que un vendedor no ve ni toca lo de otro. Solo se reemplazan la
 * sesión, el store, el stock propio, la navegación y los bloques asíncronos de crédito y encuesta.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PriceRow } from "@/lib/ingest/types";
import { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import type { FleetVehicleInput, PortalUser, SunatLocalInput, SunatRecordInput } from "@/lib/portal/store/types";

const store = JsonPortalStore.memory();
let user: PortalUser;
const recalc = vi.fn(async () => null);

vi.mock("@/lib/portal/auth/session", async (orig) => ({ ...(await orig<object>()), requireUser: async () => user }));
vi.mock("@/lib/portal/store", () => ({ getPortalStore: async () => store }));
vi.mock("@/lib/portal/auth/access", async (orig) => ({ ...(await orig<object>()), botWhatsapp: () => "51999000111" }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
// el sondeo recalcula solo esa empresa (recalcMatchTrasSondeo, que no hace nada sin cambioMatch)
vi.mock("@/lib/portal/match/recalc", async (orig) => ({
  ...(await orig<object>()),
  recalcMatchTrasSondeo: (_s: unknown, _id: unknown, o: { cambioMatch: boolean }) => (o.cambioMatch ? recalc() : null),
}));
const row = (code: string, size: string, n: number, model: string): PriceRow => ({
  id: `stock-${code}`,
  provider: "PROTYRES",
  kind: "stock",
  code,
  description: `${size} FENIXWAY ${model}`,
  brand: "Fenixway",
  model,
  size,
  sizeDisplay: size,
  sizeRaw: size,
  isTyre: true,
  cost: null,
  priceIncludesTax: false,
  currency: "USD",
  stock: n,
  stockByWarehouse: { "San Luis": n },
  priceDate: "2026-11-23",
  source: "odoo",
  sourceRef: "stock.xlsx",
});
vi.mock("@/lib/store/own-stock", () => ({
  ownStockSource: () => ({ allRows: async () => [row("P0100", "11R22.5", 24, "Valor 87"), row("P0200", "295/80R22.5", 60, "Flama 66"), row("P0300", "385/65R22.5", 30, "Ancha")], listStockDeductions: async () => [] }),
}));
vi.mock("./SurveyBlock", () => ({ SurveyBlock: () => null }));
vi.mock("../../_components/CreditBlock", () => ({ CreditBlock: () => null }));

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");
const piezas = { tipoVia: null, nombreVia: null, tipoZona: null, nombreZona: null, numero: null, interior: null, lote: null, dpto: null, manzana: null, kilometro: null };

let frank: PortalUser;
let otro: PortalUser;
let sup: PortalUser;
let A: number; // de Frank
let B: number; // de otro vendedor
let C: number; // cliente nuestro que compra a "Neumáticos Lima"
const RUC_A = "20700000001";

async function ficha(id: number): Promise<{ html: string; t: string }> {
  const { default: Page } = await import("./page");
  const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ id: String(id) }), searchParams: Promise.resolve({}) }));
  return { html, t: text(html) };
}

/** Corre una server action con un formulario; devuelve a dónde redirigió (aviso o error). */
async function act(fn: (f: FormData) => Promise<void>, fields: Record<string, string | number | (string | number)[]>): Promise<string> {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const x of Array.isArray(v) ? v : [v]) f.append(k, String(x));
  try {
    await fn(f);
  } catch (e) {
    const m = /^redirect:(.*)$/.exec((e as Error).message);
    if (m) return decodeURIComponent(m[1].replace(/\+/g, " "));
    throw e;
  }
  throw new Error("la acción no redirigió");
}

const vehicles = (companyId: number, n: number): FleetVehicleInput[] =>
  Array.from({ length: n }, (_, i) => ({ companyId, placa: `CS${companyId}-${i}`, marca: "VOLVO", clase: "TRACTO", anio: 2019, ejes: 3, llantas: 10, llantasFuente: null, pesoBruto: null, chasis: null, departamento: "LIMA", origen: "carga", medidaProbable: "11R22.5", confianza: "alta" }));

beforeAll(async () => {
  frank = await store.upsertUser({ nombre: "Frank Rodríguez", whatsapp: "51900000101", rol: "vendedor" });
  otro = await store.upsertUser({ nombre: "Otra Vendedora", whatsapp: "51900000102", rol: "vendedor" });
  sup = await store.upsertUser({ nombre: "Sara Supervisora", whatsapp: "51900000103", rol: "supervisor" });
  const up = await store.upsertCompanies([
    { ruc: RUC_A, razonSocial: "TRANSPORTES CENTRO PRUEBA S.A.C.", sector: "carga", departamento: "LIMA", unidades: 12, llantasPiso: 120 },
    { ruc: "20700000002", razonSocial: "AJENA DE OTRA S.A.C.", sector: "pasajeros", departamento: "LIMA", unidades: 8 },
    { ruc: "20700000003", razonSocial: "CLIENTE GANADO S.A.C.", sector: "carga", departamento: "LIMA", unidades: 5 },
  ]);
  A = up.ids[RUC_A]!;
  B = up.ids["20700000002"]!;
  C = up.ids["20700000003"]!;
  await store.setOwner(A, frank.id);
  await store.setOwner(B, otro.id);
  await store.updateCompany(C, { esCliente: true });
  await store.upsertFleet(vehicles(A, 12));
  const rec: SunatRecordInput = { ruc: RUC_A, encontrado: true, razonSocial: null, estado: "ACTIVO", condicion: "HABIDO", ubigeo: "150103", departamento: "LIMA", provincia: "LIMA", distrito: "ATE", direccion: "Av. Fiscal 100, Ate, Lima", piezas, anexos: 1, fecha: "2026-11-23" };
  await store.upsertSunat([rec]);
  const loc: SunatLocalInput = { ruc: RUC_A, ubigeo: "150119", departamento: "LIMA", provincia: "LIMA", distrito: "LURIN", direccion: "Antigua Panamericana Sur Km 38, Lurín, Lima", piezas, fecha: "2026-11-23" };
  await store.replaceSunatLocales([RUC_A], [loc]);
  // precio de referencia de 11R22.5: ventas a otros clientes en los últimos 12 meses
  const hoy = new Date();
  const dia = (d: number) => new Date(hoy.getTime() - d * 86_400_000).toISOString().slice(0, 10);
  await store.insertSales([1000, 1100, 1200, 1300, 1400].map((p, i) => ({ fecha: dia(30 + i * 20), ruc: "20800000009", medida: "11R22.5", marca: "FENIXWAY", cantidad: 4, precioUnitario: p, origen: "excel" })));
  await store.setMatchPriority("P0200", true, { userId: sup.id, accion: "activar" });
});

describe("paso 1: lugares y centro de compra", () => {
  it("sin lugares: Centro de compra por ubicar, el domicilio fiscal y el local anexo de SUNAT listos para agregar; no hay «dirección de operación»", async () => {
    user = frank;
    const { t } = await ficha(A);
    // corrida U: el comportamiento pedido cambia la etiqueta: en el bloque, el estado sin repetir "Centro de compra"; arriba, con su nombre
    expect(t).toContain("Centro de compra y lugares Por ubicar");
    expect(t).toContain("Domicilio fiscal: Av. Fiscal 100, Ate, Lima");
    expect(t).toContain("Local anexo: Antigua Panamericana Sur Km 38, Lurín, Lima");
    expect(t).not.toContain("dirección de operación");
    expect(t).toContain("Estoy aquí");
  });

  it("desde SUNAT: el domicilio fiscal (oficina) y el local anexo, sin duplicar", async () => {
    user = frank;
    const { lugarSunatAction } = await import("./centro-actions");
    expect(await act(lugarSunatAction, { companyId: A, sunat: "fiscal" })).toContain("aviso=Lugar agregado desde SUNAT.");
    expect(await act(lugarSunatAction, { companyId: A, sunat: "fiscal" })).toContain("aviso=");
    const locales = await store.listSunatLocales(RUC_A);
    await act(lugarSunatAction, { companyId: A, sunat: locales[0].id });
    const lugares = await store.listPlaces(A);
    expect(lugares.map((p) => [p.origen, p.tipo, p.direccion])).toEqual([
      ["fiscal", "oficina", "Av. Fiscal 100, Ate, Lima"],
      ["anexo", "otro", "Antigua Panamericana Sur Km 38, Lurín, Lima"],
    ]);
    const { t } = await ficha(A);
    expect(t).not.toContain("Desde SUNAT"); // ya no queda nada de SUNAT por agregar
    expect(t).toContain("origen: domicilio fiscal de SUNAT");
  });

  it("escrito a mano, y con «Estoy aquí» (permiso concedido: coordenadas; negado: se guarda igual con la dirección)", async () => {
    user = frank;
    const { agregarLugarAction } = await import("./centro-actions");
    // permiso negado: el componente deja lat/lng vacías y el lugar se guarda con la dirección escrita
    expect(await act(agregarLugarAction, { companyId: A, tipo: "taller", direccion: "Calle Taller 5", distrito: "Ate", referencia: "Portón azul frente al grifo", lat: "", lng: "" })).toContain("aviso=Lugar guardado.");
    // permiso concedido: el punto exacto
    expect(await act(agregarLugarAction, { companyId: A, tipo: "patio", nombre: "Base Lurín", distrito: "Lurín", unidades: "9", lat: "-12.2745", lng: "-76.8712", esCentro: "1" })).toContain("aviso=Lugar guardado como centro de compra.");
    expect(await act(agregarLugarAction, { companyId: A, tipo: "patio" })).toContain("error=Escribe la dirección o el distrito, o usa «Estoy aquí».");
    const lugares = await store.listPlaces(A);
    const patio = lugares.find((p) => p.nombre === "Base Lurín")!;
    expect(patio).toMatchObject({ origen: "ubicacion", lat: -12.2745, lng: -76.8712, esCentro: true, centroPrincipal: true, unidades: 9 });
    expect(lugares.find((p) => p.tipo === "taller")).toMatchObject({ origen: "escrito", lat: null, referencia: "Portón azul frente al grifo" });
  });

  it("centro principal primero, con su etiqueta; Cómo llegar va al punto exacto; la línea de dirección usa el centro", async () => {
    user = frank;
    const { html, t } = await ficha(A);
    // corrida U: el comportamiento pedido cambia la etiqueta: en el bloque, el estado sin repetir "Centro de compra"; arriba, con su nombre
    expect(t).toContain("Centro de compra y lugares Ubicado");
    expect(t.indexOf("Patio · Base Lurín Centro de compra principal")).toBeGreaterThan(-1);
    expect(t.indexOf("Patio · Base Lurín")).toBeLessThan(t.indexOf("Oficina Av. Fiscal 100"));
    expect(html).toContain('href="https://www.google.com/maps/search/?api=1&amp;query=-12.2745,-76.8712"');
    expect(t).toContain("Centro de compra principal (Patio · Base Lurín)");
    expect(t).toContain("Domicilio fiscal Av. Fiscal 100, Ate, Lima");
    // otro lugar como principal: pasa adelante y el anterior queda como centro
    const { centroPrincipalAction } = await import("./centro-actions");
    const anexo = (await store.listPlaces(A)).find((p) => p.origen === "anexo")!;
    expect(await act(centroPrincipalAction, { companyId: A, placeId: anexo.id })).toContain("aviso=Centro de compra principal");
    const after = await store.listPlaces(A);
    expect(after[0]).toMatchObject({ id: anexo.id, centroPrincipal: true });
    expect(after.find((p) => p.nombre === "Base Lurín")).toMatchObject({ esCentro: true, centroPrincipal: false });
    expect((await store.getCompany(A))?.direccion).toBe("Antigua Panamericana Sur Km 38, Lurín, Lima");
  });

  it("editar un lugar sin «Estoy aquí» conserva sus coordenadas", async () => {
    user = frank;
    const { editarLugarAction } = await import("./centro-actions");
    const patio = (await store.listPlaces(A)).find((p) => p.nombre === "Base Lurín")!;
    expect(await act(editarLugarAction, { companyId: A, placeId: patio.id, tipo: "patio", nombre: "Base Lurín", distrito: "Lurín", direccion: "Km 38.5", lat: "", lng: "", esCentro: "1" })).toContain("aviso=Lugar actualizado.");
    expect(await store.getPlace(patio.id)).toMatchObject({ direccion: "Km 38.5", lat: -12.2745, lng: -76.8712, esCentro: true });
  });
});

describe("paso 1: personas, papeles, decisor y avance", () => {
  it("visita a la oficina (que no es centro) cuenta; personas con lugar y varios papeles; el decisor principal cambia el avance y Llamar", async () => {
    user = frank;
    const { visitaLugarAction, guardarPersonaAction, decisorAction } = await import("./centro-actions");
    const ofi = (await store.listPlaces(A)).find((p) => p.origen === "fiscal")!;
    expect(await act(visitaLugarAction, { companyId: A, placeId: ofi.id })).toContain("aviso=Visita registrada en este lugar.");
    expect((await store.centroResumen([A]))[0]).toMatchObject({ oficinaVisitada: true });
    const patio = (await store.listPlaces(A)).find((p) => p.nombre === "Base Lurín")!;
    await act(guardarPersonaAction, { companyId: A, nombre: "Carlos Llantero", cargo: "Jefe de mantenimiento", telefono: "987654321", lugarId: patio.id, papel: ["usa", "influye"] });
    await act(guardarPersonaAction, { companyId: A, nombre: "Lucía Logística", cargo: "Logística", telefono: "912345678", papel: ["compra", "paga"] });
    let { t } = await ficha(A);
    // corrida U: el comportamiento pedido cambia la etiqueta: en el bloque, el estado sin repetir "Centro de compra"; arriba, con su nombre
    expect(t).toContain("Centro de compra y lugares Ubicado");
    expect(t).toContain("Carlos Llantero · Jefe de mantenimiento Influye Usa las llantas En: Patio · Base Lurín");
    expect(t).toContain("Lucía Logística · Logística Compra Paga");
    expect(t).toContain("Falta saber quién decide");
    expect(t).toContain("Llamar a Lucía WhatsApp (compra)");
    const carlos = (await store.listContacts(A)).find((c) => c.nombre === "Carlos Llantero")!;
    expect(await act(decisorAction, { companyId: A, contactId: carlos.id })).toContain("aviso=Carlos Llantero es el decisor principal.");
    const r = await ficha(A);
    t = r.t;
    expect(t).toContain("Decide: Carlos Llantero");
    expect(t).toContain("Carlos Llantero · Jefe de mantenimiento Decisor principal Decide Influye Usa las llantas");
    expect(t).toContain("Llamar a Carlos WhatsApp (decisor principal)");
    expect(r.html).toContain('href="https://wa.me/51987654321"');
    // corrida U: el comportamiento pedido cambia la etiqueta: en el bloque, el estado sin repetir "Centro de compra"; arriba, con su nombre
    expect(t).toContain("RUC 20700000001 · Carga · LIMA Centro de compra: decisor identificado");
  });
});

describe("tipo de cliente", () => {
  it("sugerido con su motivo; el dueño lo confirma con un toque; un vendedor no lo cambia en una empresa sin dueño", async () => {
    user = frank;
    let { t } = await ficha(A);
    expect(t).toContain("Tipo de cliente: Flota sugerido (12 vehículos en el padrón)");
    const { tipoClienteAction } = await import("./centro-actions");
    expect(await act(tipoClienteAction, { companyId: A, tipo: "flota" })).toContain("aviso=Tipo de cliente guardado.");
    t = (await ficha(A)).t;
    expect(t).toContain("Tipo de cliente: Flota");
    expect(t).not.toContain("Tipo de cliente: Flota sugerido");
    expect(await act(tipoClienteAction, { companyId: C, tipo: "revendedor" })).toContain("error=Solo el dueño de la empresa");
    expect((await store.getCompany(C))?.tipoCliente ?? null).toBeNull();
  });
});

describe("paso 2: sondeo y oportunidad", () => {
  it("indicador, lo propuesto con su origen (confirmar guarda con origen sistema) y responder por tipo; medidas recalculan Match Venta", async () => {
    user = frank;
    let { t } = await ficha(A);
    expect(t).toContain("Sondeo 0 de 12 · faltan 3 clave");
    expect(t).toContain("propuesto 11R22.5 (12 unid.) Inferidas de la flota del padrón");
    expect(t).toContain("propuesto Carga Según el padrón del MTC (sector carga)");
    expect(t).toContain("Responde las preguntas clave del sondeo");
    const preguntas = await store.listSondeoPreguntas({ juego: "principal" });
    const q = (clave: string) => preguntas.find((p) => p.clave === clave)!;
    const { confirmarPropuestaAction, responderSondeoAction } = await import("./sondeo-actions");
    recalc.mockClear();
    expect(await act(confirmarPropuestaAction, { companyId: A, preguntaId: q("medidas").id, idx: 0 })).toContain("aviso=Respuesta guardada.");
    expect(recalc).toHaveBeenCalledTimes(1);
    expect((await store.listSondeoRespuestas(A)).find((r) => r.preguntaId === q("medidas").id)).toMatchObject({ origen: "sistema", userId: frank.id, valor: { tipo: "medida", medidas: [{ medida: "11R22.5", unidades: 12 }] } });
    await act(responderSondeoAction, { companyId: A, preguntaId: q("volumen").id, numero: "40", periodo: "mes" });
    expect(recalc).toHaveBeenCalledTimes(2);
    await act(responderSondeoAction, { companyId: A, preguntaId: q("costo_km").id, si: "0" });
    await act(responderSondeoAction, { companyId: A, preguntaId: q("reencauche").id, si: "1", detalle: "Con Reencauchadora Sur, 2 veces" });
    await act(responderSondeoAction, { companyId: A, preguntaId: q("operacion").id, opcion: "A provincias" });
    await act(responderSondeoAction, { companyId: A, preguntaId: q("servicio").id, opcion: "Mina" });
    expect(await act(responderSondeoAction, { companyId: A, preguntaId: q("operacion").id })).toContain("error=«Tipo de operación»: elige una opción.");
    t = (await ficha(A)).t;
    expect(t).toContain("Sondeo 6 de 12 · falta 1 clave");
    expect(t).toContain("Llantas que compran clave 40 al mes Frank Rodríguez");
    expect(t).toContain("¿Reencauchan? Sí (Con Reencauchadora Sur, 2 veces)");
    expect(t).toContain("Medidas que usan clave 11R22.5 (12 unid.) Frank Rodríguez");
    expect(t).toContain("confirmado de lo que sabía el sistema");
    expect(recalc).toHaveBeenCalledTimes(2); // costo_km, reencauche...: no tocan el match
  });

  it("«a quién le compran» sugiere lo escrito en otras empresas; con las claves sale la oportunidad: oferta, valor, argumentos, Cotizar con aviso y Agendar", async () => {
    user = sup;
    const { responderSondeoAction } = await import("./sondeo-actions");
    const prov = (await store.listSondeoPreguntas({ juego: "principal" })).find((p) => p.clave === "proveedor")!;
    await act(responderSondeoAction, { companyId: C, preguntaId: prov.id, texto: "Neumáticos Lima" });
    user = frank;
    let { html } = await ficha(A);
    expect(html).toContain('<option value="Neumáticos Lima">');
    await act(responderSondeoAction, { companyId: A, preguntaId: prov.id, texto: "NEUMATICOS LIMA SAC" });
    const r = await ficha(A);
    html = r.html;
    const t = r.t;
    expect(t).toContain("Sondeo 7 de 12 · claves completas");
    // qué ofrecer: exacto y migración marcada; la prioritaria primero; la ancha no
    expect(t).toContain("Qué ofrecer 295/80R22.5 Fenixway Flama 66 · 60 disponibles prioritario migración desde 11R22.5 11R22.5 Fenixway Valor 87 · 24 disponibles");
    expect(t).not.toContain("385/65R22.5 Fenixway Ancha");
    // 40 al mes = 480 al año × S/ 1,100 a S/ 1,300
    expect(t).toContain("S/ 528,000 a S/ 624,000 al año estimado");
    expect(t).toContain("480 llantas al año (lo que dijeron) × precio de referencia: 11R22.5 S/ 1,100 a S/ 1,300 por llanta (5 ventas nuestras en 12 meses)");
    for (const id of ["costo_km", "reencauche", "provincias", "mina", "proveedor"]) expect(html).toContain(`data-arg="${id}"`);
    expect(t).toContain("Le compran a NEUMATICOS LIMA SAC: ya le ganamos clientes a ese proveedor (CLIENTE GANADO S.A.C.); menciónalo.");
    // Cotizar: el texto para el bot con cliente, producto y medida; Frank ya tiene decisor y claves: sin aviso
    expect(t).toContain("Fenixway Flama 66 295/80R22.5 x40 para TRANSPORTES CENTRO PRUEBA S.A.C. RUC 20700000001");
    expect(html).toContain(`href="https://wa.me/51999000111?text=${encodeURIComponent("Fenixway Flama 66 295/80R22.5 x40 para TRANSPORTES CENTRO PRUEBA S.A.C. RUC 20700000001").replace(/'/g, "%27")}"`);
    expect(t).not.toContain("Ojo: vas a cotizar");
    expect(t).toContain("Agendar");
    // corrida M: Agendar abre la hoja inferior (Visita ya marcada, ligada al producto) en vez del formulario de visita
    expect(html).toMatch(/<a class="pt-btn pt-btn-sm" href="\/portal\/empresas\/\d+#agendar" role="button">Agendar<\/a>/);
  });

  it("aviso de una línea al cotizar sin decisor (deja continuar)", async () => {
    user = frank;
    await store.setDecisorPrincipal(A, null);
    for (const c of await store.listContacts(A)) await store.updateContact(c.id, { papeles: (c.papeles ?? []).filter((p) => p !== "decide") });
    const { t } = await ficha(A);
    expect(t).toContain("Cotizar Ojo: vas a cotizar sin saber quién decide. Escríbele esto al bot para cotizar");
    expect(t).toContain("Abrir el bot");
  });

  it("desactivar una pregunta no borra su respuesta: se muestra aparte y deja de contar", async () => {
    user = frank;
    const reenc = (await store.listSondeoPreguntas({ juego: "principal" })).find((p) => p.clave === "reencauche")!;
    await store.updateSondeoPregunta(reenc.id, { activa: false });
    const { t } = await ficha(A);
    expect(t).toContain("Sondeo 6 de 11 · claves completas");
    expect(t).toContain("Otras respuestas guardadas (1): preguntas desactivadas o de otro juego ¿Reencauchan? (desactivada) Sí (Con Reencauchadora Sur, 2 veces)");
    await store.updateSondeoPregunta(reenc.id, { activa: true });
  });
});

describe("privacidad entre vendedores", () => {
  it("un vendedor no ve lugares, personas ni sondeo de otro, ni puede tocarlos", async () => {
    user = otro;
    const { agregarLugarAction } = await import("./centro-actions");
    await act(agregarLugarAction, { companyId: B, tipo: "patio", direccion: "Patio de Otra 1" });
    user = frank;
    const { t, html } = await ficha(B);
    expect(t).toContain("Las personas, los lugares y el sondeo de esta empresa los ve su vendedor.");
    expect(t).not.toContain("Patio de Otra 1"); // ni en los lugares ni en la actividad
    expect(html).not.toContain('id="sondeo"');
    expect(html).not.toContain('id="lugares"');
    expect(await act(agregarLugarAction, { companyId: B, tipo: "patio", direccion: "Intruso 1" })).toContain("error=Esa empresa es de otro vendedor");
    const { guardarPersonaAction } = await import("./centro-actions");
    expect(await act(guardarPersonaAction, { companyId: B, nombre: "Intruso" })).toContain("error=Esa empresa es de otro vendedor");
    const { responderSondeoAction } = await import("./sondeo-actions");
    const prov = (await store.listSondeoPreguntas({ juego: "principal" })).find((p) => p.clave === "proveedor")!;
    expect(await act(responderSondeoAction, { companyId: B, preguntaId: prov.id, texto: "X" })).toContain("error=Esa empresa es de otro vendedor");
    expect((await store.listPlaces(B)).map((p) => p.direccion)).toEqual(["Patio de Otra 1"]);
    expect(await store.listContacts(B)).toEqual([]);
    expect(await store.listSondeoRespuestas(B)).toEqual([]);
    // el supervisor sí lo ve
    user = sup;
    expect((await ficha(B)).t).toContain("Patio de Otra 1");
  });
});

describe("personas y lugares repetidos en la ficha", () => {
  async function fichaSp(id: number, sp: Record<string, string>): Promise<{ html: string; t: string }> {
    const { default: Page } = await import("./page");
    const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ id: String(id) }), searchParams: Promise.resolve(sp) }));
    return { html, t: text(html) };
  }

  it("agregar una persona con el mismo celular la actualiza; si solo se parece, pregunta «¿Es la misma persona?» y respeta la respuesta", async () => {
    user = frank;
    const D = (await store.upsertCompanies([{ ruc: "20700000044", razonSocial: "REPETIDOS FICHA S.A.C.", sector: "carga", departamento: "LIMA", unidades: 10 }])).ids["20700000044"]!;
    await store.setOwner(D, frank.id);
    const { guardarPersonaAction } = await import("./centro-actions");
    await act(guardarPersonaAction, { companyId: D, nombre: "Carlos Quispe", cargo: "jefe de flota", telefono: "987654321", papel: "influye" });
    const r1 = await act(guardarPersonaAction, { companyId: D, nombre: "Carlos Quispe", cargo: "Jefe de mantenimiento", telefono: "987 654 321", papel: "usa" });
    expect(r1).toContain("aviso=Carlos Quispe ya estaba: la actualicé (papeles sumados, cargo nuevo).");
    expect(await store.listContacts(D)).toHaveLength(1);
    // "Carlos" se parece: vuelve a la ficha con la pregunta y lo escrito
    const r2 = await act(guardarPersonaAction, { companyId: D, nombre: "Carlos", cargo: "llantero", papel: "usa" });
    const u = new URL(`https://x${r2}`);
    expect(u.searchParams.get("duda")).toBe(String((await store.listContacts(D))[0].id));
    const { t } = await fichaSp(D, { duda: u.searchParams.get("duda")!, dp: u.searchParams.get("dp")! });
    expect(t).toContain("¿Es la misma persona? Escribiste Carlos (llantero) y ya está Carlos Quispe (Jefe de mantenimiento, 987654321).");
    expect(t).toContain("Sí, es la misma");
    expect(t).toContain("No, es otra persona");
    expect(await act(guardarPersonaAction, { companyId: D, nombre: "Carlos", cargo: "llantero", papel: "usa", mismaPersona: "no" })).toContain("aviso=Persona guardada.");
    expect((await store.listContacts(D)).map((c) => c.nombre)).toEqual(["Carlos Quispe", "Carlos"]);
  });

  it("aviso de repetidos con «Fusionar» (personas y lugares) y «Fusionar con…» en cada uno; fusionar no pierde datos", async () => {
    user = frank;
    const E = (await store.upsertCompanies([{ ruc: "20700000055", razonSocial: "FUSIONES FICHA S.A.C.", sector: "carga", departamento: "LIMA", unidades: 10 }])).ids["20700000055"]!;
    await store.setOwner(E, frank.id);
    const a = await store.addContact({ companyId: E, nombre: "Carlos Quispe", cargo: "jefe de flota", telefono: "987654321", papeles: ["influye"] });
    const b = await store.addContact({ companyId: E, nombre: "Carlos Quispe", cargo: "Jefe de mantenimiento", telefono: "987654321", papeles: ["usa"] });
    const op = await store.addPlace({ companyId: E, tipo: "otro", direccion: "Antigua Panamericana Sur km 38", origen: "operacion" });
    const patio = await store.addPlace({ companyId: E, tipo: "patio", nombre: "Base Lurín", direccion: "Antigua Panamericana Sur km 38", distrito: "Lurín", origen: "ubicacion", lat: -12.27, lng: -76.87, esCentro: true });
    const { t } = await ficha(E);
    expect(t).toContain("Parece que hay personas repetidas: Carlos Quispe y Carlos Quispe parecen la misma persona (mismo celular). Fusionar");
    expect(t).toContain("Parece que hay lugares repetidos: Patio · Base Lurín y Otro parecen el mismo lugar (misma dirección). Fusionar");
    expect(t).toContain("Fusionar con (si es el mismo)");
    const { fusionarPersonasAction, fusionarLugaresAction } = await import("./centro-actions");
    expect(await act(fusionarPersonasAction, { companyId: E, keepId: a.id, dropId: b.id })).toContain("aviso=Personas unidas en Carlos Quispe.");
    expect(await store.listContacts(E)).toEqual([expect.objectContaining({ papeles: ["influye", "usa"], telefono: "987654321" })]);
    expect(await act(fusionarLugaresAction, { companyId: E, keepId: op.id, dropId: patio.id })).toContain("aviso=Lugares unidos.");
    expect(await store.listPlaces(E)).toEqual([expect.objectContaining({ id: patio.id, centroPrincipal: true, tipo: "patio" })]);
    const t2 = (await ficha(E)).t;
    expect(t2).not.toContain("parecen la misma persona");
    expect(t2).not.toContain("parecen el mismo lugar");
    // otro vendedor no puede fusionar
    user = otro;
    const c = await store.addContact({ companyId: E, nombre: "X Y" });
    const d = await store.addContact({ companyId: E, nombre: "X Y" });
    expect(await act(fusionarPersonasAction, { companyId: E, keepId: c.id, dropId: d.id })).toContain("error=");
    user = frank;
  });
});
