/**
 * Corrida P, gestión — cartera inventada para las pruebas del tablero de los pasos 1 y 2 y de la exportación (solo
 * pruebas). Store JSON en memoria; fechas explícitas para que cada logro caiga en su semana.
 *
 *   Frank (vendedor): F1..F6 flotas, todas con decisor; F1..F3 cotizadas, F1 con pedido; F1 y F2 con las claves del
 *     sondeo (F1 completo); F1 con oficina visitada; F1 y F2 con centro ubicado; FR, un revendedor (razón social con
 *     "llantas") con su sondeo corto.
 *   Mia (vendedora): M1..M3 flotas sin decisor; M1 cotizada (oportunidad con cotización enlazada); M3 con un centro sin
 *     actividad (su fecha es la de creación).
 *   L1: flota sin dueño (no cuenta en el tablero) con un lugar.
 */
import { JsonPortalStore } from "../store/json-portal-store";
import type { PortalUser, SondeoPregunta } from "../store/types";
import { ensureSondeoPreguntas } from "../sondeo/estado";

/** Miércoles 25/11/2026, 12:00 en Lima. */
export const NOW = new Date("2026-11-25T17:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
/** `n` días antes de NOW. */
export const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);

export interface CentroFixture {
  store: JsonPortalStore;
  frank: PortalUser;
  mia: PortalUser;
  sup: PortalUser;
  tec: PortalUser;
  admin: PortalUser;
  ids: Record<string, number>;
  preguntas: SondeoPregunta[];
}

export async function centroFixture(): Promise<CentroFixture> {
  const store = JsonPortalStore.memory();
  const frank = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000301", rol: "vendedor" });
  const mia = await store.upsertUser({ nombre: "Mia Prueba", whatsapp: "51900000302", rol: "vendedor" });
  const sup = await store.upsertUser({ nombre: "Susana Supervisora", whatsapp: "51900000303", rol: "supervisor" });
  const tec = await store.upsertUser({ nombre: "Tito Técnico", whatsapp: "51900000304", rol: "tecnico" });
  const admin = await store.upsertUser({ nombre: "Ada Admin", whatsapp: "51900000305", rol: "admin" });
  const names: Record<string, string> = {
    F1: "TRANSPORTES UNO PRUEBA S.A.C.",
    F2: "TRANSPORTES DOS PRUEBA S.A.C.",
    F3: "TRANSPORTES TRES PRUEBA S.A.C.",
    F4: "TRANSPORTES CUATRO PRUEBA S.A.C.",
    F5: "TRANSPORTES CINCO PRUEBA S.A.C.",
    F6: "TRANSPORTES SEIS PRUEBA S.A.C.",
    FR: "LLANTAS DEL NORTE PRUEBA E.I.R.L.",
    M1: "CARGA UNO MIA S.A.C.",
    M2: "CARGA DOS MIA S.A.C.",
    M3: "CARGA TRES MIA S.A.C.",
    L1: "EMPRESA LIBRE PRUEBA S.A.C.",
  };
  const keys = Object.keys(names);
  const up = await store.upsertCompanies(keys.map((k, i) => ({ ruc: `2060000${String(i + 1).padStart(4, "0")}`, razonSocial: names[k], unidades: k === "FR" ? 0 : 12 })));
  const ids: Record<string, number> = {};
  keys.forEach((k, i) => (ids[k] = up.ids[`2060000${String(i + 1).padStart(4, "0")}`]!));
  for (const k of keys) if (k.startsWith("F")) await store.setOwner(ids[k], frank.id);
  for (const k of ["M1", "M2", "M3"]) await store.setOwner(ids[k], mia.id);

  const preguntas = await ensureSondeoPreguntas(store);
  const q = (juego: string, clave: string) => preguntas.find((p) => p.juego === juego && p.clave === clave)!.id;

  // F1: oficina visitada hace 7 días (semana anterior), centro marcado hoy, decisor hace 7 días
  const ofi = await store.addPlace({ companyId: ids.F1, tipo: "oficina", direccion: "Av. Prueba 100", distrito: "Surco", origen: "escrito", createdBy: frank.id });
  await store.markPlaceVisited(ofi.id, daysAgo(7));
  await store.addActivity({ companyId: ids.F1, userId: frank.id, tipo: "visita", occurredAt: daysAgo(7), data: { evento: "visita_lugar", lugarId: ofi.id } });
  const patio = await store.addPlace({ companyId: ids.F1, tipo: "patio", direccion: "Panamericana Sur km 38", distrito: "Lurín", referencia: "portón azul", unidades: 10, lat: -12.27, lng: -76.87, origen: "ubicacion", esCentro: true, createdBy: frank.id });
  await store.addActivity({ companyId: ids.F1, userId: frank.id, tipo: "nota", occurredAt: daysAgo(0.1), data: { evento: "centro", lugarId: patio.id } });
  // F2: centro hace 14 días
  const p2 = await store.addPlace({ companyId: ids.F2, tipo: "base", direccion: "Carretera Central km 5", distrito: "Huancayo", origen: "escrito", esCentro: true });
  await store.addActivity({ companyId: ids.F2, userId: frank.id, tipo: "nota", occurredAt: daysAgo(14), data: { evento: "centro", lugarId: p2.id } });
  // M3: centro sin actividad
  await store.addPlace({ companyId: ids.M3, tipo: "patio", direccion: "Av. Mia 3", origen: "escrito", esCentro: true });
  // L1: sin dueño, con lugar
  await store.addPlace({ companyId: ids.L1, tipo: "oficina", direccion: "Jr. Libre 1", origen: "escrito" });

  // decisores de Frank: F1 hace 7 días (actividad), F2..F6 por papel "Decide" (sin actividad)
  for (const k of ["F1", "F2", "F3", "F4", "F5", "F6"]) {
    const c = await store.addContact({ companyId: ids[k], nombre: `Decisor ${k}`, cargo: "Gerente", telefono: "51987000111", papeles: ["decide"], createdBy: frank.id });
    if (k === "F1") {
      await store.setDecisorPrincipal(ids.F1, c.id);
      await store.addActivity({ companyId: ids.F1, userId: frank.id, tipo: "nota", occurredAt: daysAgo(7), data: { evento: "decisor", contactId: c.id } });
    }
  }
  // Mia: una persona que solo influye (no es decisor)
  await store.addContact({ companyId: ids.M2, nombre: "Carlos Llantero", telefono: "51987000222", papeles: ["usa"] });

  // sondeo: F1 completo hace 7 días; F2 solo las claves, hoy; M1 con proveedor (variante) sin volumen
  const todas = preguntas.filter((p) => p.juego === "principal" && p.activa);
  const valor = (clave: string, i: number) => {
    switch (clave) {
      case "medidas":
        return { tipo: "medida" as const, medidas: [{ medida: "12R22.5", unidades: 10 }] };
      case "marcas":
        return { tipo: "marca" as const, marcas: i === 0 ? ["Aeolus", "Goodyear"] : ["AEOLUS"] };
      case "proveedor":
        return { tipo: "texto" as const, texto: i === 0 ? "Llantas Perú S.A.C." : "LLANTAS PERU SAC" };
      case "volumen":
        return { tipo: "numero" as const, numero: i === 0 ? 40 : 300, periodo: i === 0 ? ("mes" as const) : ("anio" as const) };
      case "costo_km":
      case "reencauche":
        return { tipo: "si_no" as const, si: false };
      case "operacion":
        return { tipo: "opcion" as const, opcion: "Local" };
      case "servicio":
        return { tipo: "opcion" as const, opcion: "Carga" };
      case "como_compran":
        return { tipo: "opciones" as const, opciones: ["WhatsApp"] };
      default:
        return { tipo: "texto" as const, texto: "a fin de mes" };
    }
  };
  await store.addSondeoRespuestas(todas.map((p) => ({ companyId: ids.F1, preguntaId: p.id, valor: valor(p.clave, 0), origen: "voz" as const, userId: frank.id, createdAt: daysAgo(7) })));
  await store.addSondeoRespuestas(
    todas.filter((p) => p.esClave || p.clave === "marcas").map((p) => ({ companyId: ids.F2, preguntaId: p.id, valor: valor(p.clave, 1), origen: "portal" as const, userId: frank.id, createdAt: daysAgo(0.1) })),
  );
  await store.addSondeoRespuestas([{ companyId: ids.M1, preguntaId: q("principal", "proveedor"), valor: { tipo: "texto", texto: "llantas  perú / Neumáticos del Sur E.I.R.L." }, origen: "bot", userId: mia.id, createdAt: daysAgo(3) }]);
  // revendedor: su juego corto
  await store.addSondeoRespuestas([{ companyId: ids.FR, preguntaId: q("revendedor", "marcas_mueve"), valor: { tipo: "marca", marcas: ["Aeolus"] }, origen: "portal", userId: frank.id, createdAt: daysAgo(2) }]);

  // resultado: F1..F3 cotizadas (actividad), M1 por oportunidad con cotización; F1 con pedido
  for (const k of ["F1", "F2", "F3"]) await store.addActivity({ companyId: ids[k], userId: frank.id, tipo: "cotizacion", occurredAt: daysAgo(5) });
  await store.createOpportunity({ companyId: ids.M1, ownerUserId: mia.id, quoteNumber: "2026-000123", at: daysAgo(10) });
  await store.addPurchaseOrder({ companyId: ids.F1, userId: frank.id, numero: "OC-1", createdAt: daysAgo(2) });
  // una cotización de hace más de 12 meses no cuenta
  await store.addActivity({ companyId: ids.F4, userId: frank.id, tipo: "cotizacion", occurredAt: daysAgo(400) });

  return { store, frank, mia, sup, tec, admin, ids, preguntas };
}
