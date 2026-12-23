/**
 * PortalStore en memoria, con persistencia opcional a un archivo JSON (data/portal-store.json).
 * Sin archivo = solo memoria (tests). Con archivo: cada cambio programa una escritura atómica (tmp + rename) a los
 * DEBOUNCE_MS; `flush()` escribe ya (los CLI la llaman antes de salir).
 * Índices en memoria por id, RUC, (placa, origen) y companyId para aguantar ~150k vehículos.
 */
import fs from "node:fs";
import path from "node:path";
import { CLOSED_STAGES, isClosedStage, stageProbability } from "../stages";
import { canonicalTyre, cleanModelo, marcaKey as vMarcaKey, medidaEfectiva, modeloKey as vModeloKey, placaKey as vPlacaKey } from "../vehiculo/keys";
import { altList, modelSuggestionList } from "../vehiculo/store-helpers";
import {
  btrim,
  companyNameKey,
  dedupeBy,
  defaultSince,
  digits,
  docClienteOf,
  fromTenThousandths,
  groupFleet,
  matchCode,
  nameMatches,
  normDocumento,
  normEmail,
  normMarca,
  pageOf,
  saleActive,
  saleCountRuc,
  saleCountsUnits,
  salesFold,
  salesHaystack,
  salesSearchWords,
  salesTotals,
  saleUnits,
  searchRucPrefix,
  searchTerms,
  toIsoDate,
  topMedidas,
  toTenThousandths,
  weightedMarginPct,
  type FleetAggRow,
} from "./shared";
import { avanceDe } from "../centro/avance";
import { tipoSugerido } from "../centro/tipo-cliente";
import { NEXT_ACTION_PASOS } from "./types";
import type { NextAction, NextActionFilter, NextActionInput, NextActionPatch, NextActionEstado } from "./types";
import type {
  Activity,
  ActivityFilter,
  ActivityInput,
  Appointment,
  AppointmentFilter,
  AppointmentInput,
  AppointmentPatch,
  Company,
  CompanyInput,
  CompanyOriginCounts,
  CompanyOrderProfile,
  CompanyPatch,
  CompanyRow,
  CompanySearch,
  CompanySearchResult,
  TipoClienteFiltro,
  SectorSugeridoInput,
  Contact,
  ContactInput,
  ContactPatch,
  DepartamentoCount,
  FleetGroup,
  FleetKey,
  FleetVehicle,
  FleetVehicleInput,
  IsoDate,
  ManualCompanyInput,
  ManualVehicleInput,
  ManualVehicleResult,
  CurrentLoginToken,
  DataLoad,
  DataLoadInput,
  LoginToken,
  MarcaCount,
  Opportunity,
  OpportunityFilter,
  OpportunityInput,
  OpportunityPatch,
  Participation,
  PortalConversation,
  PortalDataCounts,
  PortalSession,
  PortalStore,
  PortalUser,
  PurchaseOrder,
  PurchaseOrderFilter,
  PurchaseOrderInput,
  PurchaseOrderPatch,
  PurchaseOrderSummary,
  Sale,
  SaleDetail,
  SaleDetailInput,
  SalesClientRow,
  SalesClientSort,
  SalesListClientRow,
  SalesListFilter,
  SalesListSummary,
  SalesQuery,
  SalesUpload,
  SalesUploadInput,
  SalesAggRow,
  SaleInput,
  StageHistoryEntry,
  UpsertCompaniesResult,
  UserInput,
  UserRole,
  VocabularyEntry,
  VocabularyInput,
  VoiceTranscript,
  VoiceTranscriptFilter,
  VoiceTranscriptInput,
} from "./types";
import type { StageId } from "../stages";
import { copyAnswer, normAnswer, surveyCounts } from "./survey-shared";
import type { Survey, SurveyAnswer, SurveyAnswerInput, SurveyAnswerResult, SurveyCanal, SurveyFilter, SurveyInput, SurveyResponse, SurveySeenKind, SurveySeenRef } from "./types";
import type { ValueInvite, ValueInviteInput, ValueResponseFilter, ValueResponseInput, ValueResponsePatch, ValueSurveyAnswers, ValueSurveyLink, ValueSurveyLinkInput, ValueSurveyResponse } from "./types";
import type { ValueThemesEntry, ValueThemesInput } from "./types";
import { resolveCreditSave } from "../credit/changes";
import type { CompanyCredit, CreditHistoryEntry, CreditPdf, CreditSaveInput } from "./types";
import { PAUSE_NOTICE_STALE_MS, type PauseNotice, type PauseNoticeEstado, type PauseNoticeInput } from "./types";
import type { CarteraReparto, CarteraRepartoInput, EtapaSenales, SinContactoSenales } from "./types";
import type { NoEntendido, NoEntendidoInput } from "./types";
import { etapaSenalesPorLecturas, sinContactoDatosPorLecturas } from "./senales";
import type { CalendarFeed, PushSubscriptionInput, PushSubscriptionRow, ReminderLinkUse, ReminderSend, ReminderSendFilter, ReminderSendInput, ReminderSendPatch } from "./types";

/** Corrida U: filas guardadas antes de las columnas de diagnóstico (store JSON viejo). */
const withReminderDefaults = (r: ReminderSend): ReminderSend => ({ ...r, providerStatus: r.providerStatus ?? null, motivo: r.motivo ?? null, mostradoAt: r.mostradoAt ?? null, abiertoAt: r.abiertoAt ?? null });
import type { DistritoCount, PortalRuc, SunatBrief, SunatLocal, SunatLocalInput, SunatRecord, SunatRecordInput } from "./types";
import { byCodeNullsLast, distritoCounts, inDistrito, sunatAlertRank, sunatBrief } from "./shared";
import { JUEGOS_SONDEO, PAPELES_COMPRA } from "./types";
import { buscarLugar } from "../centro/duplicados";
import type { CentroResumen, CompanyPlace, PapelCompra, PlaceInput, PlacePatch, SondeoJuego, SondeoPregunta, SondeoPreguntaInput, SondeoPreguntaPatch, SondeoRespuesta, SondeoRespuestaInput, TipoCliente } from "./types";
import type { BestCompaniesQuery, BestCompany, RankingValidation, RankingValidationInput, ScoreInput, ScoreInputQuery, ScoreRun, ScoreRunInput, ScoreUpdate } from "./types";
import type {
  MatchCompanyInput,
  MatchFleetSize,
  MatchPriorityAction,
  MatchPriorityInput,
  MatchPriorityLogEntry,
  MatchProduct,
  MatchProductSeed,
  MatchResult,
  MatchResultInput,
  MatchResultQuery,
  MatchResultSummary,
  MatchResultView,
  MatchRun,
  MatchRunInput,
  MatchVisit,
  MatchVisitFilter,
  MatchVisitInput,
  Confianza,
  FleetModelVehicle,
  ModelStatsData,
  ModelSuggestion,
  ModeloMedida,
  ModeloMedidaInput,
  VehicleModel,
  VehicleModelInput,
} from "./types";

interface StoredLoginToken extends LoginToken {
  usedAt: Date | null;
  createdAt: Date;
}

type Table = "companies" | "fleet" | "sales" | "users" | "contacts" | "opportunities" | "stageHistory" | "activities" | "appointments" | "vocabulary" | "purchaseOrders";

interface FileData {
  version: 1;
  seq: Partial<Record<Table, number>>;
  companies: Company[];
  fleet: FleetVehicle[];
  sales: Sale[];
  users: PortalUser[];
  loginTokens: StoredLoginToken[];
  sessions: PortalSession[];
  contacts: Contact[];
  opportunities: Opportunity[];
  stageHistory: StageHistoryEntry[];
  activities: Activity[];
  appointments: Appointment[];
  /** Encuesta (C3). */
  surveys?: Survey[];
  surveyAnswers?: SurveyAnswer[];
  /** Corrida N: encuesta de valor. */
  valueLinks?: ValueSurveyLink[];
  valueResponses?: ValueSurveyResponse[];
  valueInvites?: ValueInvite[];
  valueThemes?: ValueThemesEntry[];
  portalConversations?: PortalConversation[];
  vocabulary?: VocabularyEntry[];
  /** Transcripciones de voz con lo entendido (corrida F, punto 9), las últimas MAX_VOICE_TRANSCRIPTS. */
  voiceTranscripts?: VoiceTranscript[];
  purchaseOrders?: PurchaseOrder[];
  orderProfiles?: CompanyOrderProfile[];
  /** Crédito (C4): la fila con el PDF en base64 (`pdfData`) y su historial. */
  credit?: (CompanyCredit & { pdfData: string | null })[];
  creditHistory?: CreditHistoryEntry[];
  /** Corrida G: cálculos del puntaje, validación del ranking y avisos de una sola vez. */
  scoreRuns?: ScoreRun[];
  rankingValidations?: RankingValidation[];
  userNotices?: { userId: number; aviso: string; createdAt: Date }[];
  /** ventas-odoo: historial de cargas de "Subir ventas". */
  salesUploads?: SalesUpload[];
  /** Corrida K: Match Venta (productos y su prioridad, registro, cálculos, resultados del último y visitas). */
  matchProducts?: MatchProduct[];
  matchPriorityLog?: MatchPriorityLogEntry[];
  matchRuns?: MatchRun[];
  matchResults?: MatchResult[];
  matchVisits?: MatchVisit[];
  /** Corrida L: padrón reducido del RUC de SUNAT (un registro por RUC del portal) y sus locales anexos. */
  sunatPadron?: SunatRecord[];
  sunatLocales?: SunatLocal[];
  /** Corrida O: registro de cargas de datos (quién cargó qué). */
  dataLoads?: DataLoad[];
  /** Corrida P: lugares de la empresa, preguntas y respuestas del sondeo. */
  places?: CompanyPlace[];
  sondeoPreguntas?: SondeoPregunta[];
  sondeoRespuestas?: SondeoRespuesta[];
  /** Corrida M: próxima acción con tipo (tareas de la Agenda). */
  nextActions?: NextAction[];
  /** Corrida M: respuestas de encuesta vistas por usuario y ajustes del portal. */
  surveySeen?: { userId: number; kind: SurveySeenKind; responseId: number; seenAt: Date }[];
  portalSettings?: { key: string; value: unknown; updatedBy: number | null; updatedAt: Date }[];
  /** Corrida M: modelo por placa y tabla modelo -> medida. */
  vehicleModels?: VehicleModel[];
  modeloMedidas?: ModeloMedida[];
  /** Corrida S: recordatorios. */
  reminderSends?: ReminderSend[];
  reminderLinkUses?: ReminderLinkUse[];
  calendarFeeds?: CalendarFeed[];
  pushSubscriptions?: PushSubscriptionRow[];
  /** Corrida U: repartos de cartera confirmados. */
  carteraRepartos?: CarteraReparto[];
  /** Corrida T (parte C): mensajes que las reglas no entendieron. */
  noEntendidos?: NoEntendido[];
  /** Corrida T (parte D): avisos de procesos en pausa por vencer. */
  pauseNotices?: PauseNotice[];
}

/** Campos Date por colección (JSON los guarda como texto ISO). */
const DATE_FIELDS: Record<string, string[]> = {
  companies: ["createdAt", "updatedAt", "scoreAt", "tipoClienteAt", "sectorConfirmadoAt"],
  sales: ["createdAt"],
  users: ["createdAt"],
  loginTokens: ["expiresAt", "usedAt", "createdAt"],
  sessions: ["expiresAt", "createdAt"],
  contacts: ["createdAt", "updatedAt"],
  opportunities: ["proximaAccionAt", "createdAt", "updatedAt", "closedAt"],
  stageHistory: ["enteredAt", "leftAt"],
  activities: ["occurredAt", "createdAt"],
  appointments: ["startsAt", "createdAt"],
  surveys: ["enviadaAt", "respondidaAt", "expiresAt", "createdAt"],
  surveyAnswers: ["createdAt"],
  valueLinks: ["createdAt", "revokedAt", "firstOpenedAt", "lastOpenedAt"],
  valueResponses: ["enlazadaAt", "startedAt", "updatedAt", "completedAt"],
  valueInvites: ["createdAt"],
  valueThemes: ["createdAt"],
  portalConversations: ["updatedAt"],
  vocabulary: ["createdAt"],
  voiceTranscripts: ["createdAt"],
  purchaseOrders: ["createdAt", "regularizadaAt"],
  orderProfiles: ["updatedAt"],
  credit: ["consultadoAt", "updatedAt"],
  creditHistory: ["createdAt"],
  scoreRuns: ["runAt"],
  rankingValidations: ["createdAt"],
  userNotices: ["createdAt"],
  salesUploads: ["createdAt"],
  matchProducts: ["prioridadAt", "sinStockAt", "createdAt", "updatedAt"],
  matchPriorityLog: ["createdAt"],
  matchRuns: ["runAt"],
  matchVisits: ["reportedAt", "createdAt"],
  sunatPadron: ["updatedAt"],
  dataLoads: ["createdAt"],
  places: ["visitadoAt", "createdAt", "updatedAt"],
  sondeoPreguntas: ["createdAt", "updatedAt"],
  sondeoRespuestas: ["createdAt"],
  nextActions: ["dueAt", "doneAt", "createdAt", "updatedAt"],
  surveySeen: ["seenAt"],
  portalSettings: ["updatedAt"],
  vehicleModels: ["createdAt", "updatedAt"],
  modeloMedidas: ["createdAt", "updatedAt"],
  reminderSends: ["programadoPara", "createdAt", "mostradoAt", "abiertoAt"],
  reminderLinkUses: ["usedAt"],
  calendarFeeds: ["createdAt"],
  pushSubscriptions: ["createdAt", "lastOkAt"],
  carteraRepartos: ["createdAt", "deshechoAt"],
  noEntendidos: ["createdAt", "ensenadoAt"],
  pauseNotices: ["venceAt", "createdAt", "updatedAt"],
};

const DEBOUNCE_MS = 300;
/** Transcripciones de voz que guarda el store JSON (el de Postgres las guarda todas). */
const MAX_VOICE_TRANSCRIPTS = 2000;

const fleetKey = (placa: string, origen: string) => `${origen}|${placa}`;
const normPlaca = (p: string) => p.trim().toUpperCase().replace(/\s+/g, "");
/** Corrida J: la placa para comparar (sin guion ni espacios, mayúsculas), como en findFleetByPlacas del store de Postgres. */
const placaKey = (p: string) => p.toUpperCase().replace(/[\s-]+/g, "");
const copy = <T extends object>(o: T): T => ({ ...o });
/** Corrida T (A): una OC guardada antes de la corrida (archivo JSON viejo) sin los campos del pedido sin OC; `pedido` copiado. */
const withOrderDefaults = <T extends Partial<PurchaseOrder>>(o: T): T => ({
  ...o,
  porRegularizar: o.porRegularizar ?? false,
  aprobadoPor: o.aprobadoPor ?? null,
  aprobadoEl: o.aprobadoEl ?? null,
  respaldoFileName: o.respaldoFileName ?? null,
  respaldoMimeType: o.respaldoMimeType ?? null,
  ...("respaldoData" in o || "data" in o ? { respaldoData: o.respaldoData ?? null } : {}),
  regularizadaAt: o.regularizadaAt ?? null,
  pedido: o.pedido ? structuredClone(o.pedido) : null,
});
const copySale = (s: Sale): Sale => ({ ...s, detalle: s.detalle ? { ...s.detalle } : null });

/** Detalle guardado a partir del de entrada (sin cliente final). */
function toDetail(d: SaleDetailInput): SaleDetail {
  return {
    lineKey: d.lineKey,
    tipoDoc: d.tipoDoc,
    documento: d.documento,
    vencimiento: d.vencimiento ?? null,
    moneda: d.moneda ?? null,
    tipoCambio: d.tipoCambio ?? null,
    estadoSunat: d.estadoSunat ?? null,
    status: d.status ?? null,
    ocOdoo: d.ocOdoo ?? null,
    ocProveedor: d.ocProveedor ?? null,
    guia: d.guia ?? null,
    condVenta: d.condVenta ?? null,
    descripcion: d.descripcion,
    codigoProducto: d.codigoProducto ?? null,
    tipoLinea: d.tipoLinea,
    tipoServicio: d.tipoServicio ?? null,
    docCliente: d.docCliente,
    vendedorUserId: d.vendedorUserId ?? null,
    totalSinServ: d.totalSinServ ?? null,
    precioUnitarioUsd: d.precioUnitarioUsd ?? null,
    totalUsd: d.totalUsd ?? null,
    costoUnitario: d.costoUnitario ?? null,
    costoTotal: d.costoTotal ?? null,
    costoUnitarioUsd: d.costoUnitarioUsd ?? null,
    costoTotalUsd: d.costoTotalUsd ?? null,
    facturaProveedor: d.facturaProveedor ?? null,
    proveedor: d.proveedor ?? null,
    monedaProveedor: d.monedaProveedor ?? null,
    tipoCambioProveedor: d.tipoCambioProveedor ?? null,
    margen: d.margen ?? null,
    margenPct: d.margenPct ?? null,
    cuentaUnidades: d.cuentaUnidades,
    excluida: d.excluida,
    motivoExclusion: d.motivoExclusion ?? null,
    montoCalculado: d.montoCalculado ?? false,
    totalOriginal: d.totalOriginal ?? null,
    precioUnitarioOriginal: d.precioUnitarioOriginal ?? null,
    advertencia: d.advertencia ?? null,
    uploadId: d.uploadId ?? null,
    clienteFinalCompanyId: null,
    clienteFinalRuc: null,
    clienteFinalAt: null,
    clienteFinalBy: null,
    updatedAt: null,
  };
}
const time = (d: Date | null | undefined) => (d ? d.getTime() : 0);

// ── corrida P ──
const btrimOrNull = (v: string | null | undefined): string | null => (v ?? "").replace(/\s+/g, " ").trim() || null;
const copyContact = (c: Contact): Contact => ({ ...c, papeles: [...(c.papeles ?? [])] });
/** Papeles sin repetir, en el orden de PAPELES_COMPRA. */
function normPapeles(p: readonly PapelCompra[] | null | undefined): PapelCompra[] {
  const set = new Set(p ?? []);
  return PAPELES_COMPRA.filter((x) => set.has(x));
}
function emptyPlace(id: number, companyId: number, at: Date): CompanyPlace {
  return {
    id,
    companyId,
    tipo: "otro",
    nombre: null,
    direccion: null,
    distrito: null,
    referencia: null,
    unidades: null,
    lat: null,
    lng: null,
    origen: "escrito",
    sunatLocalId: null,
    esCentro: false,
    centroPrincipal: false,
    visitadoAt: null,
    createdBy: null,
    createdAt: at,
    updatedAt: at,
  };
}
const sondeoOrder = (a: SondeoPregunta, b: SondeoPregunta) => JUEGOS_SONDEO.indexOf(a.juego) - JUEGOS_SONDEO.indexOf(b.juego) || a.orden - b.orden || a.id - b.id;
const copyPregunta = (q: SondeoPregunta): SondeoPregunta => ({ ...q, opciones: [...q.opciones] });
const copyRespuesta = (r: SondeoRespuesta): SondeoRespuesta => ({ ...r, valor: structuredClone(r.valor) });
/** La última respuesta de cada (empresa, pregunta); `rows` de la más nueva a la más vieja. */
function latestPerPregunta(rows: SondeoRespuesta[]): SondeoRespuesta[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    const k = `${r.companyId}|${r.preguntaId}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export class JsonPortalStore implements PortalStore {
  private seq: Record<Table, number> = { companies: 0, fleet: 0, sales: 0, users: 0, contacts: 0, opportunities: 0, stageHistory: 0, activities: 0, appointments: 0, vocabulary: 0, purchaseOrders: 0 };
  private companies = new Map<number, Company>();
  private companyByRuc = new Map<string, number>();
  private fleet = new Map<string, FleetVehicle>();
  private fleetByCompany = new Map<number, Set<string>>();
  private sales: Sale[] = [];
  private salesByRucIdx = new Map<string, Sale[]>();
  private saleByLineKey = new Map<string, Sale>();
  private salesUploads: SalesUpload[] = [];
  private users = new Map<number, PortalUser>();
  private userByWa = new Map<string, number>();
  private loginTokens = new Map<string, StoredLoginToken>();
  private sessions = new Map<string, PortalSession>();
  private contacts = new Map<number, Contact>();
  private opportunities = new Map<number, Opportunity>();
  private stageHistoryRows: StageHistoryEntry[] = [];
  private activities: Activity[] = [];
  private appointments = new Map<number, Appointment>();
  /** Encuesta (C3), con contadores propios (máximo cargado + 1). */
  private surveys = new Map<number, Survey>();
  private surveyAnswers = new Map<number, SurveyAnswer>();
  private surveySeq = { surveys: 0, answers: 0 };
  /** Corrida M: "userId:kind:responseId" -> vista; ajustes del portal por clave. */
  private surveySeen = new Map<string, { userId: number; kind: SurveySeenKind; responseId: number; seenAt: Date }>();
  private portalSettings = new Map<string, { key: string; value: unknown; updatedBy: number | null; updatedAt: Date }>();
  /** Corrida N: encuesta de valor. */
  private valueLinks = new Map<number, ValueSurveyLink>();
  private valueResponses = new Map<number, ValueSurveyResponse>();
  private valueInvites: ValueInvite[] = [];
  private valueSeq = { links: 0, responses: 0, invites: 0 };
  private valueThemes = new Map<string, ValueThemesEntry>();
  private portalConversations = new Map<string, PortalConversation>();
  private vocabulary: VocabularyEntry[] = [];
  private voiceTranscripts: VoiceTranscript[] = [];
  private purchaseOrders = new Map<number, PurchaseOrder>();
  private orderProfiles = new Map<number, CompanyOrderProfile>();
  /** Crédito (C4). Ids del historial con contador propio (máximo cargado + 1). */
  private credit = new Map<number, CompanyCredit & { pdfData: string | null }>();
  private creditHistoryRows: CreditHistoryEntry[] = [];
  private creditHistorySeq = 0;
  /** Corrida G. */
  private scoreRuns: ScoreRun[] = [];
  private rankingValidations: RankingValidation[] = [];
  private userNotices: { userId: number; aviso: string; createdAt: Date }[] = [];
  /** Corrida K: Match Venta. */
  private matchProducts = new Map<string, MatchProduct>();
  private matchLog: MatchPriorityLogEntry[] = [];
  private matchRuns: MatchRun[] = [];
  private matchResults: MatchResult[] = [];
  private matchVisits = new Map<number, MatchVisit>();
  /** Corrida L: SUNAT por RUC y locales anexos por RUC. */
  private sunat = new Map<string, SunatRecord>();
  private sunatLocales = new Map<string, SunatLocal[]>();
  private sunatLocalSeq = 0;
  /** Corrida O: cargas de datos. */
  private dataLoads: DataLoad[] = [];
  /** Corrida P: lugares, preguntas y respuestas del sondeo (historial). */
  private places = new Map<number, CompanyPlace>();
  private sondeoPreguntas = new Map<number, SondeoPregunta>();
  private sondeoRespuestas: SondeoRespuesta[] = [];
  private nextActions = new Map<number, NextAction>();
  /** Corrida M: modelo por placa (clave sin guion) y tabla modelo -> medida. */
  private vehicleModels = new Map<string, VehicleModel>();
  private modeloMedidas = new Map<number, ModeloMedida>();
  /** Corrida S: recordatorios. */
  private reminderSends = new Map<number, ReminderSend>();
  private reminderLinkUses = new Map<string, ReminderLinkUse>();
  private calendarFeeds = new Map<number, CalendarFeed>();
  private pushSubs = new Map<string, PushSubscriptionRow>();
  /** Corrida U: repartos de cartera. */
  private repartos = new Map<number, CarteraReparto>();
  /** Corrida T (parte C): no entendidos. */
  private noEntendidos = new Map<number, NoEntendido>();
  /** Corrida T (parte D): avisos de procesos en pausa por vencer (clave: número, referencia y hora de la pausa). */
  private pauseNotices = new Map<string, PauseNotice>();
  /**
   * Límite de intentos (corrida E, punto 5): solo en memoria, no va al archivo (el store JSON es de un proceso; en
   * producción manda la tabla rate_limit_hits de Postgres). Clave `bucket|ventana`.
   */
  private rateHits = new Map<string, { windowStart: number; hits: number }>();
  /** companyId -> marcas normalizadas (se invalida al cambiar la flota). */
  private marcasCache: Map<number, Set<string>> | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** Marca (mtime + tamaño) del archivo tal como lo cargó o escribió este proceso: si cambia, otro proceso lo escribió. */
  private diskMark: string | null = null;

  constructor(private file: string | null = null) {
    if (file && fs.existsSync(file)) this.load(file);
    this.diskMark = this.readDiskMark();
  }

  private readDiskMark(): string | null {
    if (!this.file) return null;
    try {
      const st = fs.statSync(this.file);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return null;
    }
  }

  /**
   * true si otro proceso escribió el archivo después de que este lo cargó o escribió (p. ej. el simulador con --persist
   * mientras corre `npm run dev`) y aquí no hay cambios sin guardar: quien lo tiene en memoria debe volver a cargarlo.
   */
  isStaleOnDisk(): boolean {
    if (!this.file || this.timer) return false;
    return this.readDiskMark() !== this.diskMark;
  }

  /** Solo memoria (tests). */
  static memory(): JsonPortalStore {
    return new JsonPortalStore(null);
  }

  // ── persistencia ──

  private load(file: string): void {
    let raw: Partial<FileData>;
    try {
      raw = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`); // archivo dañado: respaldo y se empieza vacío
      return;
    }
    const revive = <T>(name: string, rows: T[] | undefined): T[] => {
      const fields = DATE_FIELDS[name] ?? [];
      return (rows ?? []).map((r) => {
        const o = r as Record<string, unknown>;
        for (const f of fields) if (typeof o[f] === "string") o[f] = new Date(o[f] as string);
        return r;
      });
    };
    Object.assign(this.seq, raw.seq ?? {});
    for (const c of revive("companies", raw.companies)) this.putCompany(c);
    for (const v of raw.fleet ?? []) this.putVehicle(v);
    for (const s of revive("sales", raw.sales)) {
      const d = s.detalle;
      if (d) for (const f of ["clienteFinalAt", "updatedAt"] as const) if (typeof d[f] === "string") d[f] = new Date(d[f] as unknown as string);
      this.pushSale({ ...s, sourceRef: s.sourceRef ?? null, detalle: d ?? null }); // archivos previos a source_ref / detalle
    }
    this.salesUploads = revive("salesUploads", raw.salesUploads);
    for (const u of revive("users", raw.users)) this.putUser(u);
    for (const t of revive("loginTokens", raw.loginTokens)) this.loginTokens.set(t.tokenHash, t);
    for (const s of revive("sessions", raw.sessions)) this.sessions.set(s.id, s);
    for (const c of revive("contacts", raw.contacts)) this.contacts.set(c.id, { ...c, lugarId: c.lugarId ?? null, papeles: c.papeles ?? [], decisorPrincipal: c.decisorPrincipal ?? false });
    for (const o of revive("opportunities", raw.opportunities)) this.opportunities.set(o.id, { ...o, motivoPerdida: o.motivoPerdida ?? null });
    this.stageHistoryRows = revive("stageHistory", raw.stageHistory);
    this.activities = revive("activities", raw.activities);
    for (const a of revive("appointments", raw.appointments)) this.appointments.set(a.id, a);
    for (const s of revive("surveys", raw.surveys)) this.surveys.set(s.id, { ...s, firma: s.firma ?? null, vendedorId: s.vendedorId ?? null });
    for (const a of revive("surveyAnswers", raw.surveyAnswers)) this.surveyAnswers.set(a.surveyId, { ...a, ...normAnswer(a) });
    this.surveySeq.surveys = Math.max(0, ...this.surveys.keys());
    this.surveySeq.answers = Math.max(0, ...[...this.surveyAnswers.values()].map((a) => a.id));
    for (const v of revive("surveySeen", raw.surveySeen)) this.surveySeen.set(`${v.userId}:${v.kind}:${v.responseId}`, v);
    for (const v of revive("portalSettings", raw.portalSettings)) this.portalSettings.set(v.key, v);
    for (const l of revive("valueLinks", raw.valueLinks)) this.valueLinks.set(l.id, l);
    for (const r of revive("valueResponses", raw.valueResponses)) this.valueResponses.set(r.id, r);
    this.valueInvites = revive("valueInvites", raw.valueInvites);
    this.valueSeq.links = Math.max(0, ...this.valueLinks.keys());
    this.valueSeq.responses = Math.max(0, ...this.valueResponses.keys());
    this.valueSeq.invites = this.valueInvites.reduce((m, i) => Math.max(m, i.id), 0);
    for (const t of revive("valueThemes", raw.valueThemes)) this.valueThemes.set(t.key, t);
    for (const c of revive("portalConversations", raw.portalConversations)) this.portalConversations.set(c.phone, c);
    this.vocabulary = revive("vocabulary", raw.vocabulary);
    this.voiceTranscripts = revive("voiceTranscripts", raw.voiceTranscripts);
    for (const o of revive("purchaseOrders", raw.purchaseOrders)) this.purchaseOrders.set(o.id, o);
    for (const p of revive("orderProfiles", raw.orderProfiles)) this.orderProfiles.set(p.companyId, p);
    for (const c of revive("credit", raw.credit)) this.credit.set(c.companyId, c);
    this.creditHistoryRows = revive("creditHistory", raw.creditHistory);
    this.creditHistorySeq = this.creditHistoryRows.reduce((m, h) => Math.max(m, h.id), 0);
    this.scoreRuns = revive("scoreRuns", raw.scoreRuns);
    this.rankingValidations = revive("rankingValidations", raw.rankingValidations);
    this.userNotices = revive("userNotices", raw.userNotices);
    for (const m of revive("matchProducts", raw.matchProducts)) this.matchProducts.set(m.code, m);
    this.matchLog = revive("matchPriorityLog", raw.matchPriorityLog);
    this.matchRuns = revive("matchRuns", raw.matchRuns);
    this.matchResults = raw.matchResults ?? [];
    for (const v of revive("matchVisits", raw.matchVisits)) this.matchVisits.set(v.id, v);
    for (const r of revive("sunatPadron", raw.sunatPadron)) this.sunat.set(r.ruc, r);
    for (const l of raw.sunatLocales ?? []) {
      const list = this.sunatLocales.get(l.ruc);
      if (list) list.push(l);
      else this.sunatLocales.set(l.ruc, [l]);
      this.sunatLocalSeq = Math.max(this.sunatLocalSeq, l.id);
    }
    this.dataLoads = revive("dataLoads", raw.dataLoads);
    for (const pl of revive("places", raw.places)) this.places.set(pl.id, pl);
    for (const q of revive("sondeoPreguntas", raw.sondeoPreguntas)) this.sondeoPreguntas.set(q.id, q);
    this.sondeoRespuestas = revive("sondeoRespuestas", raw.sondeoRespuestas);
    for (const a of revive("nextActions", raw.nextActions)) this.nextActions.set(a.id, a);
    for (const m of revive("vehicleModels", raw.vehicleModels)) this.vehicleModels.set(m.placaKey, m);
    for (const m of revive("modeloMedidas", raw.modeloMedidas)) this.modeloMedidas.set(m.id, m);
    for (const r of revive("reminderSends", raw.reminderSends)) this.reminderSends.set(r.id, r);
    for (const r of revive("reminderLinkUses", raw.reminderLinkUses)) this.reminderLinkUses.set(r.jti, r);
    for (const r of revive("calendarFeeds", raw.calendarFeeds)) this.calendarFeeds.set(r.userId, r);
    for (const r of revive("pushSubscriptions", raw.pushSubscriptions)) this.pushSubs.set(r.endpoint, r);
    for (const r of revive("carteraRepartos", raw.carteraRepartos)) this.repartos.set(r.id, r);
    for (const r of revive("noEntendidos", raw.noEntendidos)) this.noEntendidos.set(r.id, r);
    for (const r of revive("pauseNotices", raw.pauseNotices)) this.pauseNotices.set(pauseKey(r.phone, r.ref, r.pausedAt), r);
    this.migrateOperacionPlaces();
  }

  /** Como la migración de Postgres: la dirección de operación de antes de la corrida P pasa a ser un lugar (una vez). */
  private migrateOperacionPlaces(): void {
    const withPlace = new Set([...this.places.values()].filter((p) => p.origen === "operacion").map((p) => p.companyId));
    for (const c of [...this.companies.values()].sort((a, b) => a.id - b.id)) {
      if (!c.direccion?.trim() || withPlace.has(c.id)) continue;
      // un lugar con la misma dirección (normalizada) ya la tiene: no se duplica
      if (buscarLugar([...this.places.values()].filter((p) => p.companyId === c.id), { direccion: c.direccion })) continue;
      const id = Math.max(0, ...this.places.keys()) + 1;
      this.places.set(id, { ...emptyPlace(id, c.id, c.updatedAt), direccion: c.direccion, origen: "operacion" });
    }
  }

  private snapshot(): FileData {
    return {
      version: 1,
      seq: this.seq,
      companies: [...this.companies.values()],
      fleet: [...this.fleet.values()],
      sales: this.sales,
      users: [...this.users.values()],
      loginTokens: [...this.loginTokens.values()],
      sessions: [...this.sessions.values()],
      contacts: [...this.contacts.values()],
      opportunities: [...this.opportunities.values()],
      stageHistory: this.stageHistoryRows,
      activities: this.activities,
      appointments: [...this.appointments.values()],
      surveys: [...this.surveys.values()],
      surveyAnswers: [...this.surveyAnswers.values()],
      valueLinks: [...this.valueLinks.values()],
      valueResponses: [...this.valueResponses.values()],
      valueInvites: this.valueInvites,
      valueThemes: [...this.valueThemes.values()],
      portalConversations: [...this.portalConversations.values()],
      vocabulary: this.vocabulary,
      voiceTranscripts: this.voiceTranscripts,
      purchaseOrders: [...this.purchaseOrders.values()],
      orderProfiles: [...this.orderProfiles.values()],
      credit: [...this.credit.values()],
      creditHistory: this.creditHistoryRows,
      scoreRuns: this.scoreRuns,
      rankingValidations: this.rankingValidations,
      userNotices: this.userNotices,
      salesUploads: this.salesUploads,
      matchProducts: [...this.matchProducts.values()],
      matchPriorityLog: this.matchLog,
      matchRuns: this.matchRuns,
      matchResults: this.matchResults,
      matchVisits: [...this.matchVisits.values()],
      sunatPadron: [...this.sunat.values()],
      sunatLocales: [...this.sunatLocales.values()].flat(),
      dataLoads: this.dataLoads,
      places: [...this.places.values()],
      sondeoPreguntas: [...this.sondeoPreguntas.values()],
      sondeoRespuestas: this.sondeoRespuestas,
      nextActions: [...this.nextActions.values()],
      surveySeen: [...this.surveySeen.values()],
      portalSettings: [...this.portalSettings.values()],
      vehicleModels: [...this.vehicleModels.values()],
      modeloMedidas: [...this.modeloMedidas.values()],
      reminderSends: [...this.reminderSends.values()],
      reminderLinkUses: [...this.reminderLinkUses.values()],
      calendarFeeds: [...this.calendarFeeds.values()],
      pushSubscriptions: [...this.pushSubs.values()],
      carteraRepartos: [...this.repartos.values()],
      noEntendidos: [...this.noEntendidos.values()],
      pauseNotices: [...this.pauseNotices.values()],
    };
  }

  private changed(): void {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.writeNow();
    }, DEBOUNCE_MS);
    this.timer.unref?.();
  }

  private writeNow(): void {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.snapshot()));
    fs.renameSync(tmp, this.file);
    this.diskMark = this.readDiskMark();
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.writeNow();
  }

  async close(): Promise<void> {
    if (this.timer) await this.flush();
  }

  private nextId(t: Table): number {
    this.seq[t] += 1;
    return this.seq[t];
  }

  // ── índices ──

  private putCompany(c: Company): void {
    // archivos anteriores a la corrida J: empresas del padrón
    c.origen ??= "mtc";
    c.createdBy ??= null;
    // archivos anteriores a la corrida K: sin provincia, distrito ni dirección
    c.provincia ??= null;
    c.distrito ??= null;
    c.direccion ??= null;
    // corrida P
    c.centroLat ??= null;
    c.centroLng ??= null;
    c.tipoCliente ??= null;
    c.tipoClienteBy ??= null;
    c.tipoClienteAt ??= null;
    // corrida U
    c.sectorSugerido ??= null;
    c.sectorSugeridoMotivo ??= null;
    c.sectorConfirmado ??= null;
    c.sectorConfirmadoBy ??= null;
    c.sectorConfirmadoAt ??= null;
    this.companies.set(c.id, c);
    this.companyByRuc.set(c.ruc, c.id);
  }

  private putVehicle(v: FleetVehicle): void {
    const key = fleetKey(v.placa, v.origen);
    const prev = this.fleet.get(key);
    if (prev && prev.companyId !== v.companyId) this.fleetByCompany.get(prev.companyId)?.delete(key);
    this.fleet.set(key, v);
    let set = this.fleetByCompany.get(v.companyId);
    if (!set) this.fleetByCompany.set(v.companyId, (set = new Set()));
    set.add(key);
    this.marcasCache = null;
  }

  /** Índice por el RUC al que cuenta la línea (saleCountRuc: el cliente final si lo tiene) y por clave de línea. */
  private pushSale(s: Sale): void {
    this.sales.push(s);
    const ruc = saleCountRuc(s);
    const list = this.salesByRucIdx.get(ruc);
    if (list) list.push(s);
    else this.salesByRucIdx.set(ruc, [s]);
    if (s.detalle) this.saleByLineKey.set(s.detalle.lineKey, s);
  }

  private reindexSales(): void {
    this.salesByRucIdx.clear();
    this.saleByLineKey.clear();
    const all = this.sales;
    this.sales = [];
    for (const s of all) this.pushSale(s);
  }

  private putUser(u: PortalUser): void {
    // archivos previos a la corrida J: sin correo ni enlaces de calendario
    u.email ??= null;
    u.calendarLinks ??= false;
    this.users.set(u.id, u);
    if (u.whatsapp) this.userByWa.set(u.whatsapp, u.id);
  }

  private marcasByCompany(): Map<number, Set<string>> {
    if (this.marcasCache) return this.marcasCache;
    const m = new Map<number, Set<string>>();
    for (const v of this.fleet.values()) {
      if (!v.marca) continue;
      let s = m.get(v.companyId);
      if (!s) m.set(v.companyId, (s = new Set()));
      s.add(normMarca(v.marca));
    }
    this.marcasCache = m;
    return m;
  }

  // ── empresas ──

  async upsertCompanies(batch: CompanyInput[]): Promise<UpsertCompaniesResult> {
    const now = new Date();
    const res: UpsertCompaniesResult = { inserted: 0, updated: 0, ids: {} };
    const merged: string[] = [];
    for (const input of dedupeBy(batch, (c) => digits(c.ruc))) {
      const ruc = digits(input.ruc);
      if (!ruc) continue;
      const id = this.companyByRuc.get(ruc);
      const prev = id === undefined ? undefined : this.companies.get(id);
      if (prev) {
        // corrida J: la empresa creada a mano aparece en el padrón: se fusiona; sector y departamento a mano si el padrón no trae
        const manual = prev.origen === "manual";
        if (manual) {
          merged.push(ruc);
          prev.origen = "mtc";
        }
        prev.razonSocial = input.razonSocial;
        if (input.sector !== undefined && !(manual && input.sector === null)) prev.sector = input.sector;
        if (input.departamento !== undefined && !(manual && input.departamento === null)) prev.departamento = input.departamento;
        if (input.unidades !== undefined) prev.unidades = input.unidades;
        if (input.llantasPiso !== undefined) prev.llantasPiso = input.llantasPiso;
        if (input.antiguedadMedia !== undefined) prev.antiguedadMedia = input.antiguedadMedia;
        if (input.provincia !== undefined) prev.provincia = input.provincia;
        if (input.distrito !== undefined) prev.distrito = input.distrito;
        prev.updatedAt = now;
        res.updated++;
        res.ids[ruc] = prev.id;
      } else {
        const c: Company = {
          id: this.nextId("companies"),
          ruc,
          razonSocial: input.razonSocial,
          sector: input.sector ?? null,
          departamento: input.departamento ?? null,
          unidades: input.unidades ?? 0,
          llantasPiso: input.llantasPiso ?? 0,
          antiguedadMedia: input.antiguedadMedia ?? null,
          provincia: input.provincia ?? null,
          distrito: input.distrito ?? null,
          direccion: null,
          esCliente: false,
          ownerUserId: null,
          temperatura: null,
          score: null,
          nivel: null,
          scoreDetalle: null,
          scoreAt: null,
          creditTermsDays: null,
          origen: "mtc",
          createdBy: null,
          createdAt: now,
          updatedAt: now,
        };
        this.putCompany(c);
        res.inserted++;
        res.ids[ruc] = c.id;
      }
    }
    if (merged.length) res.merged = merged.sort();
    this.changed();
    return res;
  }

  async createManualCompany(input: ManualCompanyInput): Promise<{ company: Company; created: boolean }> {
    const ruc = digits(input.ruc);
    if (!/^\d{11}$/.test(ruc)) throw new Error(`RUC inválido: ${input.ruc}`);
    const id = this.companyByRuc.get(ruc);
    if (id !== undefined) return { company: copy(this.companies.get(id)!), created: false };
    const now = new Date();
    const c: Company = {
      id: this.nextId("companies"),
      ruc,
      razonSocial: input.razonSocial.trim(),
      sector: input.sector,
      departamento: input.departamento,
      unidades: Math.max(0, Math.round(input.unidades ?? 0)),
      llantasPiso: 0,
      antiguedadMedia: null,
      esCliente: false,
      ownerUserId: input.createdBy,
      temperatura: null,
      score: null,
      nivel: null,
      scoreDetalle: null,
      scoreAt: null,
      creditTermsDays: null,
      origen: "manual",
      createdBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
    };
    this.putCompany(c);
    this.changed();
    return { company: copy(c), created: true };
  }

  async getCompany(id: number): Promise<Company | null> {
    const c = this.companies.get(id);
    return c ? copy(c) : null;
  }

  async getCompanyByRuc(ruc: string): Promise<Company | null> {
    const id = this.companyByRuc.get(digits(ruc));
    return id === undefined ? null : this.getCompany(id);
  }

  async getCompaniesByRucs(rucs: string[]): Promise<Company[]> {
    const out: Company[] = [];
    for (const ruc of new Set(rucs.map(digits))) {
      const id = this.companyByRuc.get(ruc);
      const c = id === undefined ? undefined : this.companies.get(id);
      if (c) out.push(copy(c));
    }
    return out;
  }

  async updateCompany(id: number, patch: CompanyPatch): Promise<Company | null> {
    const c = this.companies.get(id);
    if (!c) return null;
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (c as unknown as Record<string, unknown>)[k] = v;
    c.updatedAt = new Date();
    this.changed();
    return copy(c);
  }

  async setOwner(companyId: number, userId: number | null, opts?: { onlyIfOwner: number | null }): Promise<Company | null> {
    if (opts && (this.companies.get(companyId)?.ownerUserId ?? null) !== opts.onlyIfOwner) return null;
    return this.updateCompany(companyId, { ownerUserId: userId });
  }

  async setTipoCliente(companyId: number, tipo: TipoCliente | null, userId: number | null, at: Date = new Date()): Promise<Company | null> {
    const c = this.companies.get(companyId);
    if (!c) return null;
    c.tipoCliente = tipo;
    c.tipoClienteBy = tipo ? userId : null;
    c.tipoClienteAt = tipo ? at : null;
    c.updatedAt = new Date();
    this.changed();
    return copy(c);
  }

  async setSectorConfirmado(companyId: number, sector: string | null, userId: number | null, at: Date = new Date()): Promise<Company | null> {
    const c = this.companies.get(companyId);
    if (!c) return null;
    c.sectorConfirmado = sector;
    c.sectorConfirmadoBy = sector ? userId : null;
    c.sectorConfirmadoAt = sector ? at : null;
    c.updatedAt = new Date();
    this.changed();
    return copy(c);
  }

  async setSectoresSugeridos(rows: SectorSugeridoInput[]): Promise<number> {
    let n = 0;
    for (const r of rows) {
      const c = this.companies.get(r.companyId);
      if (!c || ((c.sectorSugerido ?? null) === r.sector && (c.sectorSugeridoMotivo ?? null) === r.motivo)) continue;
      c.sectorSugerido = r.sector;
      c.sectorSugeridoMotivo = r.motivo;
      n++;
    }
    if (n) this.changed();
    return n;
  }

  async searchCompanies(opts: CompanySearch = {}): Promise<CompanySearchResult> {
    const since = opts.since !== undefined ? toIsoDate(opts.since) : defaultSince(opts.now);
    const terms = searchTerms(opts.q);
    const qDigits = searchRucPrefix(opts.q);
    const deps = opts.departamento?.length ? new Set(opts.departamento) : null;
    const sectors = opts.sector?.length ? new Set<string>(opts.sector) : null;
    const marcas = opts.marcas?.length ? opts.marcas.map(normMarca) : null;
    const marcaIdx = marcas ? this.marcasByCompany() : null;
    const tipoOk = await this.tipoClienteFilter(opts.tipoCliente);
    const avanceOk = await this.avanceFilter(opts.avance);
    // corrida U: sector del cliente efectivo (misma regla que el SQL: confirmado, si no el sugerido, si no sin_clasificar)
    const sectoresN = opts.sectorNegocio?.length ? new Set(opts.sectorNegocio) : null;
    const matches: Company[] = [];
    for (const c of this.companies.values()) {
      if (tipoOk && !tipoOk(c)) continue;
      if (sectoresN && !sectoresN.has(c.sectorConfirmado ?? c.sectorSugerido ?? "sin_clasificar")) continue;
      if (avanceOk && !avanceOk(c)) continue;
      if (terms.compact && !(nameMatches(companyNameKey(c.razonSocial), terms) || (qDigits && c.ruc.startsWith(qDigits)))) continue;
      // con distrito elegido manda el distrito (más específico; lo ofrece listDistritos con Lima y Callao juntos y la
      // ubicación de SUNAT para empresas sin departamento en el MTC): el departamento no vuelve a excluir
      if (deps && !opts.distrito && !(c.departamento && deps.has(c.departamento))) continue;
      if (opts.distrito && !inDistrito(c, this.sunatOf(c.ruc), opts.distrito)) continue;
      if (sectors && !(c.sector && sectors.has(c.sector))) continue;
      if (opts.minUnits !== undefined && c.unidades < opts.minUnits) continue;
      if (opts.maxUnits !== undefined && c.unidades > opts.maxUnits) continue;
      if (opts.esCliente !== undefined && c.esCliente !== opts.esCliente) continue;
      if (opts.ownerUserId !== undefined && c.ownerUserId !== opts.ownerUserId) continue;
      if (opts.nivel?.length && !(c.nivel && opts.nivel.includes(c.nivel))) continue;
      if (marcas && marcaIdx) {
        const set = marcaIdx.get(c.id);
        if (!set || !marcas.some((m) => set.has(m))) continue;
      }
      matches.push(c);
    }
    const part = this.participationSync(
      matches.map((c) => c.ruc),
      since,
    );
    const rows: CompanyRow[] = matches.map((c) => ({ ...c, participacion: part[c.ruc]?.cantidad ?? 0, participacionDemo: part[c.ruc]?.demo ?? false, sunat: this.sunatOf(c.ruc) }));
    const orderBy = opts.orderBy ?? "unidades";
    // atractivo: sin puntaje al final (como "nulls last" en Postgres)
    const val = (r: CompanyRow) => (orderBy === "atractivo" ? (r.score ?? -1) : orderBy === "llantas" ? r.llantasPiso : orderBy === "participacion" ? r.participacion : r.unidades);
    rows.sort((a, b) => val(b) - val(a) || a.razonSocial.localeCompare(b.razonSocial) || a.id - b.id);
    const { pageSize, offset } = pageOf(opts.page, opts.pageSize);
    const page = rows.slice(offset, offset + pageSize);
    if (opts.withMedidas) {
      for (const r of page) {
        const counts = new Map<string, number>();
        const eff = this.medidaDe();
        for (const key of this.fleetByCompany.get(r.id) ?? []) {
          const v = this.fleet.get(key);
          const m = v ? eff(v).medida : null;
          if (m) counts.set(m, (counts.get(m) ?? 0) + 1);
        }
        r.medidas = topMedidas(counts);
      }
    }
    return { rows: page, total: rows.length };
  }

  /**
   * Corrida P: filtro por tipo de cliente (el confirmado, o el sugerido con las reglas del filtro: tipoSugerido). Misma
   * regla que tipoClienteSql en el store de Postgres. null: sin filtro.
   */
  private async tipoClienteFilter(f: TipoClienteFiltro | undefined): Promise<((c: Company) => boolean) | null> {
    if (!f) return null;
    const tipos = new Set(f.tipos);
    const ventas = new Map((await this.salesByClient()).map((r) => [r.ruc, r]));
    const cfg = { revendedorPalabras: f.reglas.revendedorPalabras, ocasionalMaxLineas: f.reglas.ocasionalMaxLineas, porDefecto: [] };
    return (c) => tipos.has(c.tipoCliente ?? tipoSugerido(c, ventas.get(c.ruc), { leasingRucs: f.reglas.leasingRucs, cfg }).tipo);
  }

  /** Corrida P: filtro por avance del paso 1 (avanceDe sobre centroResumen). null: sin filtro. */
  private async avanceFilter(avance: CompanySearch["avance"]): Promise<((c: Company) => boolean) | null> {
    if (!avance?.length) return null;
    const want = new Set<string>(avance);
    const by = new Map((await this.centroResumen()).map((r) => [r.companyId, r]));
    return (c) => want.has(avanceDe(by.get(c.id)).avance);
  }

  async listMarcas(): Promise<MarcaCount[]> {
    const m = new Map<string, { vehiculos: number; empresas: Set<number> }>();
    for (const v of this.fleet.values()) {
      const marca = normMarca(v.marca);
      if (!marca) continue;
      let e = m.get(marca);
      if (!e) m.set(marca, (e = { vehiculos: 0, empresas: new Set() }));
      e.vehiculos++;
      e.empresas.add(v.companyId);
    }
    return [...m.entries()].map(([marca, e]) => ({ marca, vehiculos: e.vehiculos, empresas: e.empresas.size })).sort((a, b) => b.vehiculos - a.vehiculos || a.marca.localeCompare(b.marca));
  }

  async listDepartamentos(): Promise<DepartamentoCount[]> {
    const m = new Map<string, number>();
    for (const c of this.companies.values()) if (c.departamento) m.set(c.departamento, (m.get(c.departamento) ?? 0) + 1);
    return [...m.entries()].map(([departamento, empresas]) => ({ departamento, empresas })).sort((a, b) => b.empresas - a.empresas || a.departamento.localeCompare(b.departamento));
  }

  async countCompanies(): Promise<number> {
    return this.companies.size;
  }

  // ── flota ──

  async upsertFleet(batch: FleetVehicleInput[]): Promise<{ inserted: number; updated: number }> {
    let inserted = 0;
    let updated = 0;
    for (const input of dedupeBy(batch, (v) => fleetKey(normPlaca(v.placa), v.origen))) {
      const placa = normPlaca(input.placa);
      if (!placa) continue;
      const prev = this.fleet.get(fleetKey(placa, input.origen));
      if (prev) updated++;
      else inserted++;
      this.putVehicle({ ...input, placa, id: prev?.id ?? this.nextId("fleet") });
    }
    this.changed();
    return { inserted, updated };
  }

  async replaceFleet(companyId: number, vehicles: Omit<FleetVehicleInput, "companyId">[]): Promise<{ removed: number; upserted: number }> {
    const keep = new Set(vehicles.map((v) => fleetKey(normPlaca(v.placa), v.origen)));
    let removed = 0;
    for (const key of [...(this.fleetByCompany.get(companyId) ?? [])]) {
      if (keep.has(key) || this.fleet.get(key)?.origen === "manual") continue;
      this.fleet.delete(key);
      this.fleetByCompany.get(companyId)?.delete(key);
      removed++;
    }
    this.marcasCache = null;
    const r = await this.upsertFleet(vehicles.map((v) => ({ ...v, companyId })));
    return { removed, upserted: r.inserted + r.updated };
  }

  async pruneFleet(companyIds: number[], keep: FleetKey[]): Promise<number> {
    const keepSet = new Set(keep.map((v) => fleetKey(normPlaca(v.placa), v.origen)));
    let removed = 0;
    for (const companyId of new Set(companyIds)) {
      const keys = this.fleetByCompany.get(companyId);
      if (!keys) continue;
      for (const key of [...keys]) {
        if (keepSet.has(key) || this.fleet.get(key)?.origen === "manual") continue;
        this.fleet.delete(key);
        keys.delete(key);
        removed++;
      }
    }
    if (removed) {
      this.marcasCache = null;
      this.changed();
    }
    return removed;
  }

  async addManualVehicle(companyId: number, input: ManualVehicleInput): Promise<ManualVehicleResult> {
    const placa = normPlaca(input.placa);
    if (!placa) throw new Error("Falta la placa");
    const key = fleetKey(placa, "manual");
    const prev = this.fleet.get(key);
    if (prev && prev.companyId !== companyId) return { ok: false, reason: "otra_empresa", companyId: prev.companyId };
    const v: FleetVehicle = {
      id: prev?.id ?? this.nextId("fleet"),
      companyId,
      placa,
      marca: input.marca,
      clase: input.clase,
      anio: input.anio ?? null,
      ejes: input.ejes,
      llantas: input.llantas,
      llantasFuente: null,
      pesoBruto: null,
      chasis: null,
      departamento: null,
      origen: "manual",
      medidaProbable: input.medida,
      confianza: input.medida ? "alta" : null,
    };
    this.putVehicle(v);
    this.changed();
    return { ok: true, vehicle: copy(v), updated: !!prev };
  }

  async deleteManualVehicle(companyId: number, vehicleId: number): Promise<boolean> {
    for (const key of this.fleetByCompany.get(companyId) ?? []) {
      const v = this.fleet.get(key);
      if (!v || v.id !== vehicleId || v.origen !== "manual") continue;
      this.fleet.delete(key);
      this.fleetByCompany.get(companyId)?.delete(key);
      this.marcasCache = null;
      this.changed();
      return true;
    }
    return false;
  }

  async listFleet(companyId: number): Promise<FleetVehicle[]> {
    const keys = this.fleetByCompany.get(companyId) ?? new Set<string>();
    return [...keys].map((k) => copy(this.fleet.get(k)!)).sort((a, b) => a.placa.localeCompare(b.placa));
  }

  async listManualVehicles(companyId: number): Promise<FleetVehicle[]> {
    return (await this.listFleet(companyId)).filter((v) => v.origen === "manual");
  }

  async fleetByBrand(companyId: number): Promise<FleetGroup[]> {
    const agg = new Map<string, FleetAggRow>();
    const eff = this.medidaDe();
    for (const key of this.fleetByCompany.get(companyId) ?? []) {
      const v = this.fleet.get(key)!;
      if (v.origen === "manual") continue;
      const marca = v.marca ? normMarca(v.marca) : null;
      // corrida M: con modelo (o medida declarada en la lista del cliente) vale esa medida
      const { medida, confianza } = eff(v);
      const k = [marca, v.clase, medida, confianza].join("\u0000");
      let r = agg.get(k);
      if (!r) agg.set(k, (r = { marca, clase: v.clase, medida, confianza, unidades: 0, anioMin: null, anioMax: null, llantas: 0, unidadesConLlantas: 0 }));
      r.unidades++;
      if (v.anio !== null) {
        r.anioMin = r.anioMin === null ? v.anio : Math.min(r.anioMin, v.anio);
        r.anioMax = r.anioMax === null ? v.anio : Math.max(r.anioMax, v.anio);
      }
      if (v.llantas !== null) {
        r.llantas += v.llantas;
        r.unidadesConLlantas++;
      }
    }
    return groupFleet([...agg.values()]);
  }

  async findFleetByPlacas(placas: string[]): Promise<FleetVehicle[]> {
    const want = new Set(placas.map(placaKey).filter(Boolean));
    if (!want.size) return [];
    const out: FleetVehicle[] = [];
    for (const v of this.fleet.values()) if (want.has(placaKey(v.placa))) out.push(copy(v));
    return out.sort((a, b) => a.placa.localeCompare(b.placa) || a.id - b.id);
  }

  async countFleet(): Promise<number> {
    return this.fleet.size;
  }

  async companyOriginCounts(): Promise<CompanyOriginCounts[]> {
    const out: CompanyOriginCounts[] = [];
    for (const c of this.companies.values()) {
      const r: CompanyOriginCounts = { companyId: c.id, ruc: c.ruc, razonSocial: c.razonSocial, sector: c.sector, carga: 0, pasajeros: 0 };
      for (const key of this.fleetByCompany.get(c.id) ?? []) {
        const origen = this.fleet.get(key)!.origen;
        if (origen !== "manual") r[origen]++; // los cargados a mano no cuentan para el sector (dato del padrón)
      }
      out.push(r);
    }
    return out.sort((a, b) => a.companyId - b.companyId);
  }

  // ── ventas ──

  async insertSales(rows: SaleInput[]): Promise<number> {
    const now = new Date();
    for (const r of rows) {
      this.pushSale({
        id: this.nextId("sales"),
        fecha: toIsoDate(r.fecha),
        ruc: digits(r.ruc),
        razonSocial: r.razonSocial ?? null,
        medida: r.medida ?? null,
        marca: r.marca ?? null,
        diseno: r.diseno ?? null,
        cantidad: r.cantidad,
        precioUnitario: r.precioUnitario ?? null,
        total: r.total ?? null,
        vendedor: r.vendedor ?? null,
        origen: r.origen ?? null,
        isDemo: r.isDemo ?? false,
        sourceRef: r.sourceRef ?? null,
        createdAt: now,
        detalle: r.detalle ? toDetail(r.detalle) : null,
      });
    }
    this.changed();
    return rows.length;
  }

  async deleteDemoSales(): Promise<number> {
    const before = this.sales.length;
    this.sales = this.sales.filter((s) => !s.isDemo);
    this.reindexSales();
    const removed = before - this.sales.length;
    if (removed) this.changed();
    return removed;
  }

  async countSalesBySource(sourceRef: string): Promise<{ total: number; firstAt: Date | null }> {
    let total = 0;
    let firstAt: Date | null = null;
    for (const s of this.sales) {
      if (s.sourceRef !== sourceRef) continue;
      total++;
      if (!firstAt || s.createdAt < firstAt) firstAt = s.createdAt;
    }
    return { total, firstAt };
  }

  async countSales(): Promise<{ total: number; demo: number }> {
    let demo = 0;
    for (const s of this.sales) if (s.isDemo) demo++;
    return { total: this.sales.length, demo };
  }

  async salesByRuc(ruc: string, since?: Date | IsoDate): Promise<Sale[]> {
    const from = since === undefined ? "" : toIsoDate(since);
    return (this.salesByRucIdx.get(digits(ruc)) ?? [])
      .filter((s) => s.fecha >= from && saleActive(s))
      .map(copySale)
      .sort((a, b) => b.fecha.localeCompare(a.fecha) || b.id - a.id);
  }

  private participationSync(rucs: string[], since: IsoDate): Record<string, Participation> {
    const out: Record<string, Participation> = {};
    for (const ruc of rucs) {
      for (const s of this.salesByRucIdx.get(ruc) ?? []) {
        if (s.fecha < since || !saleCountsUnits(s)) continue;
        const p = (out[ruc] ??= { cantidad: 0, demo: false });
        p.cantidad += s.cantidad;
        if (s.isDemo) p.demo = true;
      }
    }
    return out;
  }

  async participation(rucs: string[], since: Date | IsoDate): Promise<Record<string, Participation>> {
    return this.participationSync([...new Set(rucs.map(digits))], toIsoDate(since));
  }

  async salesAggregate(since: Date | IsoDate, until: Date | IsoDate): Promise<SalesAggRow[]> {
    const from = toIsoDate(since);
    const to = toIsoDate(until);
    const groups = new Map<string, SalesAggRow>();
    for (const s of this.sales) {
      if (s.fecha < from || s.fecha > to || !saleActive(s)) continue;
      const ruc = saleCountRuc(s);
      const key = `${ruc}|${s.fecha}|${s.vendedor ?? "\u0000"}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { ruc, fecha: s.fecha, vendedor: s.vendedor, razonSocial: null, cantidad: 0, monto: 0, sinMonto: 0, demo: false, filas: 0 }));
      const monto = s.total ?? (s.precioUnitario !== null ? s.precioUnitario * s.cantidad : null);
      g.cantidad += saleUnits(s);
      if (monto === null) g.sinMonto++;
      else g.monto += monto;
      if (s.razonSocial && (!g.razonSocial || s.razonSocial > g.razonSocial)) g.razonSocial = s.razonSocial;
      if (s.isDemo) g.demo = true;
      g.filas++;
    }
    return [...groups.values()];
  }

  async upsertSaleLines(rows: SaleInput[]): Promise<{ inserted: number; updated: number }> {
    const now = new Date();
    let inserted = 0;
    let updated = 0;
    let moved = false;
    for (const r of rows) {
      if (!r.detalle) throw new Error("upsertSaleLines: falta detalle.lineKey (usa insertSales para el formato simple)");
      const base = {
        fecha: toIsoDate(r.fecha),
        ruc: digits(r.ruc),
        razonSocial: r.razonSocial ?? null,
        medida: r.medida ?? null,
        marca: r.marca ?? null,
        diseno: r.diseno ?? null,
        cantidad: r.cantidad,
        precioUnitario: r.precioUnitario ?? null,
        total: r.total ?? null,
        vendedor: r.vendedor ?? null,
        origen: r.origen ?? null,
        isDemo: r.isDemo ?? false,
        sourceRef: r.sourceRef ?? null,
      };
      const prev = this.saleByLineKey.get(r.detalle.lineKey);
      if (prev) {
        const keep = prev.detalle!;
        if (base.ruc !== prev.ruc) moved = true;
        Object.assign(prev, base, {
          detalle: {
            ...toDetail(r.detalle),
            clienteFinalCompanyId: keep.clienteFinalCompanyId,
            clienteFinalRuc: keep.clienteFinalRuc,
            clienteFinalAt: keep.clienteFinalAt,
            clienteFinalBy: keep.clienteFinalBy,
            updatedAt: now,
          },
        });
        updated++;
      } else {
        this.pushSale({ id: this.nextId("sales"), ...base, createdAt: now, detalle: toDetail(r.detalle) });
        inserted++;
      }
    }
    if (moved) this.reindexSales();
    if (rows.length) this.changed();
    return { inserted, updated };
  }

  async existingSaleLineKeys(keys: string[]): Promise<Set<string>> {
    return new Set(keys.filter((k) => this.saleByLineKey.has(k)));
  }

  async querySales(f: SalesQuery): Promise<Sale[]> {
    const company = f.companyRucs ? new Set(f.companyRucs.map(digits)) : null;
    const doc = f.docRucs ? new Set(f.docRucs.map(digits)) : null;
    const docs = f.documentos ? new Set(f.documentos.map(normDocumento)) : null;
    const tipos = f.tipoLinea ? new Set(f.tipoLinea) : null;
    const out = this.sales.filter((s) => {
      const d = s.detalle;
      if (!f.includeDemo && s.isDemo) return false;
      if (!f.includeExcluded && d?.excluida) return false;
      if (f.onlyDetailed && !d) return false;
      if (company && !company.has(s.ruc) && !(d?.clienteFinalRuc && company.has(d.clienteFinalRuc))) return false;
      if (doc && !doc.has(s.ruc)) return false;
      if (docs && !(d && docs.has(normDocumento(d.documento)))) return false;
      if (f.medida && s.medida !== f.medida) return false;
      if (tipos && !tipos.has(d?.tipoLinea ?? "neumatico")) return false;
      if (f.sinClienteFinal && d?.clienteFinalRuc) return false;
      return true;
    });
    out.sort((a, b) => b.fecha.localeCompare(a.fecha) || b.id - a.id);
    return (f.limit ? out.slice(0, f.limit) : out).map(copySale);
  }

  async setClienteFinal(input: { bankRuc: string; documentos: string[]; company: { id: number; ruc: string } | null; userId: number | null }): Promise<number> {
    const bank = digits(input.bankRuc);
    const docs = new Set(input.documentos.map(normDocumento));
    const now = new Date();
    let n = 0;
    for (const s of this.sales) {
      const d = s.detalle;
      if (!d || s.ruc !== bank || !docs.has(normDocumento(d.documento))) continue;
      d.clienteFinalCompanyId = input.company?.id ?? null;
      d.clienteFinalRuc = input.company ? digits(input.company.ruc) : null;
      d.clienteFinalAt = input.company ? now : null;
      d.clienteFinalBy = input.company ? input.userId : null;
      n++;
    }
    if (n) {
      this.reindexSales();
      this.changed();
    }
    return n;
  }

  async salesByClient(): Promise<SalesClientRow[]> {
    const by = new Map<string, SalesClientRow>();
    for (const s of this.sales) {
      if (s.isDemo || !saleActive(s)) continue;
      const ruc = saleCountRuc(s);
      let r = by.get(ruc);
      if (!r) by.set(ruc, (r = { ruc, razonSocial: null, docCliente: docClienteOf(ruc), neumaticos: 0, lineas: 0, ultimaFecha: s.fecha }));
      r.neumaticos += saleUnits(s);
      r.lineas++;
      if (s.fecha > r.ultimaFecha) r.ultimaFecha = s.fecha;
      // la razón social de la línea es la del documento: con cliente final se toma la del documento solo si es suya
      if (s.razonSocial && ruc === s.ruc && (!r.razonSocial || s.razonSocial > r.razonSocial)) r.razonSocial = s.razonSocial;
    }
    return [...by.values()];
  }

  /** Líneas del filtro de la pantalla de ventas (sin orden). Misma regla que salesListWhere en el store de Postgres. */
  private salesListMatches(f: SalesListFilter): Sale[] {
    const words = salesSearchWords(f.q);
    const docRucs = f.docRucs ? new Set(f.docRucs.map(digits)) : null;
    const marca = f.marca?.trim().toUpperCase() || null;
    return this.sales.filter((s) => {
      const d = s.detalle;
      if (s.isDemo !== !!f.demo || d?.excluida) return false;
      if (f.medida && s.medida !== f.medida) return false;
      if (marca && btrim(s.marca ?? "").toUpperCase() !== marca) return false;
      if (f.tipoLinea && (d?.tipoLinea ?? "neumatico") !== f.tipoLinea) return false;
      if (f.vendedor && s.vendedor !== f.vendedor) return false;
      if (f.desde && s.fecha < f.desde) return false;
      if (f.hasta && s.fecha > f.hasta) return false;
      if (docRucs && !docRucs.has(s.ruc)) return false;
      if (f.sinClienteFinal && d?.clienteFinalRuc) return false;
      if (words.length) {
        const cf = d?.clienteFinalCompanyId ? (this.companies.get(d.clienteFinalCompanyId)?.razonSocial ?? null) : null;
        const hay = salesHaystack(s, cf);
        if (!words.every((w) => hay.includes(w.word) || hay.includes(w.doc))) return false;
      }
      return true;
    });
  }

  async listSalesLines(f: SalesListFilter, page: { limit: number; offset: number }): Promise<Sale[]> {
    const out = this.salesListMatches(f).sort((a, b) => b.fecha.localeCompare(a.fecha) || b.id - a.id);
    return out.slice(page.offset, page.offset + page.limit).map(copySale);
  }

  async salesListSummary(f: SalesListFilter): Promise<SalesListSummary> {
    const lines = this.salesListMatches(f);
    const t = salesTotals(lines);
    const clientes = new Set(lines.map(saleCountRuc)).size;
    return {
      lineas: t.lineas,
      neumaticos: t.neumaticos,
      totalPen: fromTenThousandths(t.pen),
      totalUsd: fromTenThousandths(t.usd),
      margenPct: weightedMarginPct(t.mVenta, t.mCosto),
      clientes,
      notasCredito: t.nc,
      notasCreditoPen: fromTenThousandths(t.ncPen),
    };
  }

  async salesListByClient(f: SalesListFilter, opts: { sort: SalesClientSort; dir: "asc" | "desc"; limit: number; offset: number }): Promise<{ rows: SalesListClientRow[]; total: number }> {
    const groups = new Map<string, Sale[]>();
    for (const s of this.salesListMatches(f)) {
      const ruc = saleCountRuc(s);
      const g = groups.get(ruc);
      if (g) g.push(s);
      else groups.set(ruc, [s]);
    }
    const rows = [...groups].map(([ruc, lines]) => {
      const t = salesTotals(lines);
      const companyId = this.companyByRuc.get(ruc) ?? null;
      let docName: string | null = null;
      for (const s of lines) if (s.razonSocial && !s.detalle?.clienteFinalRuc && (!docName || s.razonSocial > docName)) docName = s.razonSocial;
      const row: SalesListClientRow = {
        ruc,
        companyId,
        razonSocial: (companyId !== null ? this.companies.get(companyId)?.razonSocial : null) ?? docName,
        neumaticos: t.neumaticos,
        totalPen: fromTenThousandths(t.pen),
        totalUsd: fromTenThousandths(t.usd),
        margenPct: weightedMarginPct(t.mVenta, t.mCosto),
        ultimaFecha: lines.reduce((m, s) => (s.fecha > m ? s.fecha : m), lines[0].fecha),
        lineas: t.lineas,
      };
      // misma clave que en Postgres: round(ratio, 10)
      return { row, pen: t.pen, margin: t.mVenta > 0 ? Math.round(((t.mVenta - t.mCosto) / t.mVenta) * 1e10) / 1e10 : null };
    });
    const sign = opts.dir === "asc" ? 1 : -1;
    const nameKey = (r: SalesListClientRow) => salesFold(r.razonSocial ?? r.ruc);
    const cmp = (a: (typeof rows)[number], b: (typeof rows)[number]): number => {
      switch (opts.sort) {
        case "neumaticos":
          return sign * (a.row.neumaticos - b.row.neumaticos);
        case "total":
          return sign * (a.pen - b.pen);
        case "ultima":
          return sign * a.row.ultimaFecha.localeCompare(b.row.ultimaFecha);
        case "cliente": {
          const x = nameKey(a.row);
          const y = nameKey(b.row);
          return sign * (x < y ? -1 : x > y ? 1 : 0);
        }
        case "margen":
          // sin margen, al final en los dos sentidos
          if (a.margin === null || b.margin === null) return a.margin === b.margin ? 0 : a.margin === null ? 1 : -1;
          return sign * (a.margin - b.margin);
      }
    };
    rows.sort((a, b) => cmp(a, b) || (a.row.ruc < b.row.ruc ? -1 : a.row.ruc > b.row.ruc ? 1 : 0));
    return { rows: rows.slice(opts.offset, opts.offset + opts.limit).map((r) => r.row), total: rows.length };
  }

  async salesFilterOptions(demo: boolean): Promise<{ marcas: string[]; vendedores: string[] }> {
    const marcas = new Set<string>();
    const vendedores = new Set<string>();
    for (const s of this.sales) {
      if (s.isDemo !== demo || s.detalle?.excluida) continue;
      const m = btrim(s.marca ?? "").toUpperCase();
      if (m) marcas.add(m);
      if (s.vendedor && btrim(s.vendedor)) vendedores.add(s.vendedor);
    }
    const sorted = (x: Set<string>) => [...x].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return { marcas: sorted(marcas), vendedores: sorted(vendedores) };
  }

  async recordSalesUpload(input: SalesUploadInput): Promise<SalesUpload> {
    const u: SalesUpload = { ...input, id: (this.salesUploads.at(-1)?.id ?? 0) + 1, createdAt: new Date() };
    this.salesUploads.push(u);
    this.changed();
    return { ...u };
  }

  async listSalesUploads(limit = 20): Promise<SalesUpload[]> {
    return this.salesUploads.slice(-limit).reverse().map((u) => ({ ...u }));
  }

  // ── corrida O: datos del sistema ──

  async dataCounts(): Promise<PortalDataCounts> {
    const maxDate = (a: Date | null, b: Date | null | undefined) => (b && (!a || b > a) ? b : a);
    const companies = { mtc: 0, manual: 0, clientes: 0, lastManualAt: null as Date | null };
    for (const c of this.companies.values()) {
      if (c.origen === "manual") {
        companies.manual++;
        companies.lastManualAt = maxDate(companies.lastManualAt, c.createdAt);
      } else companies.mtc++;
      if (c.esCliente) companies.clientes++;
    }
    const sales = { reales: 0, demo: 0, desde: null as string | null, hasta: null as string | null };
    for (const x of this.sales) {
      if (x.isDemo) {
        sales.demo++;
        continue;
      }
      sales.reales++;
      if (!sales.desde || x.fecha < sales.desde) sales.desde = x.fecha;
      if (!sales.hasta || x.fecha > sales.hasta) sales.hasta = x.fecha;
    }
    let sunatFecha: string | null = null;
    for (const r of this.sunat.values()) if (!sunatFecha || r.fecha > sunatFecha) sunatFecha = r.fecha;
    let locales = 0;
    let localesFecha: string | null = null;
    for (const list of this.sunatLocales.values()) {
      locales += list.length;
      for (const l of list) if (!localesFecha || l.fecha > localesFecha) localesFecha = l.fecha;
    }
    const users = new Map<UserRole, { rol: UserRole; activos: number; inactivos: number }>();
    for (const u of this.users.values()) {
      const cur = users.get(u.rol) ?? { rol: u.rol, activos: 0, inactivos: 0 };
      if (u.activo) cur.activos++;
      else cur.inactivos++;
      users.set(u.rol, cur);
    }
    const contacts = { total: 0, empresas: 0, lastAt: null as Date | null, lastBy: null as number | null };
    const contactCompanies = new Set<number>();
    for (const c of this.contacts.values()) {
      contacts.total++;
      contactCompanies.add(c.companyId);
      const at = c.updatedAt > c.createdAt ? c.updatedAt : c.createdAt;
      if (!contacts.lastAt || at > contacts.lastAt) {
        contacts.lastAt = at;
        contacts.lastBy = c.createdBy;
      }
    }
    contacts.empresas = contactCompanies.size;
    const orderProfiles = { total: 0, lastAt: null as Date | null, sucursales: [] as { companyId: number; razonSocial: string; sucursales: number }[] };
    for (const p of this.orderProfiles.values()) {
      orderProfiles.total++;
      orderProfiles.lastAt = maxDate(orderProfiles.lastAt, p.updatedAt);
      const suc = p.data?.sucursales;
      const n = suc && typeof suc === "object" && !Array.isArray(suc) ? Object.keys(suc).length : 0;
      if (n > 0) orderProfiles.sucursales.push({ companyId: p.companyId, razonSocial: this.companies.get(p.companyId)?.razonSocial ?? "", sucursales: n });
    }
    orderProfiles.sucursales.sort((a, b) => a.companyId - b.companyId);
    const matchProducts = { total: 0, prioritarios: 0, lastPrioridadAt: null as Date | null };
    for (const m of this.matchProducts.values()) {
      matchProducts.total++;
      if (m.prioridad) matchProducts.prioritarios++;
      matchProducts.lastPrioridadAt = maxDate(matchProducts.lastPrioridadAt, m.prioridadAt);
    }
    return {
      companies,
      fleet: this.fleet.size,
      sales,
      sunat: { padron: this.sunat.size, fecha: sunatFecha, locales, localesRucs: [...this.sunatLocales.values()].filter((l) => l.length > 0).length, localesFecha },
      users: [...users.values()].sort((a, b) => a.rol.localeCompare(b.rol)),
      contacts,
      orderProfiles,
      matchProducts,
    };
  }

  async recordDataLoad(input: DataLoadInput): Promise<DataLoad> {
    const row: DataLoad = {
      id: (this.dataLoads.at(-1)?.id ?? 0) + 1,
      fuente: input.fuente,
      archivo: input.archivo ?? null,
      filas: input.filas ?? null,
      userId: input.userId ?? null,
      usuario: input.usuario ?? null,
      canal: input.canal,
      createdAt: input.at ?? new Date(),
    };
    this.dataLoads.push(row);
    this.changed();
    return { ...row };
  }

  async lastDataLoads(): Promise<DataLoad[]> {
    const last = new Map<string, DataLoad>();
    for (const l of this.dataLoads) {
      const prev = last.get(l.fuente);
      if (!prev || l.createdAt.getTime() > prev.createdAt.getTime() || (l.createdAt.getTime() === prev.createdAt.getTime() && l.id > prev.id)) last.set(l.fuente, l);
    }
    return [...last.values()].sort((a, b) => a.fuente.localeCompare(b.fuente)).map((l) => ({ ...l }));
  }
  // ── corrida P: lugares y centro de compra ──

  async addPlace(input: PlaceInput): Promise<CompanyPlace> {
    const now = new Date();
    const id = Math.max(0, ...this.places.keys()) + 1;
    const p: CompanyPlace = {
      ...emptyPlace(id, input.companyId, now),
      tipo: input.tipo,
      nombre: btrimOrNull(input.nombre),
      direccion: btrimOrNull(input.direccion),
      distrito: btrimOrNull(input.distrito),
      referencia: btrimOrNull(input.referencia),
      unidades: input.unidades ?? null,
      lat: input.lat ?? null,
      lng: input.lng ?? null,
      origen: input.origen,
      sunatLocalId: input.sunatLocalId ?? null,
      esCentro: !!input.esCentro,
      createdBy: input.createdBy ?? null,
    };
    this.places.set(id, p);
    // el primer centro de la empresa queda como principal
    if (p.esCentro && ![...this.places.values()].some((x) => x.companyId === p.companyId && x.centroPrincipal)) return (await this.setCentroPrincipal(p.companyId, id))!;
    this.changed();
    return { ...p };
  }

  async getPlace(id: number): Promise<CompanyPlace | null> {
    const p = this.places.get(id);
    return p ? { ...p } : null;
  }

  async listPlaces(companyId: number): Promise<CompanyPlace[]> {
    return [...this.places.values()]
      .filter((p) => p.companyId === companyId)
      .sort((a, b) => Number(b.centroPrincipal) - Number(a.centroPrincipal) || Number(b.esCentro) - Number(a.esCentro) || a.id - b.id)
      .map((p) => ({ ...p }));
  }

  async listPlacesFor(companyIds?: number[]): Promise<CompanyPlace[]> {
    const ids = companyIds ? new Set(companyIds) : null;
    return [...this.places.values()]
      .filter((p) => !ids || ids.has(p.companyId))
      .sort((a, b) => a.companyId - b.companyId || a.id - b.id)
      .map((p) => ({ ...p }));
  }

  async updatePlace(id: number, patch: PlacePatch): Promise<CompanyPlace | null> {
    const p = this.places.get(id);
    if (!p) return null;
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      (p as unknown as Record<string, unknown>)[k] = ["nombre", "direccion", "distrito", "referencia"].includes(k) ? btrimOrNull(v as string | null) : v;
    }
    p.updatedAt = new Date();
    if (patch.esCentro === false && p.centroPrincipal) {
      p.centroPrincipal = false;
      const next = [...this.places.values()].filter((x) => x.companyId === p.companyId && x.esCentro && x.id !== p.id).sort((a, b) => a.id - b.id)[0];
      if (next) return (await this.setCentroPrincipal(p.companyId, next.id)) && { ...this.places.get(id)! };
      this.mirrorCentro(p.companyId, null);
    } else if (p.esCentro && !p.centroPrincipal && ![...this.places.values()].some((x) => x.companyId === p.companyId && x.centroPrincipal)) {
      await this.setCentroPrincipal(p.companyId, p.id);
    } else if (p.centroPrincipal) this.mirrorCentro(p.companyId, p);
    this.changed();
    return { ...p };
  }

  async setCentroPrincipal(companyId: number, placeId: number): Promise<CompanyPlace | null> {
    const target = this.places.get(placeId);
    if (!target || target.companyId !== companyId) return null;
    const now = new Date();
    for (const p of this.places.values()) {
      if (p.companyId !== companyId) continue;
      const on = p.id === placeId;
      if (p.centroPrincipal === on && (!on || p.esCentro)) continue;
      p.centroPrincipal = on;
      if (on) p.esCentro = true;
      p.updatedAt = now;
    }
    this.mirrorCentro(companyId, target);
    this.changed();
    return { ...target };
  }

  /** companies.direccion / centro_lat / centro_lng = el centro principal (sin dirección escrita, la anterior se conserva). */
  private mirrorCentro(companyId: number, p: CompanyPlace | null): void {
    const c = this.companies.get(companyId);
    if (!c) return;
    if (p?.direccion) c.direccion = p.direccion;
    c.centroLat = p?.lat ?? null;
    c.centroLng = p?.lng ?? null;
    c.updatedAt = new Date();
  }

  async markPlaceVisited(placeId: number, at: Date): Promise<CompanyPlace | null> {
    const p = this.places.get(placeId);
    if (!p) return null;
    p.visitadoAt = at;
    p.updatedAt = new Date();
    this.changed();
    return { ...p };
  }

  async mergePlaces(keepId: number, dropId: number): Promise<CompanyPlace | null> {
    const keep = this.places.get(keepId);
    const drop = this.places.get(dropId);
    if (!keep || !drop || keepId === dropId || keep.companyId !== drop.companyId) return null;
    const now = new Date();
    for (const c of this.contacts.values()) {
      if (c.lugarId !== dropId) continue;
      c.lugarId = keepId;
      c.updatedAt = now;
    }
    keep.esCentro = keep.esCentro || drop.esCentro;
    if (drop.visitadoAt && (!keep.visitadoAt || drop.visitadoAt > keep.visitadoAt)) keep.visitadoAt = drop.visitadoAt;
    keep.updatedAt = now;
    const eraPrincipal = drop.centroPrincipal;
    this.places.delete(dropId);
    if (eraPrincipal) await this.setCentroPrincipal(keep.companyId, keepId);
    else if (keep.centroPrincipal) this.mirrorCentro(keep.companyId, keep);
    this.changed();
    return { ...keep };
  }

  async centroResumen(companyIds?: number[]): Promise<CentroResumen[]> {
    const ids = companyIds ? new Set(companyIds) : null;
    const out = new Map<number, CentroResumen>();
    const get = (companyId: number): CentroResumen => {
      let r = out.get(companyId);
      if (!r) out.set(companyId, (r = { companyId, lugares: 0, centros: 0, centroPrincipalId: null, oficinaVisitada: false, ultimaVisitaLugarAt: null, personas: 0, decisor: false, decisorPrincipal: false }));
      return r;
    };
    for (const p of this.places.values()) {
      if (ids && !ids.has(p.companyId)) continue;
      const r = get(p.companyId);
      r.lugares++;
      if (p.esCentro) r.centros++;
      if (p.centroPrincipal) r.centroPrincipalId = p.id;
      if (p.visitadoAt && !p.esCentro) r.oficinaVisitada = true;
      if (p.visitadoAt && (!r.ultimaVisitaLugarAt || p.visitadoAt > r.ultimaVisitaLugarAt)) r.ultimaVisitaLugarAt = p.visitadoAt;
    }
    for (const c of this.contacts.values()) {
      if (ids && !ids.has(c.companyId)) continue;
      const r = get(c.companyId);
      r.personas++;
      if (c.decisorPrincipal || c.papeles?.includes("decide")) r.decisor = true;
      if (c.decisorPrincipal) r.decisorPrincipal = true;
    }
    return [...out.values()].sort((a, b) => a.companyId - b.companyId);
  }

  async listOwnedCompanies(ownerUserId?: number): Promise<Company[]> {
    return [...this.companies.values()]
      .filter((c) => c.ownerUserId !== null && (ownerUserId === undefined || c.ownerUserId === ownerUserId))
      .sort((a, b) => a.id - b.id)
      .map(copy);
  }

  // ── corrida P: sondeo ──

  async listSondeoPreguntas(opts: { juego?: SondeoJuego; incluirInactivas?: boolean } = {}): Promise<SondeoPregunta[]> {
    return [...this.sondeoPreguntas.values()]
      .filter((q) => (!opts.juego || q.juego === opts.juego) && (opts.incluirInactivas || q.activa))
      .sort(sondeoOrder)
      .map(copyPregunta);
  }

  async getSondeoPregunta(id: number): Promise<SondeoPregunta | null> {
    const q = this.sondeoPreguntas.get(id);
    return q ? copyPregunta(q) : null;
  }

  async addSondeoPregunta(input: SondeoPreguntaInput): Promise<SondeoPregunta> {
    const id = Math.max(0, ...this.sondeoPreguntas.keys()) + 1;
    const clave = input.clave ?? `p${id}`;
    if ([...this.sondeoPreguntas.values()].some((q) => q.juego === input.juego && q.clave === clave)) throw new Error(`addSondeoPregunta: clave repetida ${input.juego}/${clave}`);
    const orden = input.orden ?? Math.max(0, ...[...this.sondeoPreguntas.values()].filter((q) => q.juego === input.juego).map((q) => q.orden)) + 1;
    const now = new Date();
    const q: SondeoPregunta = {
      id,
      juego: input.juego,
      clave,
      texto: input.texto.trim(),
      ayuda: btrimOrNull(input.ayuda),
      tipo: input.tipo,
      opciones: [...(input.opciones ?? [])],
      unidad: btrimOrNull(input.unidad),
      detalle: btrimOrNull(input.detalle),
      esClave: !!input.esClave,
      activa: input.activa ?? true,
      orden,
      updatedBy: input.updatedBy ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.sondeoPreguntas.set(id, q);
    this.changed();
    return copyPregunta(q);
  }

  async updateSondeoPregunta(id: number, patch: SondeoPreguntaPatch): Promise<SondeoPregunta | null> {
    const q = this.sondeoPreguntas.get(id);
    if (!q) return null;
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      (q as unknown as Record<string, unknown>)[k] = k === "opciones" ? [...(v as string[])] : ["ayuda", "unidad", "detalle"].includes(k) ? btrimOrNull(v as string | null) : k === "texto" ? (v as string).trim() : v;
    }
    q.updatedAt = new Date();
    this.changed();
    return copyPregunta(q);
  }

  async reorderSondeoPreguntas(juego: SondeoJuego, ids: number[], userId: number | null = null): Promise<void> {
    const all = [...this.sondeoPreguntas.values()].filter((q) => q.juego === juego).sort(sondeoOrder);
    const first = ids.map((id) => all.find((q) => q.id === id)).filter((q): q is SondeoPregunta => !!q);
    const rest = all.filter((q) => !first.includes(q));
    const now = new Date();
    [...first, ...rest].forEach((q, i) => {
      if (q.orden === i + 1) return;
      q.orden = i + 1;
      q.updatedAt = now;
      q.updatedBy = userId;
    });
    this.changed();
  }

  async seedSondeoPreguntas(seeds: SondeoPreguntaInput[]): Promise<number> {
    let n = 0;
    for (const seed of seeds) {
      if (!seed.clave) throw new Error("seedSondeoPreguntas: cada semilla necesita su clave");
      if ([...this.sondeoPreguntas.values()].some((q) => q.juego === seed.juego && q.clave === seed.clave)) continue;
      await this.addSondeoPregunta(seed);
      n++;
    }
    return n;
  }

  async addSondeoRespuestas(rows: SondeoRespuestaInput[]): Promise<SondeoRespuesta[]> {
    const out: SondeoRespuesta[] = [];
    let id = this.sondeoRespuestas.reduce((m, r) => Math.max(m, r.id), 0);
    for (const r of rows) {
      if (!this.sondeoPreguntas.has(r.preguntaId)) throw new Error(`addSondeoRespuestas: no existe la pregunta ${r.preguntaId}`);
      const row: SondeoRespuesta = { id: ++id, companyId: r.companyId, preguntaId: r.preguntaId, valor: structuredClone(r.valor), origen: r.origen, userId: r.userId ?? null, createdAt: r.createdAt ?? new Date() };
      this.sondeoRespuestas.push(row);
      out.push(copyRespuesta(row));
    }
    if (out.length) this.changed();
    return out;
  }

  async listSondeoRespuestas(companyId: number, opts: { historial?: boolean } = {}): Promise<SondeoRespuesta[]> {
    const rows = this.sondeoRespuestas.filter((r) => r.companyId === companyId).sort((a, b) => b.id - a.id);
    if (opts.historial) return rows.map(copyRespuesta);
    return latestPerPregunta(rows).sort((a, b) => a.preguntaId - b.preguntaId).map(copyRespuesta);
  }

  async listSondeoRespuestasFor(companyIds?: number[]): Promise<SondeoRespuesta[]> {
    const ids = companyIds ? new Set(companyIds) : null;
    const rows = this.sondeoRespuestas.filter((r) => !ids || ids.has(r.companyId)).sort((a, b) => b.id - a.id);
    return latestPerPregunta(rows).sort((a, b) => a.companyId - b.companyId || a.preguntaId - b.preguntaId).map(copyRespuesta);
  }

  async getCompaniesByIds(ids: number[]): Promise<Company[]> {
    const out: Company[] = [];
    for (const id of new Set(ids)) {
      const c = this.companies.get(id);
      if (c) out.push(copy(c));
    }
    return out;
  }


  // ── usuarios y sesiones ──

  async upsertUser(input: UserInput): Promise<PortalUser> {
    const wa = digits(input.whatsapp);
    if (!wa) throw new Error("upsertUser: falta el número de WhatsApp");
    const id = this.userByWa.get(wa);
    const prev = id === undefined ? undefined : this.users.get(id);
    let u: PortalUser;
    if (prev) {
      prev.nombre = input.nombre;
      prev.rol = input.rol;
      if (input.activo !== undefined) prev.activo = input.activo;
      if (input.email !== undefined) prev.email = normEmail(input.email);
      if (input.calendarLinks !== undefined) prev.calendarLinks = input.calendarLinks;
      u = prev;
    } else {
      const extra = { email: normEmail(input.email), calendarLinks: input.calendarLinks ?? false };
      u = { id: this.nextId("users"), nombre: input.nombre, whatsapp: wa, rol: input.rol, activo: input.activo ?? true, createdAt: new Date(), ...extra };
      this.putUser(u);
    }
    this.changed();
    return copy(u);
  }

  async getUser(id: number): Promise<PortalUser | null> {
    const u = this.users.get(id);
    return u ? copy(u) : null;
  }

  async getUserByWhatsapp(whatsapp: string): Promise<PortalUser | null> {
    const id = this.userByWa.get(digits(whatsapp));
    return id === undefined ? null : this.getUser(id);
  }

  async listUsers(): Promise<PortalUser[]> {
    return [...this.users.values()].map(copy).sort((a, b) => a.id - b.id);
  }

  async saveLoginToken(token: LoginToken): Promise<void> {
    this.loginTokens.set(token.tokenHash, { ...token, usedAt: null, createdAt: new Date() });
    this.changed();
  }

  async consumeLoginToken(tokenHash: string, now: Date): Promise<number | null> {
    const t = this.loginTokens.get(tokenHash);
    if (!t || t.usedAt || t.expiresAt.getTime() <= now.getTime()) return null;
    t.usedAt = now; // sin await entre la lectura y la marca: atómico en el event loop
    this.changed();
    return t.userId;
  }

  async createSession(session: { id: string; userId: number; expiresAt: Date }): Promise<PortalSession> {
    const s: PortalSession = { ...session, createdAt: new Date() };
    this.sessions.set(s.id, s);
    this.changed();
    return copy(s);
  }

  async currentLoginToken(userId: number, now: Date): Promise<CurrentLoginToken | null> {
    let best: StoredLoginToken | null = null;
    for (const t of this.loginTokens.values()) {
      if (t.userId !== userId || !t.nonce || t.expiresAt.getTime() <= now.getTime()) continue;
      if (!best || t.createdAt.getTime() > best.createdAt.getTime() || (t.createdAt.getTime() === best.createdAt.getTime() && t.expiresAt > best.expiresAt)) best = t;
    }
    return best ? { tokenHash: best.tokenHash, nonce: best.nonce!, expiresAt: new Date(best.expiresAt) } : null;
  }

  async extendLoginToken(tokenHash: string, expiresAt: Date): Promise<void> {
    const t = this.loginTokens.get(tokenHash);
    if (!t || t.expiresAt.getTime() >= expiresAt.getTime()) return;
    t.expiresAt = new Date(expiresAt);
    this.changed();
  }

  async peekLoginToken(tokenHash: string, now: Date): Promise<number | null> {
    const t = this.loginTokens.get(tokenHash);
    return t && t.expiresAt.getTime() > now.getTime() ? t.userId : null;
  }

  async useLoginTokenIntoSession(tokenHash: string, now: Date, session: { id: string; expiresAt: Date }): Promise<number | null> {
    const t = this.loginTokens.get(tokenHash);
    if (!t || t.expiresAt.getTime() <= now.getTime()) return null;
    t.usedAt ??= now; // sin await entre la lectura y la marca: atómico en el event loop
    this.sessions.set(session.id, { ...session, userId: t.userId, createdAt: new Date() });
    this.changed();
    return t.userId;
  }

  async getSession(id: string, now: Date): Promise<PortalSession | null> {
    const s = this.sessions.get(id);
    if (!s || s.expiresAt.getTime() <= now.getTime()) return null;
    return copy(s);
  }

  async getSessionWithUser(id: string, now: Date): Promise<{ session: PortalSession; user: PortalUser | null } | null> {
    const session = await this.getSession(id, now);
    return session ? { session, user: await this.getUser(session.userId) } : null;
  }

  async renewSession(id: string, expiresAt: Date): Promise<void> {
    const s = this.sessions.get(id);
    if (!s || s.expiresAt.getTime() >= expiresAt.getTime()) return;
    s.expiresAt = new Date(expiresAt);
    this.changed();
  }

  async deleteSession(id: string): Promise<void> {
    if (this.sessions.delete(id)) this.changed();
  }

  async revokeUserAccess(userId: number, now: Date): Promise<{ sessions: number; links: number }> {
    let sessions = 0;
    let links = 0;
    for (const [id, s] of this.sessions) {
      if (s.userId !== userId) continue;
      this.sessions.delete(id);
      sessions++;
    }
    for (const t of this.loginTokens.values()) {
      if (t.userId !== userId || t.expiresAt.getTime() <= now.getTime()) continue;
      t.expiresAt = new Date(now);
      links++;
    }
    if (sessions || links) this.changed();
    return { sessions, links };
  }

  // ── contactos ──

  async addContact(input: ContactInput): Promise<Contact> {
    const now = new Date();
    const c: Contact = {
      id: this.nextId("contacts"),
      companyId: input.companyId,
      nombre: input.nombre,
      cargo: input.cargo ?? null,
      telefono: input.telefono ?? null,
      email: input.email ?? null,
      notas: input.notas ?? null,
      lugarId: input.lugarId ?? null,
      papeles: normPapeles(input.papeles),
      decisorPrincipal: false,
      createdBy: input.createdBy ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.contacts.set(c.id, c);
    this.changed();
    return copy(c);
  }

  async getContact(id: number): Promise<Contact | null> {
    const c = this.contacts.get(id);
    return c ? copyContact(c) : null;
  }

  async listContacts(companyId: number): Promise<Contact[]> {
    return [...this.contacts.values()]
      .filter((c) => c.companyId === companyId)
      .map(copyContact)
      .sort((a, b) => a.id - b.id);
  }

  async listContactsFor(companyIds?: number[]): Promise<Contact[]> {
    const ids = companyIds ? new Set(companyIds) : null;
    return [...this.contacts.values()]
      .filter((c) => !ids || ids.has(c.companyId))
      .map(copyContact)
      .sort((a, b) => a.companyId - b.companyId || a.id - b.id);
  }

  async updateContact(id: number, patch: ContactPatch): Promise<Contact | null> {
    const c = this.contacts.get(id);
    if (!c) return null;
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (c as unknown as Record<string, unknown>)[k] = k === "papeles" ? normPapeles(v as PapelCompra[]) : v;
    c.updatedAt = new Date();
    this.changed();
    return copyContact(c);
  }

  async setDecisorPrincipal(companyId: number, contactId: number | null): Promise<Contact | null> {
    const target = contactId === null ? null : this.contacts.get(contactId);
    if (contactId !== null && (!target || target.companyId !== companyId)) return null;
    const now = new Date();
    for (const c of this.contacts.values()) {
      if (c.companyId !== companyId) continue;
      const on = c.id === contactId;
      if (c.decisorPrincipal === on && !(on && !c.papeles?.includes("decide"))) continue;
      c.decisorPrincipal = on;
      if (on) c.papeles = normPapeles([...(c.papeles ?? []), "decide"]);
      c.updatedAt = now;
    }
    this.changed();
    return target ? copyContact(target) : null;
  }

  async mergeContacts(keepId: number, dropId: number): Promise<Contact | null> {
    const keep = this.contacts.get(keepId);
    const drop = this.contacts.get(dropId);
    if (!keep || !drop || keepId === dropId || keep.companyId !== drop.companyId) return null;
    keep.papeles = normPapeles([...(keep.papeles ?? []), ...(drop.papeles ?? [])]);
    keep.decisorPrincipal = !!(keep.decisorPrincipal || drop.decisorPrincipal);
    keep.updatedAt = new Date();
    for (const sv of this.surveys.values()) if (sv.contactId === dropId) sv.contactId = keepId;
    this.contacts.delete(dropId);
    this.changed();
    return copyContact(keep);
  }

  async deleteContact(id: number): Promise<boolean> {
    const ok = this.contacts.delete(id);
    if (ok) this.changed();
    return ok;
  }

  // ── oportunidades ──

  async createOpportunity(input: OpportunityInput): Promise<Opportunity> {
    const at = input.at ?? new Date();
    const etapa: StageId = input.etapa ?? "prospecto";
    const o: Opportunity = {
      id: this.nextId("opportunities"),
      companyId: input.companyId,
      ownerUserId: input.ownerUserId ?? null,
      etapa,
      probabilidad: stageProbability(etapa),
      montoEstimado: input.montoEstimado ?? null,
      cierreEsperado: input.cierreEsperado ?? null,
      proximaAccion: input.proximaAccion ?? null,
      proximaAccionAt: input.proximaAccionAt ?? null,
      quoteNumber: input.quoteNumber ?? null,
      createdAt: at,
      updatedAt: at,
      closedAt: isClosedStage(etapa) ? at : null,
      motivoPerdida: null,
    };
    this.opportunities.set(o.id, o);
    this.stageHistoryRows.push({ id: this.nextId("stageHistory"), opportunityId: o.id, etapa, enteredAt: at, leftAt: null, changedBy: input.createdBy ?? null });
    this.changed();
    return copy(o);
  }

  async openOrCreateOpportunity(input: OpportunityInput): Promise<{ opportunity: Opportunity; created: boolean }> {
    // sin await antes de crear: nada se intercala entre la búsqueda y la creación
    const open = [...this.opportunities.values()].filter((o) => o.companyId === input.companyId && o.closedAt === null).sort((a, b) => time(b.updatedAt) - time(a.updatedAt) || b.id - a.id)[0];
    if (open) return { opportunity: copy(open), created: false };
    return { opportunity: await this.createOpportunity(input), created: true };
  }

  async getOpportunity(id: number): Promise<Opportunity | null> {
    const o = this.opportunities.get(id);
    return o ? copy(o) : null;
  }

  async getOpenOpportunity(companyId: number, ownerId?: number): Promise<Opportunity | null> {
    const [first] = await this.listOpportunities({ companyId, ownerId, open: true });
    return first ?? null;
  }

  async listOpportunities(filter: OpportunityFilter = {}): Promise<Opportunity[]> {
    if (filter.companyIds && !filter.companyIds.length) return [];
    const etapas = filter.etapas?.length ? new Set<string>(filter.etapas) : null;
    const ids = filter.companyIds ? new Set(filter.companyIds) : null;
    return [...this.opportunities.values()]
      .filter(
        (o) =>
          (filter.ownerId === undefined || o.ownerUserId === filter.ownerId) &&
          (filter.companyId === undefined || o.companyId === filter.companyId) &&
          (!ids || ids.has(o.companyId)) &&
          (!etapas || etapas.has(o.etapa)) &&
          (filter.open === undefined || (o.closedAt === null) === filter.open),
      )
      .map(copy)
      .sort((a, b) => time(b.updatedAt) - time(a.updatedAt) || b.id - a.id);
  }

  async moveStage(opportunityId: number, etapa: StageId, userId: number | null, at: Date = new Date()): Promise<Opportunity | null> {
    const o = this.opportunities.get(opportunityId);
    if (!o) return null;
    if (o.etapa === etapa) return copy(o);
    for (const h of this.stageHistoryRows) if (h.opportunityId === opportunityId && h.leftAt === null) h.leftAt = at;
    this.stageHistoryRows.push({ id: this.nextId("stageHistory"), opportunityId, etapa, enteredAt: at, leftAt: null, changedBy: userId });
    o.etapa = etapa;
    o.probabilidad = stageProbability(etapa);
    o.updatedAt = at;
    o.closedAt = (CLOSED_STAGES as string[]).includes(etapa) ? at : null;
    this.changed();
    return copy(o);
  }

  async updateOpportunity(id: number, patch: OpportunityPatch): Promise<Opportunity | null> {
    const o = this.opportunities.get(id);
    if (!o) return null;
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (o as unknown as Record<string, unknown>)[k] = v;
    o.updatedAt = new Date();
    this.changed();
    return copy(o);
  }

  async stageHistory(opportunityId: number): Promise<StageHistoryEntry[]> {
    return this.stageHistoryRows
      .filter((h) => h.opportunityId === opportunityId)
      .map(copy)
      .sort((a, b) => time(a.enteredAt) - time(b.enteredAt) || a.id - b.id);
  }

  async stageHistoryFor(opportunityIds: number[]): Promise<StageHistoryEntry[]> {
    const ids = new Set(opportunityIds);
    return this.stageHistoryRows
      .filter((h) => ids.has(h.opportunityId))
      .map(copy)
      .sort((a, b) => a.opportunityId - b.opportunityId || time(a.enteredAt) - time(b.enteredAt) || a.id - b.id);
  }

  // ── actividades ──

  async addActivity(input: ActivityInput): Promise<Activity> {
    const now = new Date();
    const a: Activity = {
      id: this.nextId("activities"),
      companyId: input.companyId,
      opportunityId: input.opportunityId ?? null,
      userId: input.userId ?? null,
      tipo: input.tipo,
      texto: input.texto ?? "",
      canal: input.canal ?? null,
      data: input.data ?? null,
      occurredAt: input.occurredAt ?? now,
      createdAt: now,
    };
    this.activities.push(a);
    this.changed();
    return copy(a);
  }

  async listActivities(filter: ActivityFilter = {}): Promise<Activity[]> {
    const ids = filter.companyIds ? new Set(filter.companyIds) : null;
    const rows = this.activities
      .filter(
        (a) =>
          (filter.companyId === undefined || a.companyId === filter.companyId) &&
          (!ids || ids.has(a.companyId)) &&
          (filter.userId === undefined || a.userId === filter.userId) &&
          (filter.opportunityId === undefined || a.opportunityId === filter.opportunityId) &&
          (!filter.since || a.occurredAt.getTime() >= filter.since.getTime()) &&
          (!filter.until || a.occurredAt.getTime() < filter.until.getTime()),
      )
      .map(copy)
      .sort((a, b) => time(b.occurredAt) - time(a.occurredAt) || b.id - a.id);
    return filter.limit ? rows.slice(0, filter.limit) : rows;
  }

  // ── citas ──

  async addAppointment(input: AppointmentInput): Promise<Appointment> {
    const a: Appointment = {
      id: this.nextId("appointments"),
      companyId: input.companyId,
      opportunityId: input.opportunityId ?? null,
      userId: input.userId ?? null,
      startsAt: input.startsAt,
      lugar: input.lugar ?? null,
      conTecnico: input.conTecnico ?? false,
      notas: input.notas ?? null,
      estado: input.estado ?? "programada",
      createdAt: new Date(),
    };
    this.appointments.set(a.id, a);
    this.changed();
    return copy(a);
  }

  async getAppointment(id: number): Promise<Appointment | null> {
    const a = this.appointments.get(id);
    return a ? copy(a) : null;
  }

  async updateAppointment(id: number, patch: AppointmentPatch): Promise<Appointment | null> {
    const a = this.appointments.get(id);
    if (!a) return null;
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (a as unknown as Record<string, unknown>)[k] = v;
    this.changed();
    return copy(a);
  }

  async listAppointments(filter: AppointmentFilter = {}): Promise<Appointment[]> {
    const ids = filter.companyIds ? new Set(filter.companyIds) : null;
    return [...this.appointments.values()]
      .filter(
        (a) =>
          (filter.userId === undefined || a.userId === filter.userId) &&
          (filter.companyId === undefined || a.companyId === filter.companyId) &&
          (!ids || ids.has(a.companyId)) &&
          (filter.estado === undefined || a.estado === filter.estado) &&
          (!filter.from || a.startsAt.getTime() >= filter.from.getTime()) &&
          (!filter.to || a.startsAt.getTime() < filter.to.getTime()),
      )
      .map(copy)
      .sort((a, b) => time(a.startsAt) - time(b.startsAt) || a.id - b.id);
  }

  // ── encuesta de satisfacción (C3) ──

  async createSurvey(input: SurveyInput, opts: { onlyIfNoneSince?: Date } = {}): Promise<Survey | null> {
    // sin await entre la comprobación y la inserción: atómico en el event loop
    const since = opts.onlyIfNoneSince;
    const now = input.createdAt ?? new Date();
    if (since && [...this.surveys.values()].some((s) => s.companyId === input.companyId && s.createdAt.getTime() >= since.getTime() && surveyCounts(s, now))) return null;
    if ([...this.surveys.values()].some((s) => s.tokenHash === input.tokenHash)) throw new Error("createSurvey: token repetido");
    const s: Survey = {
      id: ++this.surveySeq.surveys,
      companyId: input.companyId,
      contactId: input.contactId ?? null,
      tokenHash: input.tokenHash,
      estado: "pendiente",
      canal: input.canal,
      createdBy: input.createdBy ?? null,
      enviadaAt: null,
      respondidaAt: null,
      expiresAt: input.expiresAt,
      createdAt: now,
      firma: input.firma ?? null,
      vendedorId: input.vendedorId ?? null,
    };
    this.surveys.set(s.id, s);
    this.changed();
    return copy(s);
  }

  async getSurvey(id: number): Promise<Survey | null> {
    const s = this.surveys.get(id);
    return s ? copy(s) : null;
  }

  async getSurveyByTokenHash(tokenHash: string): Promise<Survey | null> {
    for (const s of this.surveys.values()) if (s.tokenHash === tokenHash) return copy(s);
    return null;
  }

  private surveyMatches(s: Survey, filter: SurveyFilter): boolean {
    if (filter.companyId !== undefined && s.companyId !== filter.companyId) return false;
    if (filter.ownerUserId !== undefined && this.companies.get(s.companyId)?.ownerUserId !== filter.ownerUserId) return false;
    return true;
  }

  async listSurveys(filter: SurveyFilter = {}): Promise<Survey[]> {
    const rows = [...this.surveys.values()]
      .filter((s) => this.surveyMatches(s, filter) && (!filter.since || s.createdAt.getTime() >= filter.since.getTime()))
      .map(copy)
      .sort((a, b) => time(b.createdAt) - time(a.createdAt) || b.id - a.id);
    return filter.limit ? rows.slice(0, filter.limit) : rows;
  }

  async markSurveySent(id: number, at: Date, canal?: SurveyCanal): Promise<Survey | null> {
    const s = this.surveys.get(id);
    if (!s) return null;
    if (s.estado === "pendiente") {
      s.estado = "enviada";
      s.enviadaAt = at;
      if (canal) s.canal = canal;
      this.changed();
    }
    return copy(s);
  }

  async expireSurvey(id: number): Promise<Survey | null> {
    const s = this.surveys.get(id);
    if (!s) return null;
    if (s.estado === "pendiente" || s.estado === "enviada") {
      s.estado = "vencida";
      this.changed();
    }
    return copy(s);
  }

  async answerSurvey(surveyId: number, answer: SurveyAnswerInput, now: Date): Promise<SurveyAnswerResult> {
    // sin await en medio: la comprobación y la escritura no se intercalan con otra respuesta
    const s = this.surveys.get(surveyId);
    if (!s) return { ok: false, reason: "no_existe" };
    if (s.estado === "respondida" || this.surveyAnswers.has(surveyId)) return { ok: false, reason: "respondida" };
    if (s.estado === "vencida" || s.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: "vencida" };
    const a: SurveyAnswer = { id: ++this.surveySeq.answers, surveyId, ...normAnswer(answer), createdAt: now };
    this.surveyAnswers.set(surveyId, a);
    s.estado = "respondida";
    s.respondidaAt = now;
    this.changed();
    return { ok: true, survey: copy(s), answer: copyAnswer(a) };
  }

  async listSurveyResponses(filter: SurveyFilter = {}): Promise<SurveyResponse[]> {
    const out: SurveyResponse[] = [];
    for (const a of this.surveyAnswers.values()) {
      const s = this.surveys.get(a.surveyId);
      if (!s || !this.surveyMatches(s, filter)) continue;
      if (filter.since && a.createdAt.getTime() < filter.since.getTime()) continue;
      if (a.esPrueba && !filter.incluirPruebas) continue;
      out.push({ ...copyAnswer(a), companyId: s.companyId, contactId: s.contactId, canal: s.canal, firma: s.firma ?? null, vendedorId: s.vendedorId ?? null, enviadaAt: s.enviadaAt });
    }
    out.sort((a, b) => time(b.createdAt) - time(a.createdAt) || b.id - a.id);
    return filter.limit ? out.slice(0, filter.limit) : out;
  }

  // ── corrida M: respuestas vistas y ajustes del portal ──

  async markSurveySeen(userId: number, refs: SurveySeenRef[], at: Date = new Date()): Promise<void> {
    let changed = false;
    for (const r of refs) {
      const key = `${userId}:${r.kind}:${r.responseId}`;
      if (this.surveySeen.has(key)) continue;
      this.surveySeen.set(key, { userId, kind: r.kind, responseId: r.responseId, seenAt: at });
      changed = true;
    }
    if (changed) this.changed();
  }

  async listSurveySeen(userId: number, refs: SurveySeenRef[]): Promise<SurveySeenRef[]> {
    return refs.filter((r) => this.surveySeen.has(`${userId}:${r.kind}:${r.responseId}`)).map((r) => ({ kind: r.kind, responseId: r.responseId }));
  }

  async getPortalSetting(key: string): Promise<{ value: unknown; updatedBy: number | null; updatedAt: Date } | null> {
    const v = this.portalSettings.get(key);
    return v ? { value: structuredClone(v.value), updatedBy: v.updatedBy, updatedAt: v.updatedAt } : null;
  }

  async setPortalSetting(key: string, value: unknown, userId: number | null, at: Date = new Date()): Promise<void> {
    this.portalSettings.set(key, { key, value: structuredClone(value), updatedBy: userId, updatedAt: at });
    this.changed();
  }

  // ── corrida S: recordatorios ──

  async claimReminderSend(input: ReminderSendInput): Promise<ReminderSend | null> {
    if ([...this.reminderSends.values()].some((r) => r.dedupeKey === input.dedupeKey)) return null;
    const id = Math.max(0, ...this.reminderSends.keys()) + 1;
    const r: ReminderSend = {
      id,
      userId: input.userId,
      tipo: input.tipo,
      canal: input.canal,
      dedupeKey: input.dedupeKey,
      dia: input.dia,
      taskKeys: [...(input.taskKeys ?? [])],
      actionId: input.actionId ?? null,
      asunto: input.asunto ?? null,
      estado: input.estado,
      providerId: input.providerId ?? null,
      programadoPara: input.programadoPara ?? null,
      error: input.error ?? null,
      createdAt: input.at ?? new Date(),
      providerStatus: null,
      motivo: input.motivo ?? null,
      mostradoAt: null,
      abiertoAt: null,
    };
    this.reminderSends.set(id, r);
    this.changed();
    return { ...r, taskKeys: [...r.taskKeys] };
  }

  async updateReminderSend(id: number, patch: ReminderSendPatch): Promise<ReminderSend | null> {
    const r = this.reminderSends.get(id);
    if (!r) return null;
    const next: ReminderSend = { ...r, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };
    this.reminderSends.set(id, next);
    this.changed();
    return { ...next, taskKeys: [...next.taskKeys] };
  }

  async getReminderSend(id: number): Promise<ReminderSend | null> {
    const r = this.reminderSends.get(id);
    return r ? { ...withReminderDefaults(r), taskKeys: [...r.taskKeys] } : null;
  }

  async markReminderSendEvento(id: number, evento: "mostrado" | "abierto", at: Date): Promise<ReminderSend | null> {
    const r = this.reminderSends.get(id);
    if (!r) return null;
    const next: ReminderSend = { ...withReminderDefaults(r) };
    if (!next.mostradoAt) next.mostradoAt = at;
    if (evento === "abierto" && !next.abiertoAt) next.abiertoAt = at;
    if (next.mostradoAt !== r.mostradoAt || next.abiertoAt !== r.abiertoAt) {
      this.reminderSends.set(id, next);
      this.changed();
    }
    return { ...next, taskKeys: [...next.taskKeys] };
  }

  async getReminderSendByKey(dedupeKey: string): Promise<ReminderSend | null> {
    const r = [...this.reminderSends.values()].find((x) => x.dedupeKey === dedupeKey);
    return r ? { ...withReminderDefaults(r), taskKeys: [...r.taskKeys] } : null;
  }

  async listReminderSends(f: ReminderSendFilter = {}): Promise<ReminderSend[]> {
    const rows = [...this.reminderSends.values()]
      .filter(
        (r) =>
          (f.userId === undefined || r.userId === f.userId) &&
          (!f.userIds || f.userIds.includes(r.userId)) &&
          (f.tipo === undefined || r.tipo === f.tipo) &&
          (!f.tipos || f.tipos.includes(r.tipo)) &&
          (f.canal === undefined || r.canal === f.canal) &&
          (f.estado === undefined || r.estado === f.estado) &&
          (!f.estados || f.estados.includes(r.estado)) &&
          (f.actionId === undefined || r.actionId === f.actionId) &&
          (f.dia === undefined || r.dia === f.dia) &&
          (!f.desde || r.createdAt.getTime() >= f.desde.getTime()) &&
          (!f.hasta || r.createdAt.getTime() < f.hasta.getTime()),
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id)
      .map((r) => ({ ...withReminderDefaults(r), taskKeys: [...r.taskKeys] }));
    return f.limit !== undefined ? rows.slice(0, f.limit) : rows;
  }

  async useReminderLink(input: Omit<ReminderLinkUse, "usedAt"> & { at?: Date }): Promise<{ first: boolean; use: ReminderLinkUse }> {
    const prev = this.reminderLinkUses.get(input.jti);
    if (prev) return { first: false, use: { ...prev } };
    const use: ReminderLinkUse = { jti: input.jti, userId: input.userId, taskKey: input.taskKey, accion: input.accion, resultado: input.resultado ?? null, usedAt: input.at ?? new Date() };
    this.reminderLinkUses.set(use.jti, use);
    this.changed();
    return { first: true, use: { ...use } };
  }

  async getReminderLinkUse(jti: string): Promise<ReminderLinkUse | null> {
    const r = this.reminderLinkUses.get(jti);
    return r ? { ...r } : null;
  }

  async listReminderLinkUses(f: { userId?: number; desde?: Date; hasta?: Date } = {}): Promise<ReminderLinkUse[]> {
    return [...this.reminderLinkUses.values()]
      .filter((r) => (f.userId === undefined || r.userId === f.userId) && (!f.desde || r.usedAt.getTime() >= f.desde.getTime()) && (!f.hasta || r.usedAt.getTime() < f.hasta.getTime()))
      .sort((a, b) => b.usedAt.getTime() - a.usedAt.getTime())
      .map((r) => ({ ...r }));
  }

  async getCalendarFeed(userId: number): Promise<CalendarFeed | null> {
    const r = this.calendarFeeds.get(userId);
    return r ? { ...r } : null;
  }

  async getCalendarFeedByHash(tokenHash: string): Promise<CalendarFeed | null> {
    const r = [...this.calendarFeeds.values()].find((x) => x.tokenHash === tokenHash);
    return r ? { ...r } : null;
  }

  async setCalendarFeed(userId: number, tokenHash: string, at: Date = new Date()): Promise<CalendarFeed> {
    const r: CalendarFeed = { userId, tokenHash, createdAt: at };
    this.calendarFeeds.set(userId, r);
    this.changed();
    return { ...r };
  }

  async deleteCalendarFeed(userId: number): Promise<void> {
    if (this.calendarFeeds.delete(userId)) this.changed();
  }

  async upsertPushSubscription(input: PushSubscriptionInput): Promise<PushSubscriptionRow> {
    const prev = this.pushSubs.get(input.endpoint);
    const row: PushSubscriptionRow = {
      id: prev?.id ?? Math.max(0, ...[...this.pushSubs.values()].map((p) => p.id)) + 1,
      userId: input.userId,
      endpoint: input.endpoint,
      p256dh: input.p256dh,
      auth: input.auth,
      userAgent: input.userAgent ?? prev?.userAgent ?? null,
      createdAt: prev && prev.userId === input.userId ? prev.createdAt : (input.at ?? new Date()),
      lastOkAt: prev && prev.userId === input.userId ? prev.lastOkAt : null,
      lastError: null,
    };
    this.pushSubs.set(row.endpoint, row);
    this.changed();
    return { ...row };
  }

  async listPushSubscriptions(f: { userId?: number } = {}): Promise<PushSubscriptionRow[]> {
    return [...this.pushSubs.values()].filter((r) => f.userId === undefined || r.userId === f.userId).sort((a, b) => a.id - b.id).map((r) => ({ ...r }));
  }

  async deletePushSubscription(endpoint: string, userId?: number): Promise<boolean> {
    const r = this.pushSubs.get(endpoint);
    if (!r || (userId !== undefined && r.userId !== userId)) return false;
    this.pushSubs.delete(endpoint);
    this.changed();
    return true;
  }

  async markPushSubscription(endpoint: string, patch: { lastOkAt?: Date | null; lastError?: string | null }): Promise<void> {
    const r = this.pushSubs.get(endpoint);
    if (!r) return;
    this.pushSubs.set(endpoint, { ...r, ...(patch.lastOkAt !== undefined ? { lastOkAt: patch.lastOkAt } : {}), ...(patch.lastError !== undefined ? { lastError: patch.lastError } : {}) });
    this.changed();
  }

  // ── encuesta de valor (corrida N) ──

  async createValueLink(input: ValueSurveyLinkInput): Promise<ValueSurveyLink> {
    if ([...this.valueLinks.values()].some((l) => l.tokenHash === input.tokenHash)) throw new Error("createValueLink: token repetido");
    const l: ValueSurveyLink = {
      id: ++this.valueSeq.links,
      companyId: input.companyId,
      tokenHash: input.tokenHash,
      version: input.version,
      createdBy: input.createdBy ?? null,
      createdAt: input.at ?? new Date(),
      revokedAt: null,
      firstOpenedAt: null,
      lastOpenedAt: null,
      openCount: 0,
    };
    this.valueLinks.set(l.id, l);
    this.changed();
    return copy(l);
  }

  async getValueLinkByTokenHash(tokenHash: string): Promise<ValueSurveyLink | null> {
    for (const l of this.valueLinks.values()) if (l.tokenHash === tokenHash) return copy(l);
    return null;
  }

  async getActiveValueLink(companyId: number): Promise<ValueSurveyLink | null> {
    let best: ValueSurveyLink | null = null;
    for (const l of this.valueLinks.values()) if (l.companyId === companyId && !l.revokedAt && (!best || l.version > best.version || (l.version === best.version && l.id > best.id))) best = l;
    return best ? copy(best) : null;
  }

  async listValueLinks(filter: { companyIds?: number[] } = {}): Promise<ValueSurveyLink[]> {
    const ids = filter.companyIds ? new Set(filter.companyIds) : null;
    return [...this.valueLinks.values()]
      .filter((l) => !ids || ids.has(l.companyId))
      .map(copy)
      .sort((a, b) => a.companyId - b.companyId || a.version - b.version || a.id - b.id);
  }

  async revokeValueLink(id: number, at: Date): Promise<ValueSurveyLink | null> {
    const l = this.valueLinks.get(id);
    if (!l) return null;
    if (!l.revokedAt) {
      l.revokedAt = at;
      this.changed();
    }
    return copy(l);
  }

  async markValueLinkOpened(id: number, at: Date): Promise<void> {
    const l = this.valueLinks.get(id);
    if (!l) return;
    l.firstOpenedAt ??= at;
    l.lastOpenedAt = at;
    l.openCount++;
    this.changed();
  }

  private copyValueResponse(r: ValueSurveyResponse): ValueSurveyResponse {
    return { ...r, answers: structuredClone(r.answers) };
  }

  async createValueResponse(input: ValueResponseInput): Promise<ValueSurveyResponse> {
    if ([...this.valueResponses.values()].some((r) => r.respondentHash === input.respondentHash)) throw new Error("createValueResponse: respondiente repetido");
    const at = input.at ?? new Date();
    const r: ValueSurveyResponse = {
      id: ++this.valueSeq.responses,
      origen: input.origen,
      linkId: input.linkId ?? null,
      companyId: input.companyId ?? null,
      empresaTexto: input.empresaTexto ?? null,
      respondentHash: input.respondentHash,
      estado: "parcial",
      paso: 0,
      answers: structuredClone(input.answers ?? {}),
      esPrueba: input.esPrueba ?? false,
      pruebaMotivo: input.pruebaMotivo ?? null,
      enlazadaBy: null,
      enlazadaAt: null,
      startedAt: at,
      updatedAt: at,
      completedAt: null,
    };
    this.valueResponses.set(r.id, r);
    this.changed();
    return this.copyValueResponse(r);
  }

  async getValueResponse(id: number): Promise<ValueSurveyResponse | null> {
    const r = this.valueResponses.get(id);
    return r ? this.copyValueResponse(r) : null;
  }

  async getValueResponseByRespondent(respondentHash: string): Promise<ValueSurveyResponse | null> {
    for (const r of this.valueResponses.values()) if (r.respondentHash === respondentHash) return this.copyValueResponse(r);
    return null;
  }

  async saveValueResponse(id: number, patch: ValueResponsePatch, at: Date): Promise<ValueSurveyResponse | null> {
    const r = this.valueResponses.get(id);
    if (!r) return null;
    if (patch.answers) {
      const next = { ...r.answers } as Record<string, unknown>;
      for (const [k, v] of Object.entries(patch.answers)) {
        if (v === undefined) continue;
        if (v === null) delete next[k];
        else next[k] = structuredClone(v);
      }
      r.answers = next as ValueSurveyAnswers;
    }
    if (patch.paso !== undefined) r.paso = Math.max(r.paso, patch.paso);
    if (patch.completar && r.estado !== "completa") {
      r.estado = "completa";
      r.completedAt = at;
    }
    r.updatedAt = at;
    this.changed();
    return this.copyValueResponse(r);
  }

  async linkValueResponse(id: number, companyId: number | null, userId: number | null, at: Date): Promise<ValueSurveyResponse | null> {
    const r = this.valueResponses.get(id);
    if (!r) return null;
    r.companyId = companyId;
    r.enlazadaBy = companyId === null ? null : userId;
    r.enlazadaAt = companyId === null ? null : at;
    this.changed();
    return this.copyValueResponse(r);
  }

  async listValueResponses(filter: ValueResponseFilter = {}): Promise<ValueSurveyResponse[]> {
    const ids = filter.companyIds ? new Set(filter.companyIds) : null;
    return [...this.valueResponses.values()]
      .filter((r) => {
        if (!filter.incluirPruebas && r.esPrueba) return false;
        if (filter.estado && r.estado !== filter.estado) return false;
        if (filter.origen && r.origen !== filter.origen) return false;
        if (filter.sinEmpresa && r.companyId !== null) return false;
        if (filter.companyId !== undefined && r.companyId !== filter.companyId) return false;
        if (ids && (r.companyId === null || !ids.has(r.companyId))) return false;
        if (filter.ownerUserId !== undefined && (r.companyId === null || this.companies.get(r.companyId)?.ownerUserId !== filter.ownerUserId)) return false;
        return true;
      })
      .map((r) => this.copyValueResponse(r))
      .sort((a, b) => time(b.updatedAt) - time(a.updatedAt) || b.id - a.id);
  }

  async recordValueInvites(rows: ValueInviteInput[]): Promise<ValueInvite[]> {
    const out: ValueInvite[] = [];
    for (const row of rows) {
      const i: ValueInvite = { id: ++this.valueSeq.invites, companyId: row.companyId, canal: row.canal, tipo: row.tipo, userId: row.userId ?? null, createdAt: row.at ?? new Date(), firma: row.firma ?? null };
      this.valueInvites.push(i);
      out.push(copy(i));
    }
    if (out.length) this.changed();
    return out;
  }

  async listValueInvites(filter: { companyIds?: number[] } = {}): Promise<ValueInvite[]> {
    const ids = filter.companyIds ? new Set(filter.companyIds) : null;
    return this.valueInvites
      .filter((i) => !ids || ids.has(i.companyId))
      .map(copy)
      .sort((a, b) => time(a.createdAt) - time(b.createdAt) || a.id - b.id);
  }

  async getValueThemes(key: string): Promise<ValueThemesEntry | null> {
    const t = this.valueThemes.get(key);
    return t ? { ...t, data: structuredClone(t.data) } : null;
  }

  async saveValueThemes(input: ValueThemesInput): Promise<ValueThemesEntry> {
    const t: ValueThemesEntry = { key: input.key, data: structuredClone(input.data), createdBy: input.createdBy ?? null, createdAt: input.at ?? new Date() };
    this.valueThemes.set(t.key, t);
    this.changed();
    return { ...t, data: structuredClone(t.data) };
  }

  // ── conversación del bot ──

  async getPortalConversation(phone: string): Promise<PortalConversation | null> {
    const c = this.portalConversations.get(digits(phone));
    return c ? { ...c, state: structuredClone(c.state) } : null;
  }

  async setPortalConversation(phone: string, state: Record<string, unknown> | null): Promise<void> {
    const key = digits(phone);
    if (!key) return;
    if (!state || Object.keys(state).length === 0) {
      if (this.portalConversations.delete(key)) this.changed();
      return;
    }
    this.portalConversations.set(key, { phone: key, state: JSON.parse(JSON.stringify(state)) as Record<string, unknown>, updatedAt: new Date() });
    this.changed();
  }

  // ── vocabulario aprendido ──

  async listVocabulary(): Promise<VocabularyEntry[]> {
    return this.vocabulary.map(copy).sort((a, b) => time(a.createdAt) - time(b.createdAt) || a.id - b.id);
  }

  async addVocabulary(input: VocabularyInput): Promise<VocabularyEntry> {
    const term = input.term.trim();
    const meaning = input.meaning.trim();
    if (!term || !meaning) throw new Error("Vocabulario: término y significado son obligatorios");
    const prev = this.vocabulary.find((v) => v.term.toLowerCase() === term.toLowerCase());
    if (prev) {
      prev.meaning = meaning;
      prev.addedBy = input.addedBy ?? null;
      this.changed();
      return copy(prev);
    }
    const row: VocabularyEntry = { id: this.nextId("vocabulary"), term, meaning, addedBy: input.addedBy ?? null, createdAt: new Date() };
    this.vocabulary.push(row);
    this.changed();
    return copy(row);
  }

  // ── registro de transcripciones de voz (corrida F, punto 9) ──

  async logVoiceTranscript(input: VoiceTranscriptInput): Promise<void> {
    const id = this.voiceTranscripts.reduce((m, v) => Math.max(m, v.id), 0) + 1;
    const row: VoiceTranscript = { id, phone: input.phone, userId: input.userId ?? null, context: input.context, transcript: input.transcript, understood: JSON.parse(JSON.stringify(input.understood)), outcome: input.outcome, createdAt: input.createdAt ?? new Date() };
    this.voiceTranscripts.push(row);
    if (this.voiceTranscripts.length > MAX_VOICE_TRANSCRIPTS) this.voiceTranscripts.splice(0, this.voiceTranscripts.length - MAX_VOICE_TRANSCRIPTS);
    this.changed();
  }

  async listVoiceTranscripts(filter: VoiceTranscriptFilter = {}): Promise<VoiceTranscript[]> {
    const rows = this.voiceTranscripts.filter(
      (v) =>
        (!filter.since || time(v.createdAt) >= time(filter.since)) &&
        (!filter.until || time(v.createdAt) < time(filter.until)) &&
        (!filter.phone || v.phone === filter.phone) &&
        (filter.userId === undefined || v.userId === filter.userId) &&
        (!filter.outcomes?.length || filter.outcomes.includes(v.outcome)),
    );
    return rows
      .sort((a, b) => time(b.createdAt) - time(a.createdAt) || b.id - a.id)
      .slice(0, filter.limit ?? 50)
      .map((v) => ({ ...v, understood: JSON.parse(JSON.stringify(v.understood)) }));
  }

  // ── órdenes de compra y memoria del pedido ──

  async addPurchaseOrder(input: PurchaseOrderInput): Promise<PurchaseOrder> {
    const row: PurchaseOrder = {
      id: this.nextId("purchaseOrders"),
      companyId: input.companyId,
      opportunityId: input.opportunityId ?? null,
      userId: input.userId ?? null,
      numero: input.numero?.trim() || null,
      quoteNumber: input.quoteNumber ?? null,
      fileName: input.fileName ?? null,
      mimeType: input.mimeType ?? null,
      data: input.data ?? null,
      status: input.status ?? "recibida",
      createdAt: input.createdAt ?? new Date(),
      porRegularizar: false,
      aprobadoPor: null,
      aprobadoEl: null,
      respaldoFileName: null,
      respaldoMimeType: null,
      respaldoData: null,
      regularizadaAt: null,
      pedido: null,
    };
    this.purchaseOrders.set(row.id, row);
    this.changed();
    return copy(row);
  }

  async getPurchaseOrder(id: number): Promise<PurchaseOrder | null> {
    const o = this.purchaseOrders.get(id);
    return o ? copy(withOrderDefaults(o)) : null;
  }

  async updatePurchaseOrder(id: number, patch: PurchaseOrderPatch): Promise<PurchaseOrder | null> {
    const o = this.purchaseOrders.get(id);
    if (!o) return null;
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (o as unknown as Record<string, unknown>)[k] = v;
    this.changed();
    return copy(withOrderDefaults(o));
  }

  async listPurchaseOrders(filter: PurchaseOrderFilter = {}): Promise<PurchaseOrderSummary[]> {
    const ids = filter.companyIds ? new Set(filter.companyIds) : null;
    return [...this.purchaseOrders.values()]
      .filter(
        (o) =>
          (filter.companyId === undefined || o.companyId === filter.companyId) &&
          (!ids || ids.has(o.companyId)) &&
          (filter.userId === undefined || o.userId === filter.userId) &&
          (filter.status === undefined || o.status === filter.status) &&
          (filter.porRegularizar === undefined || (!!o.porRegularizar && !o.regularizadaAt) === filter.porRegularizar),
      )
      .map(({ data: _data, respaldoData: _r, ...o }) => copy(withOrderDefaults(o)))
      .sort((a, b) => time(b.createdAt) - time(a.createdAt) || b.id - a.id);
  }

  async getOrderProfile(companyId: number): Promise<CompanyOrderProfile | null> {
    const p = this.orderProfiles.get(companyId);
    return p ? { ...p, data: structuredClone(p.data) } : null;
  }

  async setOrderProfile(companyId: number, data: Record<string, unknown>): Promise<CompanyOrderProfile> {
    const row: CompanyOrderProfile = { companyId, data: JSON.parse(JSON.stringify(data)) as Record<string, unknown>, updatedAt: new Date() };
    this.orderProfiles.set(companyId, row);
    this.changed();
    return { ...row, data: structuredClone(row.data) };
  }

  // ── crédito (C4) ──

  async getCredit(companyId: number): Promise<CompanyCredit | null> {
    const c = this.credit.get(companyId);
    if (!c) return null;
    const { pdfData: _pdf, ...row } = c;
    return copy(row);
  }

  async getCreditPdf(companyId: number): Promise<CreditPdf | null> {
    const c = this.credit.get(companyId);
    return c?.pdfData && c.pdfName ? { name: c.pdfName, mime: c.pdfMime ?? "application/pdf", data: c.pdfData } : null;
  }

  async saveCredit(companyId: number, input: CreditSaveInput, userId: number | null, at: Date = new Date()): Promise<{ credit: CompanyCredit; entry: CreditHistoryEntry | null }> {
    const stored = this.credit.get(companyId) ?? null;
    const prev = await this.getCredit(companyId);
    const { credit, pdf, cambios } = resolveCreditSave(companyId, prev, input, userId, at);
    if (Object.keys(cambios).length === 0) return { credit: prev ?? copy(credit), entry: null };
    const pdfData = pdf === undefined ? (stored?.pdfData ?? null) : (pdf?.data ?? null);
    this.credit.set(companyId, { ...credit, pdfData });
    const entry: CreditHistoryEntry = { id: ++this.creditHistorySeq, companyId, estadoAnterior: prev?.estado ?? null, estadoNuevo: credit.estado, cambios, userId, createdAt: at };
    this.creditHistoryRows.push(entry);
    this.changed();
    return { credit: copy(credit), entry: structuredClone(entry) };
  }

  async creditHistory(companyId: number): Promise<CreditHistoryEntry[]> {
    return this.creditHistoryRows
      .filter((h) => h.companyId === companyId)
      .map((h) => structuredClone(h))
      .sort((a, b) => time(b.createdAt) - time(a.createdAt) || b.id - a.id);
  }

  // ── límite de intentos (corrida E, punto 5) ──

  async hitRateLimit(bucket: string, windowStart: Date): Promise<number> {
    const key = `${bucket}|${windowStart.getTime()}`;
    const row = this.rateHits.get(key) ?? { windowStart: windowStart.getTime(), hits: 0 };
    row.hits += 1;
    this.rateHits.set(key, row);
    // sin cron en desarrollo: si crece, se olvidan las ventanas de hace más de un día
    if (this.rateHits.size > 10_000) await this.pruneRateLimitHits(new Date(windowStart.getTime() - 24 * 3600_000));
    return row.hits;
  }


  async pruneRateLimitHits(before: Date): Promise<number> {
    let n = 0;
    for (const [k, v] of this.rateHits) {
      if (v.windowStart < before.getTime()) {
        this.rateHits.delete(k);
        n++;
      }
    }
    return n;
  }

  // ── puntaje de atractivo (corrida G) ──

  async scoringInputs(q: ScoreInputQuery): Promise<ScoreInput[]> {
    const ids = q.companyIds ? new Set(q.companyIds) : null;
    const prefs = new Set(q.marcas.map(normMarca));
    const out: ScoreInput[] = [];
    const lost = new Map<number, Date>();
    for (const o of this.opportunities.values()) {
      if (o.etapa !== "cerrado_perdido" || !o.closedAt || o.closedAt < q.lostSince) continue;
      const prev = lost.get(o.companyId);
      if (!prev || o.closedAt > prev) lost.set(o.companyId, o.closedAt);
    }
    const eff = this.medidaDe();
    for (const c of [...this.companies.values()].sort((a, b) => a.id - b.id)) {
      if (ids && !ids.has(c.id)) continue;
      const medidas: Record<string, number> = {};
      const marcasPreferidas: Record<string, number> = {};
      for (const key of this.fleetByCompany.get(c.id) ?? []) {
        const v = this.fleet.get(key);
        if (!v) continue;
        const medida = eff(v).medida;
        if (medida) medidas[medida] = (medidas[medida] ?? 0) + 1;
        const m = normMarca(v.marca);
        if (m && prefs.has(m)) marcasPreferidas[m] = (marcasPreferidas[m] ?? 0) + 1;
      }
      let vendidos12m = 0;
      let ventasReales = false;
      let ventasDemo = false;
      for (const s of this.salesByRucIdx.get(c.ruc) ?? []) {
        if (!saleCountsUnits(s)) continue; // ventas-odoo: solo los neumáticos hacen cliente y suman consumo
        if (s.isDemo) {
          ventasDemo = true;
          continue;
        }
        ventasReales = true;
        if (s.fecha >= q.since12m) vendidos12m += s.cantidad;
      }
      out.push({
        companyId: c.id,
        ruc: c.ruc,
        unidades: c.unidades,
        llantasPiso: c.llantasPiso,
        sector: c.sector,
        departamento: c.departamento,
        antiguedadMedia: c.antiguedadMedia,
        esClienteMarcado: c.esCliente,
        medidas,
        marcasPreferidas,
        vendidos12m,
        ventasReales,
        ventasDemo,
        credito: this.credit.get(c.id)?.estado ?? null,
        perdidaAt: lost.get(c.id) ?? null,
      });
    }
    return out;
  }

  async saveScores(rows: ScoreUpdate[], at: Date): Promise<number> {
    let n = 0;
    for (const r of rows) {
      const c = this.companies.get(r.companyId);
      if (!c) continue;
      c.score = r.score;
      c.nivel = r.nivel;
      c.scoreDetalle = structuredClone(r.detalle);
      c.scoreAt = at;
      n++;
    }
    if (n) this.changed();
    return n;
  }

  async saveScoreRun(run: ScoreRunInput): Promise<ScoreRun> {
    const row: ScoreRun = { id: (this.scoreRuns.at(-1)?.id ?? 0) + 1, runAt: run.runAt ?? new Date(), empresas: run.empresas, cutA: run.cutA, cutB: run.cutB, conteo: { ...run.conteo }, duracionMs: run.duracionMs };
    this.scoreRuns.push(row);
    if (this.scoreRuns.length > 200) this.scoreRuns.splice(0, this.scoreRuns.length - 200);
    this.changed();
    return structuredClone(row);
  }

  async latestScoreRun(): Promise<ScoreRun | null> {
    const r = this.scoreRuns.at(-1);
    return r ? structuredClone(r) : null;
  }

  async bestCompanies(q: BestCompaniesQuery): Promise<{ rows: BestCompany[]; total: number }> {
    const recent = new Set<number>();
    for (const a of this.activities) if (a.occurredAt >= q.activeSince) recent.add(a.companyId);
    // corrida L: estado o condición de SUNAT en alerta, al final (sin ocultarse)
    const alert = (c: Company) => sunatAlertRank(this.sunatOf(c.ruc), q.alerta);
    const tipoOk = await this.tipoClienteFilter(q.tipoCliente);
    const eligible = [...this.companies.values()]
      .filter((c) => c.score !== null && (c.ownerUserId === null || (c.ownerUserId === q.userId && !recent.has(c.id))))
      .filter((c) => !tipoOk || tipoOk(c))
      .sort((a, b) => alert(a) - alert(b) || (b.score ?? 0) - (a.score ?? 0) || a.id - b.id);
    const offset = Math.max(0, q.offset ?? 0);
    const rows = eligible.slice(offset, offset + Math.max(0, q.limit)).map((c) => ({ ...structuredClone(c), propia: c.ownerUserId === q.userId, sunat: this.sunatOf(c.ruc) }));
    return { rows, total: eligible.length };
  }

  async addRankingValidations(rows: RankingValidationInput[]): Promise<RankingValidation[]> {
    const out: RankingValidation[] = [];
    let id = this.rankingValidations.reduce((m, v) => Math.max(m, v.id), 0);
    for (const r of rows) {
      const v: RankingValidation = { id: ++id, userId: r.userId, companyId: r.companyId, nivelVendedor: r.nivelVendedor, nota: r.nota, nivelSistema: r.nivelSistema, scoreSistema: r.scoreSistema, createdAt: r.createdAt ?? new Date() };
      this.rankingValidations.push(v);
      out.push(structuredClone(v));
    }
    if (out.length) this.changed();
    return out;
  }

  async listRankingValidations(filter: { userId?: number; since?: Date } = {}): Promise<RankingValidation[]> {
    return this.rankingValidations
      .filter((v) => (filter.userId === undefined || v.userId === filter.userId) && (!filter.since || v.createdAt >= filter.since))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id)
      .map((v) => structuredClone(v));
  }

  async markUserNotice(userId: number, aviso: string): Promise<boolean> {
    if (this.userNotices.some((n) => n.userId === userId && n.aviso === aviso)) return false;
    this.userNotices.push({ userId, aviso, createdAt: new Date() });
    this.changed();
    return true;
  }

  // ── Match Venta (corrida K) ──

  async matchInputs(companyIds?: number[]): Promise<MatchCompanyInput[]> {
    const out: MatchCompanyInput[] = [];
    const only = companyIds ? new Set(companyIds) : null;
    const eff = this.medidaDe();
    for (const c of [...this.companies.values()].sort((a, b) => a.id - b.id)) {
      if (only && !only.has(c.id)) continue;
      const medidas: Record<string, MatchFleetSize> = {};
      const clases: Record<string, number> = {};
      for (const key of this.fleetByCompany.get(c.id) ?? []) {
        const v = this.fleet.get(key);
        if (!v) continue;
        if (v.clase) clases[v.clase] = (clases[v.clase] ?? 0) + 1;
        const medida = eff(v).medida;
        if (!medida) continue;
        const m = (medidas[medida] ??= { unidades: 0, llantas: 0, sinLlantas: {} });
        m.unidades++;
        if (v.llantas !== null) m.llantas += v.llantas;
        else {
          const k = v.ejes === null ? "?" : String(v.ejes);
          m.sinLlantas[k] = (m.sinLlantas[k] ?? 0) + 1;
        }
      }
      out.push({
        companyId: c.id,
        ruc: c.ruc,
        razonSocial: c.razonSocial,
        sector: c.sector,
        departamento: c.departamento,
        provincia: c.provincia ?? null,
        distrito: c.distrito ?? null,
        unidades: c.unidades,
        ownerUserId: c.ownerUserId,
        esCliente: c.esCliente,
        credito: this.credit.get(c.id)?.estado ?? null,
        medidas,
        clases,
        tipoCliente: c.tipoCliente ?? null,
        sectorSugerido: c.sectorSugerido ?? null,
        sectorConfirmado: c.sectorConfirmado ?? null,
      });
    }
    return out;
  }

  async listMatchProducts(): Promise<MatchProduct[]> {
    return [...this.matchProducts.values()].sort((a, b) => a.code.localeCompare(b.code)).map((p) => ({ ...p }));
  }

  private matchLogAdd(code: string, accion: MatchPriorityAction, userId: number | null, detalle: string | null, at: Date): void {
    this.matchLog.push({ id: (this.matchLog.at(-1)?.id ?? 0) + 1, code, accion, userId, detalle, createdAt: at });
  }

  async seedMatchProducts(seeds: MatchProductSeed[], at: Date = new Date()): Promise<string[]> {
    const added: string[] = [];
    for (const s of dedupeBy(seeds, (x) => matchCode(x.code))) {
      const code = matchCode(s.code);
      if (!code || this.matchProducts.has(code)) continue;
      this.matchProducts.set(code, { code, aplicacion: s.aplicacion, prioridad: s.prioridad, prioridadAt: s.prioridad ? at : null, prioridadBy: null, sinStockAt: null, createdAt: at, updatedAt: at });
      this.matchLogAdd(code, "sembrada", null, s.prioridad ? "prioridad" : null, at);
      added.push(code);
    }
    if (added.length) this.changed();
    return added;
  }

  async setMatchPriority(rawCode: string, on: boolean, input: MatchPriorityInput): Promise<MatchProduct | null> {
    const code = matchCode(rawCode);
    const at = input.at ?? new Date();
    let p = this.matchProducts.get(code);
    if (input.onlyIfOn && !p?.prioridad) return null;
    if (!p) {
      p = { code, aplicacion: null, prioridad: false, prioridadAt: null, prioridadBy: null, sinStockAt: null, createdAt: at, updatedAt: at };
      this.matchProducts.set(code, p);
    }
    p.prioridad = on;
    if (on) {
      p.prioridadAt = at;
      p.prioridadBy = input.userId;
      p.sinStockAt = null;
    } else if (input.accion === "sin_stock") p.sinStockAt = at;
    p.updatedAt = at;
    this.matchLogAdd(code, input.accion, input.userId, input.detalle ?? null, at);
    this.changed();
    return { ...p };
  }

  async setMatchApplication(rawCode: string, aplicacion: string | null, userId: number | null, at: Date = new Date()): Promise<MatchProduct> {
    const code = matchCode(rawCode);
    let p = this.matchProducts.get(code);
    if (!p) {
      p = { code, aplicacion: null, prioridad: false, prioridadAt: null, prioridadBy: null, sinStockAt: null, createdAt: at, updatedAt: at };
      this.matchProducts.set(code, p);
    }
    p.aplicacion = aplicacion?.trim() || null;
    p.updatedAt = at;
    this.matchLogAdd(code, "aplicacion", userId, p.aplicacion, at);
    this.changed();
    return { ...p };
  }

  async matchPriorityLog(code?: string): Promise<MatchPriorityLogEntry[]> {
    const c = code ? matchCode(code) : null;
    return this.matchLog
      .filter((e) => !c || e.code === c)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id)
      .map((e) => ({ ...e }));
  }

  async saveMatchRun(run: MatchRunInput, rows: MatchResultInput[]): Promise<MatchRun> {
    const saved: MatchRun = { id: (this.matchRuns.at(-1)?.id ?? 0) + 1, runAt: run.runAt ?? new Date(), motivo: run.motivo, productos: run.productos, empresas: run.empresas, filas: run.filas, duracionMs: run.duracionMs, data: structuredClone(run.data) };
    this.matchRuns.push(saved);
    if (this.matchRuns.length > 100) this.matchRuns.splice(0, this.matchRuns.length - 100);
    this.matchResults = rows.map((r, i) => ({ ...structuredClone(r), id: i + 1 }));
    this.changed();
    return structuredClone(saved);
  }

  async latestMatchRun(): Promise<MatchRun | null> {
    const r = this.matchRuns.at(-1);
    return r ? structuredClone(r) : null;
  }

  async replaceMatchResultsForCompany(companyId: number, rows: MatchResultInput[]): Promise<number> {
    // como Postgres: sin ningún cálculo guardado no se agregan filas (solo se quitan las de la empresa)
    const mine = this.matchRuns.length ? rows.filter((r) => r.companyId === companyId) : [];
    let id = this.matchResults.reduce((m, r) => Math.max(m, r.id), 0);
    this.matchResults = [...this.matchResults.filter((r) => r.companyId !== companyId), ...mine.map((r) => ({ ...structuredClone(r), id: ++id }))];
    this.changed();
    return mine.length;
  }

  /** En memoria leer es gratis: una versión nueva en cada llamada (nunca se sirve de la caché). */
  async matchVersion(): Promise<string> {
    return `json:${++this.versionSeq}:${Date.now()}`;
  }

  private versionSeq = 0;

  async listMatchSummaries(q: MatchResultQuery = {}): Promise<MatchResultSummary[]> {
    return (await this.matchRows(q, false)) as MatchResultSummary[];
  }

  async listMatchResults(q: MatchResultQuery = {}): Promise<MatchResultView[]> {
    return (await this.matchRows(q, true)) as MatchResultView[];
  }

  private async matchRows(q: MatchResultQuery, withDetail: boolean): Promise<(MatchResultSummary | MatchResultView)[]> {
    const codes = q.productCodes ? new Set(q.productCodes.map(matchCode)) : null;
    const ids = q.companyIds ? new Set(q.companyIds) : null;
    const tipos = q.tipos ? new Set(q.tipos) : null;
    const rowIds = q.ids ? new Set(q.ids) : null;
    const lastAct = new Map<number, Date>();
    for (const a of this.activities) {
      const prev = lastAct.get(a.companyId);
      if (!prev || a.occurredAt > prev) lastAct.set(a.companyId, a.occurredAt);
    }
    const out: (MatchResultSummary | MatchResultView)[] = [];
    for (const r of this.matchResults) {
      if (codes && !codes.has(r.productCode)) continue;
      if (ids && (r.companyId === null || !ids.has(r.companyId))) continue;
      if (tipos && !tipos.has(r.tipo)) continue;
      if (rowIds && !rowIds.has(r.id)) continue;
      if (q.minPct !== undefined && r.pct !== null && r.pct < q.minPct && !r.yaCompro) continue;
      const c = r.companyId !== null ? this.companies.get(r.companyId) : undefined;
      const { detalle, ...rest } = r;
      out.push({
        ...rest,
        ...(withDetail ? { detalle: structuredClone(detalle) } : {}),
        ownerUserId: c?.ownerUserId ?? null,
        esCliente: c?.esCliente ?? false,
        credito: c ? (this.credit.get(c.id)?.estado ?? null) : null,
        sector: c?.sector ?? null,
        departamento: c?.departamento ?? null,
        provincia: c?.provincia ?? null,
        distrito: c?.distrito ?? null,
        direccion: c?.direccion ?? null,
        unidades: c?.unidades ?? 0,
        lastActivityAt: c ? (lastAct.get(c.id) ?? null) : null,
        centroLat: c?.centroLat ?? null,
        centroLng: c?.centroLng ?? null,
        tipoCliente: c?.tipoCliente ?? null,
        sectorSugerido: c?.sectorSugerido ?? null,
        sectorSugeridoMotivo: c?.sectorSugeridoMotivo ?? null,
        sectorConfirmado: c?.sectorConfirmado ?? null,
        sunat: this.sunatOf(r.ruc),
      });
    }
    return out;
  }

  async addMatchVisit(input: MatchVisitInput): Promise<MatchVisit> {
    const existing = [...this.matchVisits.values()].find((v) => v.appointmentId === input.appointmentId);
    if (existing) return { ...existing };
    const v: MatchVisit = { id: Math.max(0, ...this.matchVisits.keys()) + 1, appointmentId: input.appointmentId, companyId: input.companyId, userId: input.userId, productCode: matchCode(input.productCode), motivo: input.motivo, activityId: null, reportedAt: null, createdAt: new Date() };
    this.matchVisits.set(v.id, v);
    this.changed();
    return { ...v };
  }

  async listMatchVisits(f: MatchVisitFilter = {}): Promise<MatchVisit[]> {
    const appts = f.appointmentIds ? new Set(f.appointmentIds) : null;
    return [...this.matchVisits.values()]
      .filter(
        (v) =>
          (f.userId === undefined || v.userId === f.userId) &&
          (f.companyId === undefined || v.companyId === f.companyId) &&
          (f.productCode === undefined || v.productCode === matchCode(f.productCode)) &&
          (!appts || appts.has(v.appointmentId)) &&
          (!f.pending || v.activityId === null),
      )
      .sort((a, b) => a.id - b.id)
      .map((v) => ({ ...v }));
  }

  async markMatchVisitReported(id: number, activityId: number, at: Date = new Date()): Promise<MatchVisit | null> {
    const v = this.matchVisits.get(id);
    if (!v || v.activityId !== null) return null;
    v.activityId = activityId;
    v.reportedAt = at;
    this.changed();
    return { ...v };
  }

  // ── Corrida L: SUNAT ──

  private sunatOf(ruc: string): SunatBrief | null {
    return sunatBrief(this.sunat.get(ruc));
  }

  async upsertSunat(rows: SunatRecordInput[]): Promise<{ inserted: number; updated: number }> {
    let inserted = 0;
    let updated = 0;
    const now = new Date();
    for (const r of dedupeBy(rows, (x) => digits(x.ruc))) {
      const ruc = digits(r.ruc);
      if (!ruc) continue;
      if (this.sunat.has(ruc)) updated++;
      else inserted++;
      this.sunat.set(ruc, { ...structuredClone(r), ruc, updatedAt: now });
    }
    if (inserted || updated) this.changed();
    return { inserted, updated };
  }

  async replaceSunatLocales(rucs: string[], rows: SunatLocalInput[]): Promise<{ removed: number; inserted: number }> {
    let removed = 0;
    for (const ruc of new Set(rucs.map(digits))) {
      removed += this.sunatLocales.get(ruc)?.length ?? 0;
      this.sunatLocales.delete(ruc);
    }
    for (const r of rows) {
      const ruc = digits(r.ruc);
      const l: SunatLocal = { ...structuredClone(r), ruc, id: ++this.sunatLocalSeq };
      const list = this.sunatLocales.get(ruc);
      if (list) list.push(l);
      else this.sunatLocales.set(ruc, [l]);
    }
    if (removed || rows.length) this.changed();
    return { removed, inserted: rows.length };
  }

  async getSunat(ruc: string): Promise<SunatRecord | null> {
    const r = this.sunat.get(digits(ruc));
    return r ? structuredClone(r) : null;
  }

  async getSunatByRucs(rucs: string[]): Promise<SunatRecord[]> {
    const out: SunatRecord[] = [];
    for (const ruc of new Set(rucs.map(digits))) {
      const r = this.sunat.get(ruc);
      if (r) out.push(structuredClone(r));
    }
    return out;
  }

  async listSunatLocales(ruc: string): Promise<SunatLocal[]> {
    return (this.sunatLocales.get(digits(ruc)) ?? [])
      .map((l) => structuredClone(l))
      .sort((a, b) => byCodeNullsLast(a.ubigeo, b.ubigeo) || byCodeNullsLast(a.direccion, b.direccion) || a.id - b.id);
  }

  async listPortalRucs(): Promise<PortalRuc[]> {
    const out = new Map<string, PortalRuc>();
    for (const c of this.companies.values()) out.set(c.ruc, { ruc: c.ruc, razonSocial: c.razonSocial, fuente: c.origen === "manual" ? "manual" : "padron" });
    // ventas reales (sin demo): el RUC de la línea y su cliente final; la razón social de la venta más reciente
    const sales = this.sales.filter((s) => !s.isDemo).sort((a, b) => b.fecha.localeCompare(a.fecha) || b.id - a.id);
    for (const s of sales) {
      for (const ruc of [s.ruc, s.detalle?.clienteFinalRuc]) {
        if (!ruc || !/^\d{11}$/.test(ruc) || out.has(ruc)) continue;
        out.set(ruc, { ruc, razonSocial: (ruc === s.ruc ? s.razonSocial : null) ?? "", fuente: "ventas" });
      }
    }
    return [...out.values()].sort((a, b) => a.ruc.localeCompare(b.ruc));
  }

  async listDistritos(q: { departamento?: string } = {}): Promise<DistritoCount[]> {
    return distritoCounts(
      [...this.companies.values()].map((c) => ({ company: c, sunat: this.sunatOf(c.ruc) })),
      q.departamento,
    );
  }

  // ── corrida M: próxima acción con tipo ──

  async createNextAction(input: NextActionInput, opts: { replacePending?: boolean } = {}): Promise<{ action: NextAction | null; replaced: NextAction | null; existing: NextAction | null }> {
    // sin await entre la búsqueda del paso pendiente y la inserción: atómico en el event loop
    const esPaso = input.esPaso ?? (NEXT_ACTION_PASOS as readonly string[]).includes(input.tipo);
    const at = input.at ?? new Date();
    const pending =
      esPaso && input.companyId !== null ? ([...this.nextActions.values()].find((a) => a.companyId === input.companyId && a.esPaso && a.estado === "pendiente") ?? null) : null;
    if (pending && !opts.replacePending) return { action: null, replaced: null, existing: { ...pending } };
    const id = Math.max(0, ...this.nextActions.keys()) + 1;
    const a: NextAction = {
      id,
      companyId: input.companyId,
      opportunityId: input.opportunityId ?? null,
      contactId: input.contactId ?? null,
      userId: input.userId,
      tipo: input.tipo,
      esPaso,
      dueAt: input.dueAt,
      conHora: input.conHora ?? false,
      nota: input.nota ?? null,
      origen: input.origen,
      origenRef: input.origenRef ?? null,
      appointmentId: input.appointmentId ?? null,
      estado: "pendiente",
      resultado: null,
      motivo: null,
      intento: input.intento ?? 1,
      doneAt: null,
      doneBy: null,
      createdBy: input.createdBy ?? null,
      createdAt: at,
      updatedAt: at,
      reemplazadaPor: null,
    };
    let replaced: NextAction | null = null;
    if (pending) {
      pending.estado = "reemplazada";
      pending.reemplazadaPor = id;
      pending.updatedAt = at;
      replaced = { ...pending };
    }
    this.nextActions.set(id, a);
    this.changed();
    return { action: { ...a }, replaced, existing: null };
  }

  async getNextAction(id: number): Promise<NextAction | null> {
    const a = this.nextActions.get(id);
    return a ? { ...a } : null;
  }

  async updateNextAction(id: number, patch: NextActionPatch, opts: { onlyIfEstado?: NextActionEstado } = {}): Promise<NextAction | null> {
    const a = this.nextActions.get(id);
    if (!a) return null;
    if (opts.onlyIfEstado && a.estado !== opts.onlyIfEstado) return null;
    // volver a pendiente un paso cuando la empresa ya tiene otro: lo mismo que el índice único de Postgres
    if (patch.estado === "pendiente" && a.estado !== "pendiente" && a.esPaso && a.companyId !== null) {
      if ([...this.nextActions.values()].some((x) => x.id !== id && x.companyId === a.companyId && x.esPaso && x.estado === "pendiente")) throw new Error("updateNextAction: la empresa ya tiene un paso pendiente");
    }
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (a as unknown as Record<string, unknown>)[k] = v;
    a.updatedAt = new Date();
    this.changed();
    return { ...a };
  }

  async listNextActions(f: NextActionFilter = {}): Promise<NextAction[]> {
    if (f.companyIds && !f.companyIds.length) return [];
    const ids = f.companyIds ? new Set(f.companyIds) : null;
    const appts = f.appointmentIds ? new Set(f.appointmentIds) : null;
    const estados = f.estado === undefined ? null : new Set<string>(Array.isArray(f.estado) ? f.estado : [f.estado]);
    const rows = [...this.nextActions.values()]
      .filter(
        (a) =>
          (f.userId === undefined || a.userId === f.userId) &&
          (f.companyId === undefined || a.companyId === f.companyId) &&
          (!ids || (a.companyId !== null && ids.has(a.companyId))) &&
          (!estados || estados.has(a.estado)) &&
          (f.esPaso === undefined || a.esPaso === f.esPaso) &&
          (!appts || (a.appointmentId !== null && appts.has(a.appointmentId))) &&
          (!f.pendientesOCerradasDesde || a.estado === "pendiente" || a.updatedAt.getTime() >= f.pendientesOCerradasDesde.getTime()) &&
          (!f.dueBefore || a.dueAt.getTime() < f.dueBefore.getTime()) &&
          (f.origen === undefined || a.origen === f.origen),
      )
      .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime() || a.id - b.id)
      .map((a) => ({ ...a }));
    return f.limit ? rows.slice(0, f.limit) : rows;
  }

  // ── corrida M: modelo del vehículo ──

  /** La medida que vale para cada vehículo (vehiculo/keys.ts medidaEfectiva), con la tabla de modelos leída una vez. */
  private medidaDe(): (v: FleetVehicle) => { medida: string | null; confianza: Confianza | null } {
    const plain = (v: FleetVehicle) => ({ medida: v.medidaProbable, confianza: v.medidaProbable ? v.confianza : null });
    if (!this.vehicleModels.size) return plain;
    const table = this.medidaTable();
    return (v) => {
      const m = this.vehicleModels.get(vPlacaKey(v.placa));
      if (!m) return plain(v);
      const mm = m.marcaKey ? table.get(`${m.marcaKey}|${m.modeloKey}`) : undefined;
      const e = medidaEfectiva({ medidaInferida: v.medidaProbable, confianzaInferida: v.confianza, medidaDeclarada: m.medida, medidaModelo: mm?.medidaOe ?? null, probable: m.probable });
      return { medida: e.medida, confianza: e.confianza };
    };
  }

  private medidaTable(): Map<string, ModeloMedida> {
    return new Map([...this.modeloMedidas.values()].map((m) => [`${m.marcaKey}|${m.modeloKey}`, m]));
  }

  async saveVehicleModels(rows: VehicleModelInput[], opts: { keepConfirmed?: boolean } = {}): Promise<{ saved: number; skipped: number }> {
    let saved = 0;
    let skipped = 0;
    // una por placa: la última gana
    const last = new Map<string, VehicleModelInput>();
    for (const r of rows) last.set(vPlacaKey(r.placa) || `?${last.size}`, r);
    for (const r of last.values()) {
      const key = vPlacaKey(r.placa);
      const modelo = cleanModelo(r.modelo);
      if (!key || !modelo) {
        skipped++;
        continue;
      }
      const prev = this.vehicleModels.get(key);
      const probable = r.probable ?? false;
      if (opts.keepConfirmed && prev && !prev.probable && probable) {
        skipped++;
        continue;
      }
      const at = r.at ?? new Date();
      // con medida o posición (lista del cliente) se guardan las dos; sin ellas se conservan las que había
      const detail = r.medida !== undefined || r.posicion !== undefined;
      this.vehicleModels.set(key, {
        placaKey: key,
        placa: r.placa.trim().toUpperCase(),
        marca: r.marca ? normMarca(r.marca) : null,
        marcaKey: vMarcaKey(r.marca),
        modelo,
        modeloKey: vModeloKey(modelo),
        origen: r.origen,
        probable,
        // la medida y la posición de la lista no se pierden si luego se corrige solo el modelo
        medida: detail ? canonicalTyre(r.medida) : (prev?.medida ?? null),
        posicion: detail ? r.posicion?.trim().slice(0, 60) || null : (prev?.posicion ?? null),
        userId: r.userId ?? null,
        createdAt: prev?.createdAt ?? at,
        updatedAt: at,
      });
      saved++;
    }
    if (saved) this.changed();
    return { saved, skipped };
  }

  async listVehicleModels(placas: string[]): Promise<VehicleModel[]> {
    const keys = [...new Set(placas.map(vPlacaKey).filter(Boolean))].sort();
    return keys.flatMap((k) => {
      const m = this.vehicleModels.get(k);
      return m ? [{ ...m }] : [];
    });
  }

  async fleetModelView(companyId: number): Promise<FleetModelVehicle[]> {
    const table = this.medidaTable();
    const out: FleetModelVehicle[] = [];
    for (const key of this.fleetByCompany.get(companyId) ?? []) {
      const v = this.fleet.get(key)!;
      if (v.origen === "manual") continue;
      const m = this.vehicleModels.get(vPlacaKey(v.placa)) ?? null;
      const mm = m?.marcaKey ? table.get(`${m.marcaKey}|${m.modeloKey}`) : undefined;
      out.push({
        id: v.id,
        placa: v.placa,
        marca: v.marca ? normMarca(v.marca) || null : null,
        clase: v.clase,
        anio: v.anio,
        ejes: v.ejes,
        llantas: v.llantas,
        medidaInferida: v.medidaProbable,
        confianzaInferida: v.medidaProbable ? v.confianza : null,
        modelo: m ? { ...m } : null,
        medidaModelo: mm?.medidaOe ?? null,
      });
    }
    return out.sort((a, b) => a.placa.localeCompare(b.placa) || a.id - b.id);
  }

  async modelSuggestions(companyId: number): Promise<ModelSuggestion[]> {
    const want = new Set<string>();
    for (const key of this.fleetByCompany.get(companyId) ?? []) {
      const mk = vMarcaKey(this.fleet.get(key)?.marca);
      if (mk) want.add(mk);
    }
    if (!want.size) return [];
    const agg = new Map<string, { marcaKey: string; forms: Map<string, number>; vehiculos: number }>();
    const add = (mk: string, modeloK: string, modelo: string, n: number) => {
      const k = `${mk}|${modeloK}`;
      const e = agg.get(k) ?? { marcaKey: mk, forms: new Map<string, number>(), vehiculos: 0 };
      e.forms.set(modelo, (e.forms.get(modelo) ?? 0) + 1);
      e.vehiculos += n;
      agg.set(k, e);
    };
    for (const m of this.vehicleModels.values()) if (m.marcaKey && want.has(m.marcaKey)) add(m.marcaKey, m.modeloKey, m.modelo, 1);
    for (const m of this.modeloMedidas.values()) if (want.has(m.marcaKey)) add(m.marcaKey, m.modeloKey, m.modelo, 0);
    return modelSuggestionList([...agg.values()]);
  }

  async listModeloMedidas(): Promise<ModeloMedida[]> {
    return [...this.modeloMedidas.values()]
      .map((m) => ({ ...m, alternativas: [...m.alternativas] }))
      .sort((a, b) => a.marcaKey.localeCompare(b.marcaKey) || a.modeloKey.localeCompare(b.modeloKey) || a.id - b.id);
  }

  async saveModeloMedida(input: ModeloMedidaInput): Promise<ModeloMedida> {
    const mk = vMarcaKey(input.marca);
    const modelo = cleanModelo(input.modelo);
    const medida = canonicalTyre(input.medidaOe);
    if (!mk || !modelo || !medida) throw new Error("Faltan la marca, el modelo o una medida válida");
    const at = input.at ?? new Date();
    const prev = [...this.modeloMedidas.values()].find((m) => m.marcaKey === mk && m.modeloKey === vModeloKey(modelo));
    const id = prev?.id ?? Math.max(0, ...this.modeloMedidas.keys()) + 1;
    const row: ModeloMedida = {
      id,
      marca: normMarca(input.marca),
      marcaKey: mk,
      modelo,
      modeloKey: vModeloKey(modelo),
      medidaOe: medida,
      alternativas: altList(input.alternativas, medida),
      fuente: input.fuente?.trim() || null,
      updatedBy: input.userId ?? null,
      createdAt: prev?.createdAt ?? at,
      updatedAt: at,
    };
    this.modeloMedidas.set(id, row);
    this.changed();
    return { ...row, alternativas: [...row.alternativas] };
  }

  async deleteModeloMedida(id: number): Promise<boolean> {
    const ok = this.modeloMedidas.delete(id);
    if (ok) this.changed();
    return ok;
  }

  async companiesWithModel(marcaKey: string, modeloKey: string): Promise<number[]> {
    const placas = new Set([...this.vehicleModels.values()].filter((m) => m.marcaKey === marcaKey && m.modeloKey === modeloKey).map((m) => m.placaKey));
    if (!placas.size) return [];
    const ids = new Set<number>();
    for (const v of this.fleet.values()) if (placas.has(vPlacaKey(v.placa))) ids.add(v.companyId);
    return [...ids].sort((a, b) => a - b);
  }

  async modelStatsData(): Promise<ModelStatsData> {
    const table = this.medidaTable();
    const rows = new Map<string, ModelStatsData["rows"][number]>();
    const byCompany = new Map<number, number>();
    let total = 0;
    for (const v of this.fleet.values()) {
      if (v.origen === "manual") continue;
      total++;
      byCompany.set(v.companyId, (byCompany.get(v.companyId) ?? 0) + 1);
      const m = this.vehicleModels.get(vPlacaKey(v.placa));
      if (!m) continue;
      const mm = m.marcaKey ? table.get(`${m.marcaKey}|${m.modeloKey}`) : undefined;
      const k = [v.companyId, m.marca, m.marcaKey, m.modelo, m.modeloKey, v.medidaProbable].join("\u0000");
      const r = rows.get(k) ?? { companyId: v.companyId, marca: m.marca, marcaKey: m.marcaKey, modelo: m.modelo, modeloKey: m.modeloKey, medidaInferida: v.medidaProbable, medidaOe: mm?.medidaOe ?? null, alternativas: mm ? [...mm.alternativas] : [], vehiculos: 0 };
      r.vehiculos++;
      rows.set(k, r);
    }
    const ids = [...new Set([...rows.values()].map((r) => r.companyId))].sort((a, b) => a - b);
    const flotas = ids.map((id) => ({ companyId: id, razonSocial: this.companies.get(id)?.razonSocial ?? `#${id}`, vehiculos: byCompany.get(id) ?? 0 }));
    return { rows: [...rows.values()], totalVehiculos: total, flotas };
  }

  // ── corrida T (parte D): aviso antes de que venza un proceso en pausa ──

  async claimPauseNotice(input: PauseNoticeInput): Promise<PauseNotice | null> {
    const at = input.at ?? new Date();
    const k = pauseKey(input.phone, input.ref, input.pausedAt);
    const prev = this.pauseNotices.get(k);
    if (prev && !(prev.estado === "reintentar" || (prev.estado === "reservado" && at.getTime() - prev.updatedAt.getTime() > PAUSE_NOTICE_STALE_MS))) return null;
    const id = prev?.id ?? Math.max(0, ...[...this.pauseNotices.values()].map((r) => r.id)) + 1;
    const r: PauseNotice = prev
      ? { ...prev, estado: "reservado", intentos: prev.intentos + 1, venceAt: input.venceAt, updatedAt: at }
      : { id, phone: input.phone, userId: input.userId, ref: input.ref, pausedAt: input.pausedAt, venceAt: input.venceAt, estado: "reservado", canal: null, detalle: null, intentos: 1, createdAt: at, updatedAt: at };
    this.pauseNotices.set(k, r);
    this.changed();
    return { ...r };
  }

  async updatePauseNotice(id: number, patch: { estado?: PauseNoticeEstado; canal?: string | null; detalle?: string | null; at?: Date }): Promise<PauseNotice | null> {
    const hit = [...this.pauseNotices.entries()].find(([, r]) => r.id === id);
    if (!hit) return null;
    const next: PauseNotice = {
      ...hit[1],
      ...(patch.estado ? { estado: patch.estado } : {}),
      ...(patch.canal !== undefined ? { canal: patch.canal } : {}),
      ...(patch.detalle !== undefined ? { detalle: patch.detalle } : {}),
      updatedAt: patch.at ?? new Date(),
    };
    this.pauseNotices.set(hit[0], next);
    this.changed();
    return { ...next };
  }

  async getPauseNotice(phone: string, ref: string, pausedAt: string): Promise<PauseNotice | null> {
    const r = this.pauseNotices.get(pauseKey(phone, ref, pausedAt));
    return r ? { ...r } : null;
  }

  // ── corrida U: reparto de cartera ──

  async addReparto(input: CarteraRepartoInput): Promise<CarteraReparto> {
    const id = Math.max(0, ...this.repartos.keys()) + 1;
    const r: CarteraReparto = {
      id,
      vendedorUserId: input.vendedorUserId,
      createdBy: input.createdBy,
      companyIds: [...input.companyIds],
      origen: input.origen,
      criterios: input.criterios ?? null,
      createdAt: input.at ?? new Date(),
      deshechoAt: null,
      deshechoBy: null,
    };
    this.repartos.set(id, r);
    this.changed();
    return { ...r, companyIds: [...r.companyIds] };
  }

  async getReparto(id: number): Promise<CarteraReparto | null> {
    const r = this.repartos.get(id);
    return r ? { ...r, companyIds: [...r.companyIds] } : null;
  }

  async listRepartos(f: { vendedorUserId?: number; desde?: Date; limit?: number } = {}): Promise<CarteraReparto[]> {
    const rows = [...this.repartos.values()]
      .filter((r) => (f.vendedorUserId === undefined || r.vendedorUserId === f.vendedorUserId) && (!f.desde || r.createdAt.getTime() >= f.desde.getTime()))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id)
      .map((r) => ({ ...r, companyIds: [...r.companyIds] }));
    return f.limit !== undefined ? rows.slice(0, f.limit) : rows;
  }

  async markRepartoDeshecho(id: number, userId: number | null, at: Date): Promise<CarteraReparto | null> {
    const r = this.repartos.get(id);
    if (!r || r.deshechoAt) return null;
    const next: CarteraReparto = { ...r, deshechoAt: at, deshechoBy: userId };
    this.repartos.set(id, next);
    this.changed();
    return { ...next, companyIds: [...next.companyIds] };
  }

  // ── corrida T (parte C): no entendidos ──

  async addNoEntendido(input: NoEntendidoInput): Promise<NoEntendido> {
    const id = Math.max(0, ...this.noEntendidos.keys()) + 1;
    const r: NoEntendido = {
      id,
      userId: input.userId,
      phone: input.phone,
      texto: input.texto,
      voz: input.voz ?? false,
      transcripcion: input.transcripcion ?? false,
      paso: input.paso ?? null,
      intento: input.intento ?? 1,
      resolucion: input.resolucion,
      comando: input.comando ?? null,
      motivo: input.motivo ?? null,
      confirmado: null,
      ensenadoAt: null,
      ensenadoBy: null,
      ensenadoComo: null,
      createdAt: input.at ?? new Date(),
    };
    this.noEntendidos.set(id, r);
    this.changed();
    return { ...r };
  }

  async setNoEntendidoConfirmado(id: number, confirmado: boolean): Promise<NoEntendido | null> {
    const r = this.noEntendidos.get(id);
    if (!r || r.confirmado !== null) return null;
    const next = { ...r, confirmado };
    this.noEntendidos.set(id, next);
    this.changed();
    return { ...next };
  }

  async listNoEntendidos(f: { desde?: Date; limit?: number } = {}): Promise<NoEntendido[]> {
    const rows = [...this.noEntendidos.values()]
      .filter((r) => !f.desde || r.createdAt.getTime() >= f.desde.getTime())
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id)
      .map((r) => ({ ...r }));
    return f.limit !== undefined ? rows.slice(0, f.limit) : rows;
  }

  async markNoEntendidosEnsenados(ids: number[], input: { by: number | null; como: string; at: Date }): Promise<number> {
    let n = 0;
    for (const id of new Set(ids)) {
      const r = this.noEntendidos.get(id);
      if (!r) continue;
      this.noEntendidos.set(id, { ...r, ensenadoAt: input.at, ensenadoBy: input.by, ensenadoComo: input.como });
      n++;
    }
    if (n) this.changed();
    return n;
  }

  // ── corrida U (rendimiento): señales de etapa y de "Sin contactar" (en Postgres, una consulta; aquí, las lecturas de siempre) ──

  async listEtapaSenales(companyIds: number[]): Promise<EtapaSenales[]> {
    return etapaSenalesPorLecturas(this, companyIds);
  }

  async listSinContactoDatos(opts: { since: Date; ownerUserId?: number; companyIds?: number[] }): Promise<{ companies: Company[]; senales: SinContactoSenales[] }> {
    if (opts.companyIds && !opts.companyIds.length) return { companies: [], senales: [] };
    return sinContactoDatosPorLecturas(this, opts);
  }
}

/** Clave de la marca del aviso de un proceso en pausa (número en dígitos, referencia y hora de la pausa). */
function pauseKey(phone: string, ref: string, pausedAt: string): string {
  return `${phone.replace(/\D/g, "")}|${ref}|${pausedAt}`;
}
