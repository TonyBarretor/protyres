/**
 * Corrida R — datos inventados para las pruebas de presupuesto de consultas: 40 empresas con flota y puntaje, un vendedor
 * con cartera (empresas asignadas, oportunidades en varias etapas, contactos, actividades, próxima acción), ventas de
 * demostración y el sondeo sembrado. Suficiente para que cada sección recorra sus caminos con datos (no vacía).
 */
import { defaultScoringConfig } from "../lib/portal/scoring/config";
import { recalcScores } from "../lib/portal/scoring/recalc";
import { seedDemoSales } from "../lib/portal/sales/demo";
import { ensureSondeoPreguntas } from "../lib/portal/sondeo/estado";
import type { PgPortalStore } from "../lib/portal/store/pg-portal-store";
import type { StageId } from "../lib/portal/stages";
import type { FleetVehicleInput, PortalUser } from "../lib/portal/store/types";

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
  await seedDemoSales(store, { count: 10, seed: 7 }).catch(() => undefined);
  // como en producción: las preguntas del sondeo ya sembradas (la primera vista no es la que se mide)
  await ensureSondeoPreguntas(store);
  return { vendedor, admin, empresaId: list[0], ids: list };
}
