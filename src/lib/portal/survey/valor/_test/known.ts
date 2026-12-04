/**
 * Corrida N — conjunto de respuestas conocido para las pruebas de resultados (los números esperados están calculados a mano
 * en results.test.ts). Empresas, personas y textos inventados.
 *
 *   c1 (15 u., Frank)  R1 dueño, R2 flota (dos personas de la misma empresa)
 *   c2 (40 u., Frank)  R3 compras
 *   c3 (120 u., Frank) R4 dueño (detractor 6)
 *   c4 (25 u., Frank)  R5 dueño (detractor 3, pidió inspección; respondió sin invitación registrada)
 *   —  enlace general  R6 flota, sin empresa ("Transportes Kallpa")
 *   c5 (50 u., Lucía)  P7 parcial (nps 0: no debe contar)
 *   c6 (sin dueño)     T8 de prueba (no debe contar en nada)
 *   c7 (12 u., Lucía)  invitada, no respondió
 */
import type { Company, PortalUser, ValueInvite, ValueSurveyAnswers, ValueSurveyLink, ValueSurveyResponse } from "../../../store/types";

const T = new Date("2026-12-01T15:00:00Z");

export const FRANK: PortalUser = { id: 1, nombre: "Frank Rodríguez", whatsapp: "51900000001", rol: "vendedor", activo: true, createdAt: T };
export const LUCIA: PortalUser = { id: 2, nombre: "Lucía Paredes", whatsapp: "51900000002", rol: "vendedor", activo: true, createdAt: T };
export const SUPER: PortalUser = { id: 3, nombre: "Ana Supervisora", whatsapp: "51900000003", rol: "supervisor", activo: true, createdAt: T };
export const USERS = [FRANK, LUCIA, SUPER];

const company = (id: number, unidades: number, ownerUserId: number | null, extra: Partial<Company> = {}): Company => ({
  id,
  ruc: `2099900000${id}`,
  razonSocial: `EMPRESA INVENTADA ${["", "ALFA", "BETA", "GAMMA", "DELTA", "ÉPSILON", "ZETA", "ETA"][id]} S.A.C.`,
  sector: id % 2 ? "carga" : "pasajeros",
  departamento: id <= 3 ? "LIMA" : "PUNO",
  unidades,
  llantasPiso: unidades * 6,
  antiguedadMedia: null,
  esCliente: true,
  ownerUserId,
  temperatura: null,
  score: null,
  creditTermsDays: null,
  createdAt: T,
  updatedAt: T,
  ...extra,
});

export const COMPANIES: Company[] = [company(1, 15, 1), company(2, 40, 1), company(3, 120, 1), company(4, 25, 1), company(5, 50, 2), company(6, 30, null), company(7, 12, 2)];

const resp = (id: number, companyId: number | null, answers: ValueSurveyAnswers, extra: Partial<ValueSurveyResponse> = {}): ValueSurveyResponse => ({
  id,
  origen: companyId === null ? "general" : "empresa",
  linkId: companyId,
  companyId,
  empresaTexto: null,
  respondentHash: `h${id}`,
  estado: "completa",
  paso: 11,
  answers,
  esPrueba: false,
  pruebaMotivo: null,
  enlazadaBy: null,
  enlazadaAt: null,
  startedAt: new Date(T.getTime() + id * 60_000),
  updatedAt: new Date(T.getTime() + id * 120_000),
  completedAt: new Date(T.getTime() + id * 120_000),
  ...extra,
});

export const RESPONSES: ValueSurveyResponse[] = [
  resp(1, 1, {
    cargo: "dueno",
    mas: ["precio", "stock", "entrega"],
    menos: ["marca", "reencauche"],
    notas: { precio: 2, stock: 5, entrega: 4 },
    nps: 10,
    primeraVez: "precio",
    participacion: "menos_cuarto",
    masCompra: ["precio", "credito"],
    comparacion: { precio: "peor", entrega: "mejor", asesoria: "igual" },
    competidores: "Bridgestone y Michelin, a Llantas del Sur",
    extranaria: "La rapidez de la entrega",
  }),
  resp(2, 1, {
    cargo: "flota",
    mas: ["stock", "entrega", "credito"],
    menos: ["marca", "servicio"],
    notas: { stock: 4, entrega: 5, credito: 3 },
    nps: 9,
    primeraVez: "stock",
    participacion: "cuarto_mitad",
    masCompra: ["stock"],
    comparacion: { precio: "igual", entrega: "mejor" },
    competidores: "LLANTAS DEL SUR / Goodyear",
  }),
  resp(3, 2, {
    cargo: "compras",
    mas: ["precio", "stock", "cpk"],
    menos: ["reencauche", "documentos"],
    notas: { precio: 3, stock: 4, cpk: 4 },
    nps: 7,
    primeraVez: "otro",
    primeraVezOtro: "Por un amigo",
    participacion: "mas_mitad",
    masCompra: ["otro"],
    masCompraOtro: "Visitas en provincia",
    comparacion: { precio: "peor" },
  }),
  resp(4, 3, {
    cargo: "dueno",
    mas: ["precio", "entrega", "garantia"],
    menos: ["marca", "stock"],
    notas: { precio: 2, entrega: 4, garantia: 5 },
    nps: 6,
    npsPorque: "Precio alto",
    primeraVez: "precio",
    participacion: "menos_cuarto",
    masCompra: ["precio"],
  }),
  resp(5, 4, {
    cargo: "dueno",
    mas: ["stock", "precio", "entrega"],
    menos: ["marca", "vendedor"],
    notas: { stock: 5, precio: 3, entrega: 5 },
    nps: 3,
    npsPorque: "Demoró la entrega",
    primeraVez: "visita",
    participacion: "casi_todo",
    masCompra: ["ya_todo"],
    inspeccion: "si",
    inspeccionNombre: "Juan Quispe",
    inspeccionCelular: "987654321",
    inspeccionHorario: "Mañanas",
  }),
  resp(
    6,
    null,
    {
      cargo: "flota",
      mas: ["credito", "precio", "stock"],
      menos: ["reencauche", "marca"],
      notas: { credito: 2, precio: 4, stock: 5 },
      nps: 10,
      primeraVez: "credito",
      participacion: "cuarto_mitad",
      masCompra: ["credito", "precio"],
    },
    { empresaTexto: "Transportes Kallpa" },
  ),
  resp(7, 5, { cargo: "dueno", mas: ["marca", "servicio", "reencauche"], nps: 0, inspeccion: "si", inspeccionNombre: "Rosa", participacion: "menos_cuarto" }, { estado: "parcial", paso: 9, completedAt: null }),
  resp(8, 6, { cargo: "dueno", mas: ["marca", "servicio", "reencauche"], menos: ["stock", "precio"], notas: { marca: 1 }, nps: 0, npsPorque: "RESPUESTA DE PRUEBA" }, { esPrueba: true, pruebaMotivo: "sesion" }),
];

const inv = (id: number, companyId: number, canal: ValueInvite["canal"], tipo: ValueInvite["tipo"] = "invitacion"): ValueInvite => ({ id, companyId, canal, tipo, userId: 1, createdAt: T });

export const INVITES: ValueInvite[] = [
  inv(1, 1, "correo_cco"),
  inv(2, 2, "whatsapp"),
  inv(3, 3, "whatsapp"),
  inv(4, 5, "correo_cco"),
  inv(5, 6, "whatsapp"),
  inv(6, 7, "correo_personal"),
  inv(7, 3, "whatsapp", "recordatorio"),
];

const link = (companyId: number, opened: boolean): ValueSurveyLink => ({
  id: companyId,
  companyId,
  tokenHash: `t${companyId}`,
  version: 1,
  createdBy: 1,
  createdAt: T,
  revokedAt: null,
  firstOpenedAt: opened ? T : null,
  lastOpenedAt: opened ? T : null,
  openCount: opened ? 1 : 0,
});

export const LINKS: ValueSurveyLink[] = [link(1, true), link(2, true), link(3, true), link(4, true), link(5, true), link(6, false), link(7, false)];

export const KNOWN = { responses: RESPONSES, invites: INVITES, links: LINKS, companies: COMPANIES, users: USERS };
