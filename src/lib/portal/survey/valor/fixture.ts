/**
 * Corrida N — datos de ejemplo de la encuesta de valor, INVENTADOS y deterministas (misma semilla = mismos datos): empresas
 * con RUC y razón social ficticios, vendedores, invitaciones por canal, aperturas, varias personas por empresa, parciales,
 * respuestas de prueba (que no deben contar) y respuestas del enlace general sin empresa. Para las pruebas y las capturas;
 * nunca se escribe en data/.
 */
import { createHash } from "node:crypto";
import type { PortalStore, PortalUser, Sector, ValueInviteCanal, ValueSurveyAnswers } from "../../store/types";
import { loadValorConfig, type ValorConfig } from "./config";

export const DEMO_RUC_PREFIX = "2099900";

/** Generador pseudoaleatorio con semilla (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Elige `k` distintos según pesos (sin reemplazo). */
function weightedPick(rand: () => number, ids: string[], weights: Record<string, number>, k: number): string[] {
  const pool = [...ids];
  const out: string[] = [];
  while (out.length < k && pool.length) {
    const total = pool.reduce((s, id) => s + (weights[id] ?? 1), 0);
    let x = rand() * total;
    let idx = 0;
    for (; idx < pool.length - 1; idx++) {
      x -= weights[pool[idx]!] ?? 1;
      if (x <= 0) break;
    }
    out.push(pool.splice(idx, 1)[0]!);
  }
  return out;
}

function shuffle<T>(rand: () => number, list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const NOMBRES = ["ANDINOS", "DEL SUR", "CHASQUI", "LOS ANDES", "PACÍFICO", "ALTIPLANO", "SELVA NORTE", "HUASCARÁN", "MISTI", "TITICACA", "NAZCA", "CONDOR", "INTI", "MANTARO", "COLCA", "AMAZONAS", "PARACAS", "SAN MARTÍN", "VILCANOTA", "MOCHE", "CHAVÍN", "RÍMAC", "URUBAMBA", "SECHURA", "TUMBES", "LAMBAYEQUE", "TACNA", "ILO"];
const DPTOS = ["LIMA", "LIMA", "AREQUIPA", "PUNO", "CUSCO", "LA LIBERTAD", "JUNIN", "PIURA"];
const SECTORES: Sector[] = ["carga", "pasajeros", "carga", "mixto"];
const CANALES: ValueInviteCanal[] = ["correo_cco", "whatsapp", "correo_personal", "whatsapp"];

const MAS_W: Record<string, number> = { stock: 9, precio: 8, entrega: 7, cpk: 6, credito: 5, garantia: 4, asesoria: 3, vendedor: 3, documentos: 1.5, servicio: 1.2, marca: 1, reencauche: 1 };
const MENOS_W: Record<string, number> = { marca: 8, reencauche: 7, servicio: 6, documentos: 5, vendedor: 3, asesoria: 3, garantia: 2, credito: 2, cpk: 1, entrega: 1, precio: 0.5, stock: 0.5 };
/** Nota base por atributo (1 a 5): entrega y stock bien, precio regular. */
const NOTA_BASE: Record<string, number> = { entrega: 4.6, stock: 4.4, vendedor: 4.5, garantia: 4.0, asesoria: 4.2, cpk: 3.6, credito: 3.4, precio: 2.8, documentos: 4.3, servicio: 3.0, marca: 3.5, reencauche: 3.2 };

const POR_QUE = [
  "Siempre tienen stock de 295/80 cuando lo necesitamos",
  "Buen servicio pero el precio está alto",
  "La entrega es rápida, al día siguiente en Arequipa",
  "El vendedor nos atiende bien y responde el WhatsApp",
  "Demoraron una entrega y no avisaron",
  "Precio competitivo frente a otros importadores",
  "Me falta crédito a 60 días",
  "Respondieron rápido un reclamo de garantía",
];
const EXTRANARIA = ["La rapidez de la entrega", "Que tengan stock de nuestras medidas", "La atención del vendedor", "El crédito", "La asesoría técnica en la inspección", "Nada en especial"];
const COMPETIDORES = [
  "Bridgestone y Michelin, a Llantas del Sur",
  "Goodyear de Comercial Ruedas Perú",
  "Triangle / Linglong",
  "Compramos a Neumáticos del Centro, marcas Continental y Hankook",
  "llantas del sur, michellin",
  "Varios",
  "Aeolus con Importadora Rodamax",
];
const OTRO_PRIMERA = ["Nos atendieron un domingo", "Por un conocido de la empresa"];
const OTRO_MAS = ["Visitas a nuestra base en provincia", "Factura electrónica más rápida"];
const HORARIOS = ["Mañanas", "Después de las 3 pm", "Lunes a viernes 9 a 12"];
const NOMBRES_PERSONA = ["Juan Quispe", "Rosa Mamani", "Carlos Huamán", "María Flores", "Luis Condori", "Ana Rojas"];

export interface ValorDemo {
  users: { frank: PortalUser; lucia: PortalUser; supervisor: PortalUser; admin: PortalUser };
  companyIds: number[];
  /** Respuestas de prueba creadas (no deben salir en ningún resultado). */
  pruebaIds: number[];
  /** Respuestas del enlace general sin empresa. */
  generalIds: number[];
}

function answersFor(rand: () => number, cfg: ValorConfig, i: number): ValueSurveyAnswers {
  const ids = cfg.atributos.map((a) => a.id);
  const mas = weightedPick(rand, ids, MAS_W, cfg.preguntas.mas.elegir);
  const menos = weightedPick(
    rand,
    ids.filter((x) => !mas.includes(x)),
    MENOS_W,
    cfg.preguntas.menos.elegir,
  );
  const notas: Record<string, number> = {};
  for (const id of mas) notas[id] = Math.max(1, Math.min(5, Math.round((NOTA_BASE[id] ?? 3.5) + (rand() - 0.5) * 1.6)));
  const cargo = cfg.preguntas.cargo.opciones[Math.floor(rand() * cfg.preguntas.cargo.opciones.length)]!.id;
  const primera = weightedPick(rand, cfg.preguntas.primeraVez.opciones.map((o) => o.id), { stock: 5, precio: 4, visita: 4, recomendacion: 3, credito: 2, asesoria: 1.5, otro: 0.6 }, 1)[0]!;
  const parte = weightedPick(rand, cfg.preguntas.participacion.opciones.map((o) => o.id), { menos_cuarto: 3, cuarto_mitad: 4, mas_mitad: 3, casi_todo: 2 }, 1)[0]!;
  const masCompra = weightedPick(rand, cfg.preguntas.masCompra.opciones.map((o) => o.id), { precio: 6, credito: 4, stock: 4, entrega: 2, marcas: 2, ciudad: 2, reencauche: 1, ya_todo: parte === "casi_todo" ? 8 : 0.3, otro: 0.6 }, 1 + Math.floor(rand() * 2));
  const avg = Object.values(notas).reduce((s, n) => s + n, 0) / mas.length;
  const nps = Math.max(0, Math.min(10, Math.round(avg * 2 + (rand() - 0.4) * 3)));
  const cmp = (good: number) => (rand() < good ? "mejor" : rand() < 0.6 ? "igual" : "peor");
  const a: ValueSurveyAnswers = {
    orden: shuffle(rand, ids),
    cargo,
    mas,
    menos,
    notas,
    primeraVez: primera,
    participacion: parte,
    masCompra,
    nps,
    comparacion: { precio: cmp(0.25), entrega: cmp(0.65), asesoria: cmp(0.5) },
    mide: cfg.preguntas.mide.opciones[Math.floor(rand() * cfg.preguntas.mide.opciones.length)]!.id,
    inspeccion: rand() < 0.3 ? "si" : "no",
  };
  if (cargo === "otro") a.cargoOtro = "Administrador de la base";
  if (primera === "otro") a.primeraVezOtro = OTRO_PRIMERA[i % OTRO_PRIMERA.length];
  if (masCompra.includes("otro")) a.masCompraOtro = OTRO_MAS[i % OTRO_MAS.length];
  if (rand() < 0.75) a.npsPorque = POR_QUE[Math.floor(rand() * POR_QUE.length)];
  if (rand() < 0.7) a.extranaria = EXTRANARIA[Math.floor(rand() * EXTRANARIA.length)];
  if (rand() < 0.75) a.competidores = COMPETIDORES[Math.floor(rand() * COMPETIDORES.length)];
  if (a.inspeccion === "si") {
    a.inspeccionNombre = NOMBRES_PERSONA[i % NOMBRES_PERSONA.length];
    a.inspeccionCelular = `9${String(87000000 + i * 1371).slice(0, 8)}`;
    a.inspeccionHorario = HORARIOS[i % HORARIOS.length];
  }
  return a;
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex");

/** Siembra el store (vacío o no) con la encuesta de valor de ejemplo. */
export async function seedValorDemo(store: PortalStore, opts: { companies?: number; seed?: number; now?: Date; cfg?: ValorConfig } = {}): Promise<ValorDemo> {
  const cfg = opts.cfg ?? loadValorConfig();
  const rand = rng(opts.seed ?? 360);
  const now = opts.now ?? new Date("2026-12-03T15:00:00Z");
  const t0 = now.getTime() - 9 * 86400_000;
  const at = (h: number) => new Date(t0 + h * 3600_000);
  const frank = await store.upsertUser({ nombre: "Frank Rodríguez", whatsapp: "51900000001", rol: "vendedor" });
  const lucia = await store.upsertUser({ nombre: "Lucía Paredes", whatsapp: "51900000002", rol: "vendedor" });
  const supervisor = await store.upsertUser({ nombre: "Ana Supervisora", whatsapp: "51900000003", rol: "supervisor" });
  const admin = await store.upsertUser({ nombre: "Tony Admin", whatsapp: "51900000004", rol: "admin" });
  const n = Math.min(opts.companies ?? 24, NOMBRES.length);
  const { ids } = await store.upsertCompanies(
    Array.from({ length: n }, (_, i) => ({
      ruc: `${DEMO_RUC_PREFIX}${String(i + 1).padStart(4, "0")}`,
      razonSocial: `TRANSPORTES ${NOMBRES[i]} DEMO S.A.C.`,
      sector: SECTORES[i % SECTORES.length]!,
      departamento: DPTOS[i % DPTOS.length]!,
      unidades: [12, 18, 25, 34, 45, 60, 85, 110, 150, 220][i % 10]!,
      llantasPiso: 0,
    })),
  );
  const companyIds = Object.values(ids).sort((a, b) => a - b);
  for (const [i, id] of companyIds.entries()) {
    const owner = i % 5 === 4 ? null : i % 2 === 0 ? frank.id : lucia.id;
    await store.updateCompany(id, { esCliente: true, ownerUserId: owner });
  }

  const pruebaIds: number[] = [];
  const generalIds: number[] = [];
  let k = 0;
  for (const [i, id] of companyIds.entries()) {
    // la última de cada 8 no fue invitada (la lista de invitados no es toda la cartera)
    if (i % 8 === 7) continue;
    const canal = CANALES[i % CANALES.length]!;
    await store.recordValueInvites([{ companyId: id, canal, tipo: "invitacion", userId: frank.id, at: at(i) }]);
    const link = await store.createValueLink({ companyId: id, tokenHash: hash(`demo-link-${id}`), version: 1, createdBy: frank.id, at: at(i) });
    const opened = rand() < 0.8;
    if (!opened) {
      if (rand() < 0.6) await store.recordValueInvites([{ companyId: id, canal, tipo: "recordatorio", userId: frank.id, at: at(i + 120) }]);
      continue;
    }
    await store.markValueLinkOpened(link.id, at(i + 2));
    const personas = rand() < 0.25 ? 2 : rand() < 0.85 ? 1 : 0;
    for (let p = 0; p < personas; p++) {
      k++;
      const a = answersFor(rand, cfg, k);
      const r = await store.createValueResponse({ origen: "empresa", linkId: link.id, companyId: id, respondentHash: hash(`demo-r-${k}`), answers: { orden: a.orden }, at: at(i + 3 + p) });
      const parcial = rand() < 0.15;
      if (parcial) {
        await store.saveValueResponse(r.id, { answers: { cargo: a.cargo, mas: a.mas, menos: a.menos, notas: a.notas }, paso: 4 }, at(i + 3.2 + p));
      } else {
        const { orden: _orden, ...rest } = a;
        await store.saveValueResponse(r.id, { answers: rest, paso: 11, completar: true }, at(i + 3.5 + p));
      }
    }
  }
  // enlace general: dos sin empresa reconocida y una parcial
  for (const [j, texto] of ["Transportes Kallpa EIRL", "20999999990", "Empresa de un amigo"].entries()) {
    k++;
    const a = answersFor(rand, cfg, k);
    const { orden: _orden, ...rest } = a;
    const r = await store.createValueResponse({ origen: "general", empresaTexto: texto, respondentHash: hash(`demo-g-${j}`), answers: { orden: a.orden }, at: at(150 + j) });
    const done = await store.saveValueResponse(r.id, j === 2 ? { answers: { cargo: a.cargo, mas: a.mas }, paso: 2 } : { answers: rest, paso: 11, completar: true }, at(150.5 + j));
    generalIds.push(done!.id);
  }
  // respuestas de prueba: de usuarios del portal; con notas extremas para que se note si se colaran
  for (const [j, cid] of [companyIds[0]!, null].entries()) {
    const r = await store.createValueResponse({
      origen: cid === null ? "general" : "empresa",
      companyId: cid,
      empresaTexto: cid === null ? "PRUEBA" : null,
      respondentHash: hash(`demo-prueba-${j}`),
      esPrueba: true,
      pruebaMotivo: "sesion",
      answers: {},
      at: at(160 + j),
    });
    await store.saveValueResponse(
      r.id,
      { answers: { cargo: "dueno", mas: ["marca", "reencauche", "servicio"], menos: ["stock", "precio"], notas: { marca: 1, reencauche: 1, servicio: 1 }, nps: 0, npsPorque: "RESPUESTA DE PRUEBA", inspeccion: "si", inspeccionNombre: "Prueba", participacion: "menos_cuarto" }, paso: 11, completar: true },
      at(160.5 + j),
    );
    pruebaIds.push(r.id);
  }
  return { users: { frank, lucia, supervisor, admin }, companyIds, pruebaIds, generalIds };
}
