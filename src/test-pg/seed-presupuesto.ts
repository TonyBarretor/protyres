/**
 * Corrida R — datos inventados para las pruebas de presupuesto de consultas: 40 empresas con flota y puntaje, un vendedor
 * con cartera (empresas asignadas, oportunidades en varias etapas, contactos, actividades, próxima acción), ventas de
 * demostración, el sondeo sembrado y (corrida R) un cálculo de Match Venta. Suficiente para que cada sección recorra sus caminos con datos (no vacía).
 */
import { defaultScoringConfig } from "../lib/portal/scoring/config";
import { recalcScores } from "../lib/portal/scoring/recalc";
import { seedDemoSales } from "../lib/portal/sales/demo";
import { ensureSondeoPreguntas } from "../lib/portal/sondeo/estado";
import type { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { StageId } from "../lib/portal/stages";
import { ensureValueLinksBatch } from "../lib/portal/survey/valor/invites";
import type { FleetVehicleInput, PortalUser, SaleInput } from "../lib/portal/store/types";

export interface SeedPresupuesto {
  vendedor: PortalUser;
  admin: PortalUser;
  empresaId: number;
  ids: number[];
}

const ETAPAS: StageId[] = ["prospecto", "cita_agendada", "visita_realizada", "cotizacion_enviada", "negociacion"];

export async function seedPresupuesto(store: PgPortalStore): Promise<SeedPresupuesto> {
  const vendedor = await store.upsertUser({ nombre: "Vendedor Prueba", whatsapp: "51900000101", rol: "vendedor" });
  const admin = await store.upsertUser({ nombre: "Admin Prueba", whatsapp: "51900000109", rol: "admin" });
  await store.upsertUser({ nombre: "Supervisor Prueba", whatsapp: "51900000105", rol: "supervisor" });
  const { ids } = await store.upsertCompanies(
    Array.from({ length: 40 }, (_, i) => ({
      ruc: `2061000${String(i).padStart(4, "0")}`,
      razonSocial: `TRANSPORTES PRESUPUESTO ${i} S.A.C.`,
      sector: (i % 2 ? "pasajeros" : "carga") as "pasajeros" | "carga",
      departamento: i % 3 === 0 ? "LIMA" : "AREQUIPA",
      provincia: i % 3 === 0 ? "LIMA" : "AREQUIPA",
      distrito: i % 3 === 0 ? "ATE" : "CERCADO",
      unidades: 10 + i * 2,
      llantasPiso: (10 + i * 2) * 6,
      antiguedadMedia: 4 + (i % 8),
    })),
  );
  const list = Object.values(ids).sort((a, b) => a - b);
  const fleet: FleetVehicleInput[] = [];
  for (const id of list)
    for (let v = 0; v < 4; v++)
      fleet.push({ companyId: id, placa: `Q${id}-${v}`, marca: id % 2 ? "SCANIA" : "VOLVO", clase: "BUS", anio: 2019, ejes: 2, llantas: 6, llantasFuente: null, pesoBruto: null, chasis: null, departamento: "LIMA", origen: "pasajeros", medidaProbable: "295/80R22.5", confianza: "alta" });
  await store.upsertFleet(fleet);
  await recalcScores(store, defaultScoringConfig(), { catalog: { stock: new Set(["295/80R22.5"]), propio: new Set(["295/80R22.5"]), proveedor: new Set(["11R22.5"]) } });
  // cartera del vendedor: 12 empresas, 8 con oportunidad, contactos y actividad
  for (let i = 0; i < 12; i++) {
    const companyId = list[i];
    await store.setOwner(companyId, vendedor.id);
    if (i < 8) {
      await store.createOpportunity({ companyId, ownerUserId: vendedor.id, etapa: ETAPAS[i % ETAPAS.length], montoEstimado: 10_000 + i * 1000, proximaAccion: "Llamar al jefe de flota", proximaAccionAt: new Date(Date.now() + (i - 3) * 86_400_000), createdBy: vendedor.id });
      await store.addContact({ companyId, nombre: `Contacto ${i}`, cargo: "Jefe de flota", telefono: `9870000${String(i).padStart(2, "0")}`, createdBy: vendedor.id });
      await store.addActivity({ companyId, userId: vendedor.id, tipo: "nota" as never, texto: "Visita a la oficina" });
    }
  }
  // corrida M: pasos tipados del vendedor (Agenda): llamadas, WhatsApp y correos de ayer, hoy y la semana, uno hecho hoy y
  // una tarea libre; las empresas 8 a 11 no tienen oportunidad (Sin próximo paso / pasos sin espejo)
  const day0 = new Date();
  const tipos = ["llamar", "whatsapp", "correo", "llamar"] as const;
  for (let i = 8; i < 12; i++) {
    const r = await store.createNextAction({ companyId: list[i], userId: vendedor.id, tipo: tipos[i - 8], dueAt: new Date(day0.getTime() + (i - 9) * 86_400_000), conHora: i % 2 === 0, origen: "agenda", createdBy: vendedor.id });
    if (i === 11 && r.action) await store.updateNextAction(r.action.id, { estado: "hecha", resultado: "contesto", doneAt: day0, doneBy: vendedor.id });
  }
  await store.createNextAction({ companyId: null, userId: vendedor.id, tipo: "libre", dueAt: day0, nota: "llevar muestras", origen: "agenda", createdBy: vendedor.id });
  await seedDemoSales(store, { count: 10, seed: 7 }).catch(() => undefined);
  // corrida R: un cálculo de Match Venta guardado (2 productos prioritarios con stock, cada empresa con match), para que
  // Match, Hoy y la ficha recorran sus caminos con resultados
  const stock = ["P9001", "P9002"].map((code, i) => ({
    code,
    rowId: code,
    provider: "propio",
    size: i ? "11R22.5" : "295/80R22.5",
    sizeDisplay: i ? "11R22.5" : "295/80R22.5",
    brand: "MARCA",
    model: `MODELO ${i}`,
    description: `LLANTA ${code}`,
    warehouses: { "San Luis": 100 + i },
    lima: 100 + i,
    reserved: 0,
    committed: 0,
    available: 100 + i,
    loadedAt: "2026-12-01",
  }));
  await store.seedMatchProducts(stock.map((x) => ({ code: x.code, aplicacion: "buses", prioridad: true })));
  const filas = list.flatMap((companyId, i) =>
    stock.map((x, j) => ({
      productCode: x.code,
      medida: x.size,
      companyId,
      ruc: `2061000${String(i).padStart(4, "0")}`,
      razonSocial: `TRANSPORTES PRESUPUESTO ${i} S.A.C.`,
      tipo: (j ? "migracion" : "directo") as "directo" | "migracion",
      pct: 40 + ((i * 7 + j * 13) % 60),
      llantasMedida: 24 + i,
      unidadesMedida: 4,
      podriaLlevar: 10 + i,
      yaCompro: i % 5 === 0,
      excluida: null,
      detalle: { encaje: 0.9, volumen: 0.5, historial: 0, puntos: { encaje: 50, volumen: 20, historial: 0, aplicacion: 0 }, desglose: "flota con esta medida" },
    })),
  );
  const data = { stock, aplicaciones: { P9001: "buses", P9002: "buses" }, notas: {}, equivalencias: {}, apagados: [], stockVivo: false };
  await store.saveMatchRun({ motivo: "presupuesto", productos: stock.length, empresas: list.length, filas: filas.length, duracionMs: 1, data }, filas);
  // visitas agendadas por Match en 3 empresas (el avance de Match lee citas, actividades y pedidos de cada una)
  for (const companyId of list.slice(0, 3)) {
    const cita = await store.addAppointment({ companyId, userId: vendedor.id, startsAt: new Date(Date.now() + 86_400_000), lugar: "Oficina" });
    await store.addMatchVisit({ appointmentId: cita.id, companyId, userId: vendedor.id, productCode: "P9001", motivo: "presupuesto" });
  }
  // como en producción: las preguntas del sondeo ya sembradas (la primera vista no es la que se mide)
  await ensureSondeoPreguntas(store);
  await seedGestion(store, { vendedor, admin, ids: list });
  return { vendedor, admin, empresaId: list[0], ids: list };
}

/**
 * Corrida R (secciones de gestión: Tablero, Encuestas, Ventas, Datos): ventas reales (no demo) de 30 clientes con tres
 * contactos cada uno, enlaces, invitaciones y respuestas de la encuesta de valor, validaciones del ranking y registro de
 * cargas. Con esto la pestaña de invitaciones recorre todos sus clientes (antes, sin ventas reales, salía vacía y no se
 * veía que leía los contactos empresa por empresa).
 */
async function seedGestion(store: PgPortalStore, s: { vendedor: PortalUser; admin: PortalUser; ids: number[] }): Promise<void> {
  const clientes = s.ids.slice(0, 30);
  const companies = await store.getCompaniesByIds(clientes);
  const hoy = new Date();
  const sales: SaleInput[] = [];
  companies.forEach((c, i) => {
    for (let k = 0; k < 4; k++) {
      const d = new Date(hoy.getTime() - (i * 9 + k * 31) * 86_400_000).toISOString().slice(0, 10);
      sales.push({ fecha: d, ruc: c.ruc, razonSocial: c.razonSocial, medida: "295/80R22.5", marca: k % 2 ? "MICHELIN" : "BRIDGESTONE", cantidad: 4 + k, precioUnitario: 1500, total: (4 + k) * 1500, vendedor: i % 2 ? "Vendedor Prueba" : "Admin Prueba", origen: "excel", sourceRef: "xlsx:presupuesto" });
    }
  });
  await store.insertSales(sales);
  for (const c of companies)
    for (let k = 0; k < 3; k++)
      await store.addContact({ companyId: c.id, nombre: `Persona ${c.id}-${k}`, cargo: k ? "Compras" : "Gerente", email: `p${c.id}${k}@ejemplo.pe`, telefono: `9880${String(c.id).padStart(4, "0")}${k}`, createdBy: s.admin.id });
  // enlaces personales ya creados (el estado de todos los días: la página no los crea en cada visita)
  await ensureValueLinksBatch(store, clientes, { userId: s.admin.id });
  await store.recordValueInvites(clientes.slice(0, 20).map((companyId, i) => ({ companyId, canal: i % 2 ? "whatsapp" : "correo_cco", tipo: "invitacion", userId: s.admin.id })));
  for (const companyId of clientes.slice(0, 6)) await store.createValueResponse({ origen: "empresa", companyId, respondentHash: `presupuesto-${companyId}` });
  await store.addRankingValidations(
    clientes.slice(0, 8).map((companyId, i) => ({ userId: s.vendedor.id, companyId, nivelVendedor: (["A", "B", "C", "desconocida"] as const)[i % 4], nota: i % 3 ? null : "Conozco la flota", nivelSistema: "B", scoreSistema: 50 + i })),
  );
  for (const fuente of ["stock", "proveedores", "contactos"]) await store.recordDataLoad({ fuente, archivo: `${fuente}.xlsx`, filas: 10, userId: s.admin.id, usuario: s.admin.nombre, canal: "portal" });
}
