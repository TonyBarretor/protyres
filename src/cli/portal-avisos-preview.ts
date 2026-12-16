/**
 * Corrida S — vista previa de los tres correos de la Agenda ("Tu día", "¿Cómo te fue hoy?" y el semanal) como HTML y
 * texto en out/recordatorios/, con datos inventados en un store en memoria. No toca ninguna base ni envía nada.
 *
 *   npm run portal:avisos-preview
 */
import fs from "node:fs";
import path from "node:path";
import { atLimaHour } from "../lib/portal/agenda/fechas";
import { loadAgenda } from "../lib/portal/agenda/load";
import { construirCierre, construirSemanal, construirTuDia, contactosDeTareas, filaSemanal, sinRegistrarHoy } from "../lib/portal/avisos/correos";
import { JsonPortalStore } from "../lib/portal/store";
import type { NextActionTipo } from "../lib/portal/store/types";

const OUT = path.resolve("out/recordatorios");
const ENV = { PORTAL_SESSION_SECRET: "vista-previa-0123456789abcdef", PORTAL_BASE_URL: "https://portal.example.pe" };
const lima = (day: string, hm: string) => atLimaHour(day, hm)!;
// miércoles 16/12/2026 (8:00 y 18:00 de Lima) y el lunes siguiente
const MANANA = new Date("2026-12-16T13:00:00Z");
const TARDE = new Date("2026-12-16T23:00:00Z");
const LUNES = new Date("2026-12-21T13:00:00Z");

async function main(): Promise<void> {
  const store = JsonPortalStore.memory();
  const frank = await store.upsertUser({ nombre: "Frank Rodríguez", whatsapp: "51900000001", rol: "vendedor", email: "frank@ejemplo.pe" });
  const ana = await store.upsertUser({ nombre: "Ana Torres", whatsapp: "51900000003", rol: "vendedor", email: "ana@ejemplo.pe" });
  const juan = await store.upsertUser({ nombre: "Juan Bustios", whatsapp: "51900000002", rol: "supervisor", email: "juan@ejemplo.pe" });
  const nombres = ["TRANSPORTES PRISMA SAC", "ZBUSS SAC", "CIVA SAC", "ANCRO SRL", "MOVIL BUS SAC", "EMPRESA DE TRANSPORTES NOCHE TOURS SAC", "LOGISTICA ANDINA EIRL", "CARGO SUR SAC"];
  const r = await store.upsertCompanies(nombres.map((n, i) => ({ ruc: `2010000000${i}`, razonSocial: n })));
  const id = (i: number) => r.ids[`2010000000${i}`];
  for (let i = 0; i < 7; i++) await store.setOwner(id(i), frank.id);
  await store.setOwner(id(7), ana.id);
  await store.addContact({ companyId: id(0), nombre: "Carlos Pérez", cargo: "Jefe de flota", telefono: "987654321" });
  await store.addContact({ companyId: id(1), nombre: "Rosa Díaz", telefono: "912345678" });
  await store.addContact({ companyId: id(2), nombre: "Lucía Ramos", email: "compras@civa.example.pe" });
  await store.addContact({ companyId: id(3), nombre: "Miguel Quispe", telefono: "01 4567890" });
  const mk = async (userId: number, companyId: number, tipo: NextActionTipo, dueAt: Date, conHora: boolean, nota: string | null = null) =>
    (await store.createNextAction({ companyId, userId, tipo, dueAt, conHora, nota, origen: "agenda", at: new Date("2026-12-10T15:00:00Z") })).action!.id;
  const llamarZ = await mk(frank.id, id(1), "llamar", lima("2026-12-16", "10:00"), true, "Preguntar por la flota nueva");
  const visitaP = await mk(frank.id, id(0), "visita", lima("2026-12-16", "15:00"), true, "Revisar desgaste con el jefe de taller");
  await mk(frank.id, id(2), "cotizacion", lima("2026-12-16", "09:00"), false, "Medidas: 295/80R22.5, 11R22.5");
  await mk(frank.id, id(3), "llamar", lima("2026-12-09", "09:00"), false);
  await mk(frank.id, id(5), "whatsapp", lima("2026-12-16", "11:30"), true);
  await mk(frank.id, id(4), "llamar", lima("2026-12-17", "09:30"), true);
  await mk(frank.id, id(6), "correo", lima("2026-12-15", "16:00"), true, "Enviar ficha técnica");
  await mk(ana.id, id(7), "visita", lima("2026-12-14", "10:00"), true);

  fs.mkdirSync(OUT, { recursive: true });
  const write = (name: string, c: { subject: string; html: string; text: string } | null) => {
    if (!c) throw new Error(`${name}: no se armó el correo`);
    fs.writeFileSync(path.join(OUT, `${name}.html`), c.html);
    fs.writeFileSync(path.join(OUT, `${name}.txt`), `Asunto: ${c.subject}\n\n${c.text}\n`);
    console.log(`${name}: ${c.subject}`);
  };

  const am = await loadAgenda(store, frank, { now: MANANA, sugerencias: false });
  write("tu-dia", construirTuDia({ user: frank, agenda: am, now: MANANA, env: ENV, horas: 72, contactos: await contactosDeTareas(store, am.pendientes) }));

  const pm = await loadAgenda(store, frank, { now: TARDE, sugerencias: false });
  write("cierre", construirCierre({ user: frank, agenda: pm, now: TARDE, env: ENV, horas: 72, cierreSiTodoHecho: false, contactos: await contactosDeTareas(store, sinRegistrarHoy(pm, TARDE)) }));

  // la semana: una llamada hecha y una visita no realizada
  await store.updateNextAction(llamarZ, { estado: "hecha", resultado: "contesto", doneAt: lima("2026-12-18", "11:00"), doneBy: frank.id });
  await store.updateNextAction(visitaP, { estado: "no_realizada", motivo: "cliente_cancelo", doneAt: lima("2026-12-17", "15:30"), doneBy: frank.id });
  const filas = [];
  for (const u of [frank, ana, juan]) filas.push(filaSemanal(u, await loadAgenda(store, u, { now: LUNES, sugerencias: false }), 5));
  write("semanal", construirSemanal({ para: juan, filas, now: LUNES, env: ENV, diasAtrasoEscalar: 5 }));
  console.log(`Vistas previas en ${OUT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
