/**
 * Datos del portal comercial: empresas del padrón MTC, su flota, ventas, usuarios/sesiones y el CRM (contactos,
 * oportunidades con historial de etapas, actividades y citas).
 *
 * Dos implementaciones con el mismo comportamiento: Postgres (pg-portal-store.ts) y JSON/en memoria (json-portal-store.ts).
 * La interfaz está partida por área (CompanyRepo, SalesRepo, ...): las fases B (bot) y C (tablero, crédito, encuesta)
 * añaden un repo nuevo y lo suman a `PortalStore` sin tocar los existentes.
 *
 * Convenciones: tipos en camelCase; marcas de tiempo como `Date`; fechas de calendario (ventas, cierre esperado) como
 * texto `AAAA-MM-DD`; RUC y números de WhatsApp solo dígitos.
 */
import type { StageId } from "../stages";

export type Sector = "carga" | "pasajeros" | "mixto";
export type Temperatura = "caliente" | "tibio" | "frio";
/** carga / pasajeros: padrón MTC. manual (corrida J): vehículo cargado a mano en la ficha; el import del MTC no lo toca. */
export type FleetOrigen = "carga" | "pasajeros" | "manual";
/** De dónde salió la empresa: padrón MTC (import) o creada a mano (corrida J, `nueva empresa` / "Agregar empresa"). */
export type CompanyOrigen = "mtc" | "manual";
export type Confianza = "alta" | "media" | "baja";
export type UserRole = "vendedor" | "supervisor" | "tecnico" | "admin";

/** Fecha de calendario "AAAA-MM-DD". */
export type IsoDate = string;

// ── Empresas y flota ──

export interface Company {
  id: number;
  ruc: string;
  razonSocial: string;
  sector: Sector | null;
  /** Departamento principal (donde está la mayor parte de la flota). */
  departamento: string | null;
  unidades: number;
  llantasPiso: number;
  antiguedadMedia: number | null;
  esCliente: boolean;
  ownerUserId: number | null;
  temperatura: Temperatura | null;
  /** Puntaje de atractivo 0–100 (corrida G, `npm run portal:recalc-score`); null = aún no calculado. */
  score: number | null;
  /** Nivel A/B/C del puntaje (percentil y frenos). Opcional en objetos armados a mano; los stores siempre lo traen. */
  nivel?: Nivel | null;
  /** Aporte de cada factor y frenos aplicados (de aquí sale la explicación). */
  scoreDetalle?: ScoreDetail | null;
  scoreAt?: Date | null;
  /** Plazo de crédito habitual en días (fase B lo propone al cotizar). */
  creditTermsDays: number | null;
  /**
   * Corrida J: "manual" = creada a mano (no está en el padrón: su flota no viene del MTC); al aparecer su RUC en el padrón
   * se fusiona y pasa a "mtc". Opcional en objetos armados a mano; los stores siempre lo traen.
   */
  origen?: CompanyOrigen;
  /** Corrida J: quién la creó a mano (null en las del padrón). */
  createdBy?: number | null;
  /**
   * Corrida K: provincia y distrito principales (los más frecuentes de su flota de pasajeros: el padrón de carga solo trae
   * departamento) y dirección escrita a mano en el portal ("Agregar dirección"; el padrón no la trae). Opcionales en objetos
   * armados a mano; los stores siempre los traen (null si no hay).
   */
  provincia?: string | null;
  distrito?: string | null;
  direccion?: string | null;
  /**
   * Corrida P: coordenadas del centro de compra principal (si se capturaron). companies.direccion refleja la dirección de
   * ese lugar al marcarlo; con coordenadas, "Cómo llegar" va al punto exacto. Opcionales en objetos armados a mano.
   */
  centroLat?: number | null;
  centroLng?: number | null;
  /** Corrida P: tipo de cliente confirmado por alguien (null = sin confirmar: se muestra el sugerido). */
  tipoCliente?: TipoCliente | null;
  tipoClienteBy?: number | null;
  tipoClienteAt?: Date | null;
  /**
   * Corrida U: sector del cliente (rubro: minería, construcción…; ids de config/portal.json → sector.lista). No es `sector`
   * (carga / pasajeros / mixto del padrón). El sugerido lo calcula `npm run portal:sector-sugerir` con su motivo; el
   * confirmado lo pone alguien (ficha o bot) y manda. Ver sector/sector.ts sectorDe. Opcionales en objetos armados a mano.
   */
  sectorSugerido?: string | null;
  sectorSugeridoMotivo?: string | null;
  sectorConfirmado?: string | null;
  sectorConfirmadoBy?: number | null;
  sectorConfirmadoAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Corrida U: sugerencia de sector de una empresa (sector null: sin evidencia, "Sin clasificar"). */
export interface SectorSugeridoInput {
  companyId: number;
  sector: string | null;
  motivo: string | null;
}

/** Corrida P: tipo de cliente (sin_clasificar = nadie lo confirmó y no hay sugerencia). */
export const TIPOS_CLIENTE = ["flota", "revendedor", "leasing", "taller", "ocasional", "sin_clasificar"] as const;
export type TipoCliente = (typeof TIPOS_CLIENTE)[number];

/** Corrida J: empresa creada a mano (fuera del padrón). Queda asignada a `createdBy`. */
export interface ManualCompanyInput {
  ruc: string;
  razonSocial: string;
  sector: Sector | null;
  departamento: string | null;
  unidades?: number | null;
  createdBy: number;
}

/** Corrida J: vehículo cargado a mano en la ficha (marca, clase, ejes, llantas, medida y placa). */
export interface ManualVehicleInput {
  placa: string;
  marca: string | null;
  clase: string | null;
  ejes: number | null;
  llantas: number | null;
  /** Medida declarada (canónica, "295/80R22.5"); se guarda como medida_probable con confianza alta. */
  medida: string | null;
  anio?: number | null;
}

export type ManualVehicleResult = { ok: true; vehicle: FleetVehicle; updated: boolean } | { ok: false; reason: "otra_empresa"; companyId: number };

/**
 * Lo que trae el import del padrón. Al reimportar (mismo RUC) se actualizan solo estos campos: es_cliente, dueño,
 * temperatura, score y crédito, que se trabajan en el portal, se conservan.
 */
export interface CompanyInput {
  ruc: string;
  razonSocial: string;
  sector?: Sector | null;
  departamento?: string | null;
  unidades?: number;
  llantasPiso?: number;
  antiguedadMedia?: number | null;
  /** Corrida K: provincia y distrito principales (solo el padrón de pasajeros los trae). */
  provincia?: string | null;
  distrito?: string | null;
}

export type CompanyPatch = Partial<
  Pick<
    Company,
    "razonSocial" | "sector" | "departamento" | "unidades" | "llantasPiso" | "antiguedadMedia" | "esCliente" | "ownerUserId" | "temperatura" | "score" | "creditTermsDays" | "provincia" | "distrito" | "direccion" | "centroLat" | "centroLng"
  >
>;

export interface UpsertCompaniesResult {
  inserted: number;
  updated: number;
  /** RUC -> id, para enlazar la flota en el mismo import. */
  ids: Record<string, number>;
  /**
   * Corrida J: RUC de empresas creadas a mano que llegaron en este lote (se fusionaron con el padrón: pasan a origen "mtc";
   * dueño, contactos, actividad, oportunidades y vehículos cargados a mano se conservan). Solo si hubo alguna.
   */
  merged?: string[];
}

export interface FleetVehicle {
  id: number;
  companyId: number;
  placa: string;
  marca: string | null;
  clase: string | null;
  anio: number | null;
  /** Dato MTC. */
  ejes: number | null;
  /** Dato MTC. */
  llantas: number | null;
  /** Corte del padrón del que salió `llantas` (p. ej. "20241231"); null si no se encontró. */
  llantasFuente: string | null;
  /** Kg. */
  pesoBruto: number | null;
  chasis: string | null;
  departamento: string | null;
  origen: FleetOrigen;
  /** Inferida (config/tyre-inference.json), no dato MTC. */
  medidaProbable: string | null;
  confianza: Confianza | null;
}

export type FleetVehicleInput = Omit<FleetVehicle, "id">;

export type FleetKey = Pick<FleetVehicle, "placa" | "origen">;

export type CompanyOrder = "atractivo" | "unidades" | "llantas" | "participacion";

export interface CompanySearch {
  /**
   * Texto libre: razón social sin tildes, mayúsculas, espacios ni signos ("z buss" = "ZBUSS"; varias palabras deben estar
   * todas) o inicio del RUC. Ver searchTerms() en shared.ts.
   */
  q?: string;
  departamento?: string[];
  /**
   * Corrida L: distrito (código INEI de 6 dígitos) por la ubicación efectiva (SUNAT si su domicilio está en el
   * departamento de la empresa, si no la del MTC). Con `departamento` va dentro de él.
   */
  distrito?: string;
  sector?: Sector[];
  minUnits?: number;
  maxUnits?: number;
  /** Marcas de vehículo (cualquiera de ellas; sin distinguir mayúsculas). */
  marcas?: string[];
  esCliente?: boolean;
  ownerUserId?: number;
  /** Niveles del puntaje (cualquiera de ellos). */
  nivel?: Nivel[];
  /** Por defecto "unidades" (Prospectos pasa "atractivo"). Con "atractivo", las empresas sin puntaje van al final. */
  orderBy?: CompanyOrder;
  /** 1 en adelante. */
  page?: number;
  pageSize?: number;
  /** Inicio de la ventana de participación; por defecto 12 meses antes de `now`. */
  since?: Date | IsoDate;
  now?: Date;
  /** true: cada fila trae `medidas` (lista de Prospectos). */
  withMedidas?: boolean;
  /** Corrida P: avance del paso 1 (cualquiera de ellos; ver centro/avance.ts avanceDe). */
  avance?: AvancePaso1[];
  /** Corrida P: tipo de cliente (el confirmado, o el sugerido con estas reglas; ver centro/tipo-cliente.ts tipoSugerido). */
  tipoCliente?: TipoClienteFiltro;
  /** Corrida U: sector del cliente efectivo (confirmado, si no el sugerido; "sin_clasificar" = ninguno de los dos). */
  sectorNegocio?: string[];
}

/** Corrida P: avance del paso 1 (centro/avance.ts AVANCES). */
export type AvancePaso1 = "sin_ubicar" | "oficina_visitada" | "centro_ubicado" | "decisor_identificado";

/** Corrida P: reglas del tipo sugerido (leasingRucs de sales; palabras y tope de líneas de config/sondeo.json). */
export interface TipoClienteReglas {
  leasingRucs: string[];
  revendedorPalabras: string[];
  ocasionalMaxLineas: number;
}

/** Corrida P: solo empresas cuyo tipo (confirmado, o sugerido si nadie lo confirmó) está en `tipos`. */
export interface TipoClienteFiltro {
  tipos: TipoCliente[];
  reglas: TipoClienteReglas;
}

/** Medida probable (inferida, config/tyre-inference.json) y cuántas unidades de la flota la llevan. */
export interface MedidaCount {
  medida: string;
  unidades: number;
}

export interface CompanyRow extends Company {
  /** Neumáticos vendidos a la empresa en la ventana (suma de `sales.cantidad`). */
  participacion: number;
  /** true si alguna venta demo entra en la cifra (la UI muestra "DEMO"). */
  participacionDemo: boolean;
  /** Con `withMedidas`: hasta 3 medidas probables de su flota, de más a menos unidades. */
  medidas?: MedidaCount[];
  /** Corrida L: lo de SUNAT (null si su RUC no se importó). Ubicación efectiva: ubicacionEfectiva() de sunat/ubicacion.ts. */
  sunat?: SunatBrief | null;
}

export interface CompanySearchResult {
  rows: CompanyRow[];
  total: number;
}

export interface MarcaCount {
  marca: string;
  vehiculos: number;
  empresas: number;
}

export interface DepartamentoCount {
  departamento: string;
  empresas: number;
}

/** Flota de una empresa agrupada por marca y clase. */
export interface FleetGroup {
  marca: string | null;
  clase: string | null;
  anioMin: number | null;
  anioMax: number | null;
  unidades: number;
  /** Suma de llantas (dato MTC) de las unidades que lo tienen. */
  llantas: number;
  /** Unidades con dato de llantas. */
  unidadesConLlantas: number;
  /** Medida probable más frecuente del grupo (inferida). */
  medidaProbable: string | null;
  /** Confianza más frecuente de esa medida. */
  confianza: Confianza | null;
}

export interface CompanyRepo {
  /**
   * Import del padrón. Corrida J: una empresa creada a mano con ese RUC se fusiona (origen pasa a "mtc"); los datos del
   * padrón mandan, salvo sector y departamento que, si el padrón no los trae, conservan lo cargado a mano.
   */
  upsertCompanies(batch: CompanyInput[]): Promise<UpsertCompaniesResult>;
  /**
   * Corrida J: crea la empresa a mano (origen "manual", dueño = quien la crea) en una sola operación; si el RUC ya existe
   * no toca nada y devuelve esa (`created` false).
   */
  createManualCompany(input: ManualCompanyInput): Promise<{ company: Company; created: boolean }>;
  getCompany(id: number): Promise<Company | null>;
  getCompanyByRuc(ruc: string): Promise<Company | null>;
  /** Las empresas de esos RUC que existen (una consulta; sin orden garantizado). */
  getCompaniesByRucs(rucs: string[]): Promise<Company[]>;
  updateCompany(id: number, patch: CompanyPatch): Promise<Company | null>;
  /**
   * userId null = liberar la empresa. Con `onlyIfOwner` (corrida H) solo cambia si el dueño actual es ese (null = sin
   * dueño), en una sola operación; si otro la tomó entretanto, no la toca y devuelve null.
   */
  setOwner(companyId: number, userId: number | null, opts?: { onlyIfOwner: number | null }): Promise<Company | null>;
  /** Corrida P: confirma el tipo de cliente (null: vuelve a "sin confirmar"). */
  setTipoCliente(companyId: number, tipo: TipoCliente | null, userId: number | null, at?: Date): Promise<Company | null>;
  /** Corrida U: confirma el sector del cliente (null: vuelve a "sin confirmar", se muestra el sugerido). */
  setSectorConfirmado(companyId: number, sector: string | null, userId: number | null, at?: Date): Promise<Company | null>;
  /** Corrida U: guarda el sector sugerido de esas empresas (`portal:sector-sugerir`); solo escribe las que cambian. Devuelve cuántas cambiaron. */
  setSectoresSugeridos(rows: SectorSugeridoInput[]): Promise<number>;
  searchCompanies(opts?: CompanySearch): Promise<CompanySearchResult>;
  /** Marcas de vehículo con conteo, de más a menos vehículos. */
  listMarcas(): Promise<MarcaCount[]>;
  listDepartamentos(): Promise<DepartamentoCount[]>;
  countCompanies(): Promise<number>;
}

/** Empresa con su flota contada por origen (recálculo del sector sin reimportar el padrón). */
export interface CompanyOriginCounts {
  companyId: number;
  ruc: string;
  razonSocial: string;
  sector: Sector | null;
  carga: number;
  pasajeros: number;
}

export interface FleetRepo {
  /** Inserta o actualiza por (placa, origen); reimportar no duplica. Una placa puede pasar a otra empresa. */
  upsertFleet(batch: FleetVehicleInput[]): Promise<{ inserted: number; updated: number }>;
  /** Deja como flota de la empresa exactamente `vehicles` (borra las que ya no están). */
  replaceFleet(companyId: number, vehicles: Omit<FleetVehicleInput, "companyId">[]): Promise<{ removed: number; upserted: number }>;
  /**
   * Poda por lotes (import del padrón): borra los vehículos de `companyIds` cuyo (placa, origen) no está en `keep`.
   * Llamar después de upsertFleet, que ya movió a su empresa actual las placas que cambiaron de dueño. Devuelve cuántos borró.
   * Corrida J: nunca borra los vehículos cargados a mano (origen "manual"); replaceFleet tampoco.
   */
  pruneFleet(companyIds: number[], keep: FleetKey[]): Promise<number>;
  /**
   * Corrida J: agrega (o actualiza, si la placa ya estaba cargada a mano en esa empresa) un vehículo cargado a mano. Si la
   * placa ya está cargada a mano en OTRA empresa no la mueve: { ok: false, reason: "otra_empresa" }.
   */
  addManualVehicle(companyId: number, vehicle: ManualVehicleInput): Promise<ManualVehicleResult>;
  /** Corrida J: borra un vehículo cargado a mano de esa empresa (los del padrón no). true si lo borró. */
  deleteManualVehicle(companyId: number, vehicleId: number): Promise<boolean>;
  listFleet(companyId: number): Promise<FleetVehicle[]>;
  /**
   * Corrida J: los vehículos de esas placas en todo el padrón (cualquier empresa), comparando sin guion, espacios ni
   * mayúsculas ("ABC-123" = "abc123"). Una placa puede salir dos veces (carga y pasajeros). Orden: placa, id.
   */
  findFleetByPlacas(placas: string[]): Promise<FleetVehicle[]>;
  /** Corrida J: los vehículos cargados a mano de la empresa (origen "manual"), por placa. */
  listManualVehicles(companyId: number): Promise<FleetVehicle[]>;
  /** Flota del padrón (corrida J: sin los vehículos cargados a mano, que la ficha muestra aparte). */
  fleetByBrand(companyId: number): Promise<FleetGroup[]>;
  countFleet(): Promise<number>;
  /** Todas las empresas (también las sin flota, con 0 y 0) con sus vehículos contados por origen; orden por id. */
  companyOriginCounts(): Promise<CompanyOriginCounts[]>;
}

// ── Ventas ──

export interface SaleInput {
  fecha: IsoDate;
  ruc: string;
  razonSocial?: string | null;
  medida?: string | null;
  marca?: string | null;
  diseno?: string | null;
  cantidad: number;
  precioUnitario?: number | null;
  total?: number | null;
  vendedor?: string | null;
  /** "excel", "odoo", "demo", ... */
  origen?: string | null;
  isDemo?: boolean;
  /** De dónde salió la carga, para no repetirla: "xlsx:<sha256 del archivo>". */
  sourceRef?: string | null;
  /** Detalle del reporte de Odoo (ventas-odoo); las ventas del formato simple no lo traen. */
  detalle?: SaleDetailInput | null;
}

/** Tipo de línea de una venta: solo `neumatico` cuenta para participación, "es cliente", consumo y puntaje. */
export type SaleLineType = "neumatico" | "servicio" | "otro";

/** Documento: las notas de crédito restan (cantidad y montos vienen ya con signo); las de débito no suman unidades. */
export type SaleDocType = "factura" | "boleta" | "nota_credito" | "nota_debito" | "otro";

/** Documento del cliente: RUC (11), DNI (8, persona natural: venta minorista) u otro (fila con advertencia). */
export type SaleClientDoc = "ruc" | "dni" | "otro";

/**
 * Tipos de servicio normalizados (ventas-odoo, punto 4). El contrato de neumáticos viene en tres componentes
 * (personal / insumos / equipos), cada uno con su tipo.
 */
export const SERVICE_TYPES = [
  "enllante",
  "desenllante",
  "balanceo",
  "alineamiento",
  "rotacion",
  "parchado",
  "cambio_neumaticos",
  "mantenimiento_correctivo",
  "reencauche",
  "contrato_personal",
  "contrato_insumos",
  "contrato_equipos",
  "software",
  "otros",
] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];

/**
 * Campos de una línea del reporte de Odoo. Montos y tipo de cambio tal como vienen en el archivo (no se recalculan); en
 * una nota de crédito van con signo negativo, igual que la cantidad. Costos, proveedor y margen son internos: los ven
 * vendedor, supervisor y admin, nunca un documento para el cliente.
 */
export interface SaleDetailInput {
  /** Clave estable de la línea: tipo de documento + N° + código de producto + n.º de aparición del código en el documento. */
  lineKey: string;
  tipoDoc: SaleDocType;
  documento: string;
  vencimiento?: IsoDate | null;
  moneda?: string | null;
  tipoCambio?: number | null;
  estadoSunat?: string | null;
  /** STATUS del reporte (columna del bloque COMPRA). */
  status?: string | null;
  ocOdoo?: string | null;
  /** "OC PROVEEDOR": en las notas de crédito trae "Reversión de: <factura>, <motivo>". */
  ocProveedor?: string | null;
  guia?: string | null;
  condVenta?: string | null;
  descripcion: string;
  codigoProducto?: string | null;
  tipoLinea: SaleLineType;
  tipoServicio?: ServiceType | null;
  docCliente: SaleClientDoc;
  vendedorUserId?: number | null;
  totalSinServ?: number | null;
  precioUnitarioUsd?: number | null;
  totalUsd?: number | null;
  costoUnitario?: number | null;
  costoTotal?: number | null;
  costoUnitarioUsd?: number | null;
  costoTotalUsd?: number | null;
  facturaProveedor?: string | null;
  proveedor?: string | null;
  monedaProveedor?: string | null;
  tipoCambioProveedor?: number | null;
  /** MARGEN tal como viene ("19.68%", "SERVICIO SIN COSTO") y su número (19.68) si lo tiene. */
  margen?: string | null;
  margenPct?: number | null;
  /** false: la línea no suma neumáticos (no es neumático, nota de débito, nota de crédito solo de monto, STATUS excluido). */
  cuentaUnidades: boolean;
  /** Venta anulada (ESTADO SUNAT o TIPO DOC; o un STATUS de sales.excludeStatus): se guarda, pero no cuenta en nada. */
  excluida: boolean;
  /** Por qué se excluyó ("ESTADO SUNAT: Anulado", "TIPO DOC: Factura Anulada", "STATUS: …"); null si cuenta. */
  motivoExclusion?: string | null;
  /**
   * true: TOTAL VTA S/ (o VTA UND S/) venía en 0 con su par en dólares distinto de 0, y el monto en soles de `total` /
   * `precioUnitario` se calculó con el T.C. de la línea. Los valores del archivo quedan en totalOriginal / precioUnitarioOriginal.
   */
  montoCalculado?: boolean;
  totalOriginal?: number | null;
  precioUnitarioOriginal?: number | null;
  advertencia?: string | null;
  uploadId?: number | null;
}

/** Línea de venta guardada con su detalle de Odoo y el cliente final (leasing), si se asignó. */
export interface SaleDetail extends Required<Omit<SaleDetailInput, "uploadId">> {
  uploadId: number | null;
  /** Cliente final (leasing): la empresa del portal a la que se le atribuyen los neumáticos en lugar del banco. */
  clienteFinalCompanyId: number | null;
  clienteFinalRuc: string | null;
  clienteFinalAt: Date | null;
  clienteFinalBy: number | null;
  updatedAt: Date | null;
}

export interface Sale {
  id: number;
  fecha: IsoDate;
  ruc: string;
  razonSocial: string | null;
  medida: string | null;
  marca: string | null;
  diseno: string | null;
  cantidad: number;
  precioUnitario: number | null;
  total: number | null;
  vendedor: string | null;
  origen: string | null;
  isDemo: boolean;
  sourceRef: string | null;
  createdAt: Date;
  /** null en las ventas del formato simple y las demo. */
  detalle: SaleDetail | null;
}

export interface Participation {
  cantidad: number;
  demo: boolean;
}

/**
 * Ventas agregadas por (RUC, fecha, vendedor) en una ventana (tablero, bloque C2). `monto` = suma de `total` o, si falta,
 * `precioUnitario × cantidad`; las filas sin ninguno de los dos no suman monto y se cuentan en `sinMonto`.
 */
export interface SalesAggRow {
  ruc: string;
  fecha: IsoDate;
  /** Texto tal como llegó en la venta (sin normalizar); null si no tenía. */
  vendedor: string | null;
  /** Una razón social de las ventas del grupo (la mayor alfabéticamente). */
  razonSocial: string | null;
  cantidad: number;
  monto: number;
  /** Filas sin total ni precio unitario. */
  sinMonto: number;
  /** true si alguna venta del grupo es demo. */
  demo: boolean;
  filas: number;
}

export interface SalesRepo {
  insertSales(rows: SaleInput[]): Promise<number>;
  deleteDemoSales(): Promise<number>;
  /** Ventas ya guardadas con ese `sourceRef` y cuándo se cargó la primera (null si ninguna). */
  countSalesBySource(sourceRef: string): Promise<{ total: number; firstAt: Date | null }>;
  /** Ventas guardadas: total y cuántas son demo (pantalla "Subir ventas"). */
  countSales(): Promise<{ total: number; demo: number }>;
  /** Ventas del RUC desde `since` (inclusive), la más reciente primero. */
  salesByRuc(ruc: string, since?: Date | IsoDate): Promise<Sale[]>;
  /** RUC -> neumáticos vendidos desde `since`; solo trae los RUC con ventas. */
  participation(rucs: string[], since: Date | IsoDate): Promise<Record<string, Participation>>;
  /** Ventas con fecha entre `since` y `until` (ambas inclusive) agrupadas por (RUC, fecha, vendedor); sin orden garantizado. */
  salesAggregate(since: Date | IsoDate, until: Date | IsoDate): Promise<SalesAggRow[]>;
  /**
   * ventas-odoo: guarda líneas con `detalle.lineKey`; si la clave ya existe, actualiza todo menos el cliente final (una
   * carga posterior no lo borra). Las filas sin `detalle` se rechazan (usar insertSales).
   */
  upsertSaleLines(rows: SaleInput[]): Promise<{ inserted: number; updated: number }>;
  /** De estas claves, las que ya están guardadas. */
  existingSaleLineKeys(keys: string[]): Promise<Set<string>>;
  /** Líneas según el filtro, la más reciente primero (fecha, id). */
  querySales(filter: SalesQuery): Promise<Sale[]>;
  /**
   * Asigna (o quita, con `company: null`) el cliente final a todas las líneas de esos documentos del RUC del banco.
   * Devuelve las líneas cambiadas.
   */
  setClienteFinal(input: { bankRuc: string; documentos: string[]; company: { id: number; ruc: string } | null; userId: number | null }): Promise<number>;
  /** Resumen por RUC (al que cuentan las líneas): neumáticos netos, líneas, última fecha y una razón social. Sin demo. */
  salesByClient(): Promise<SalesClientRow[]>;
  recordSalesUpload(input: SalesUploadInput): Promise<SalesUpload>;
  listSalesUploads(limit?: number): Promise<SalesUpload[]>;
  /**
   * Corrida J, punto 5 (pantalla general de ventas): una página de líneas según el filtro, la más reciente primero
   * (fecha, id). Sin las excluidas (ventas anuladas). Pagina en la base: no trae las demás.
   */
  listSalesLines(filter: SalesListFilter, page: { limit: number; offset: number }): Promise<Sale[]>;
  /** Resumen del filtro (calculado en la base): líneas, neumáticos netos, totales S/ y US$, margen ponderado, clientes. */
  salesListSummary(filter: SalesListFilter): Promise<SalesListSummary>;
  /** Vista "Por cliente": una fila por RUC al que cuenta la línea (cliente final si lo hay), ordenada y paginada en la base. */
  salesListByClient(filter: SalesListFilter, opts: { sort: SalesClientSort; dir: "asc" | "desc"; limit: number; offset: number }): Promise<{ rows: SalesListClientRow[]; total: number }>;
  /** Marcas y vendedores distintos de las ventas (reales o demo), para los filtros; orden alfabético. */
  salesFilterOptions(demo: boolean): Promise<{ marcas: string[]; vendedores: string[] }>;
}

/**
 * Filtro de la pantalla general de ventas (/portal/ventas/lista). Todos los campos se combinan (y). Las líneas excluidas
 * (ventas anuladas) nunca salen.
 */
export interface SalesListFilter {
  /**
   * Texto libre: cada palabra tiene que aparecer (sin mayúsculas ni tildes) en la razón social, el RUC, el RUC o la razón
   * social del cliente final, el N° de documento (también sin ceros a la izquierda del correlativo), la descripción, la
   * marca, el diseño, la medida o el código del producto.
   */
  q?: string;
  /** Medida canónica (canonicalMedida). */
  medida?: string;
  /** Marca, sin distinguir mayúsculas. */
  marca?: string;
  tipoLinea?: SaleLineType;
  /** Vendedor tal como viene en la venta. */
  vendedor?: string;
  /** Fechas inclusive (AAAA-MM-DD). */
  desde?: IsoDate;
  hasta?: IsoDate;
  /** Solo líneas de estos RUC de documento (la pantalla pasa los de sales.leasingRucs para "solo leasing sin cliente final"). */
  docRucs?: string[];
  /** Solo líneas sin cliente final asignado. */
  sinClienteFinal?: boolean;
  /** true: solo las ventas demo; si no, solo las reales (nunca se mezclan). */
  demo?: boolean;
}

/**
 * Resumen de un filtro. Montos en soles (`total`, o precio × cantidad en las ventas sin total) y en dólares (`total_usd`
 * del reporte de Odoo): las notas de crédito restan porque vienen con signo.
 * Margen ponderado (en %, 2 decimales) = (Σ venta S/ − Σ costo S/) ÷ Σ venta S/ sobre las líneas con margen numérico en el
 * reporte y las notas de crédito (que revierten venta y costo, o solo venta si corrigen el monto). Equivale al margen de
 * cada línea ponderado por su venta en soles. Los servicios "SERVICIO SIN COSTO" no entran (darían 100 %). null si la
 * venta de esas líneas no es positiva.
 */
export interface SalesListSummary {
  lineas: number;
  neumaticos: number;
  totalPen: number;
  totalUsd: number;
  margenPct: number | null;
  clientes: number;
  notasCredito: number;
  /** Suma de las notas de crédito en soles (negativa). */
  notasCreditoPen: number;
}

export type SalesClientSort = "neumaticos" | "total" | "margen" | "ultima" | "cliente";

export interface SalesListClientRow {
  /** RUC al que cuentan las líneas (el del cliente final si se asignó). */
  ruc: string;
  /** Empresa del padrón con ese RUC (para enlazar su ficha), o null. */
  companyId: number | null;
  /** Razón social del padrón o, si no está, la mayor de sus documentos (sin las de leasing); null si no hay ninguna. */
  razonSocial: string | null;
  neumaticos: number;
  totalPen: number;
  totalUsd: number;
  margenPct: number | null;
  ultimaFecha: IsoDate;
  lineas: number;
}

export interface SalesQuery {
  /**
   * Líneas de estas empresas: RUC del documento o RUC del cliente final (una línea con cliente final sale en la ficha del
   * banco y en la de la empresa).
   */
  companyRucs?: string[];
  /** Solo por RUC del documento. */
  docRucs?: string[];
  documentos?: string[];
  /** Medida canónica (parseTyreSize().canonical). */
  medida?: string;
  tipoLinea?: SaleLineType[];
  /** Solo líneas sin cliente final. */
  sinClienteFinal?: boolean;
  /** Por defecto false: las líneas excluidas (ventas anuladas) no salen. */
  includeExcluded?: boolean;
  /** Por defecto false: las ventas demo no salen. */
  includeDemo?: boolean;
  /** Solo líneas con detalle de Odoo. */
  onlyDetailed?: boolean;
  limit?: number;
}

export interface SalesClientRow {
  ruc: string;
  razonSocial: string | null;
  docCliente: SaleClientDoc;
  /** Neumáticos netos (las notas de crédito ya restan). */
  neumaticos: number;
  lineas: number;
  ultimaFecha: IsoDate;
}

export interface SalesUploadInput {
  fileName: string;
  hash: string;
  formato: "odoo" | "simple";
  userId: number | null;
  userName: string | null;
  userRol: string | null;
  inserted: number;
  updated: number;
  /** Resumen de la vista previa (rango de fechas, líneas por tipo, ...), tal cual se mostró. */
  stats: Record<string, unknown>;
}

export interface SalesUpload extends SalesUploadInput {
  id: number;
  createdAt: Date;
}

// ── Usuarios y sesiones ──

export interface PortalUser {
  id: number;
  nombre: string;
  whatsapp: string | null;
  rol: UserRole;
  activo: boolean;
  createdAt: Date;
  /** Corrida J: correo para la invitación de calendario de las citas (null = sin correo; no se le envía). */
  email?: string | null;
  /** Corrida J: añadir a la cita los enlaces "Agregar a Outlook web" / "Agregar a Google Calendar" (apagado por defecto). */
  calendarLinks?: boolean;
}

export interface UserInput {
  nombre: string;
  /** Clave del upsert (solo dígitos). */
  whatsapp: string;
  rol: UserRole;
  activo?: boolean;
  /** Sin la clave (undefined) se conserva el que tenía; null lo borra. */
  email?: string | null;
  /** Sin la clave se conserva (por defecto false al crear). */
  calendarLinks?: boolean;
}

export interface LoginToken {
  tokenHash: string;
  userId: number;
  expiresAt: Date;
  /**
   * Hotfix login 2: con él se vuelve a armar el mismo enlace (token = HMAC(PORTAL_SESSION_SECRET, nonce)) para que `portal`
   * lo reenvíe en vez de crear otro. Los enlaces de antes no lo tienen.
   */
  nonce?: string | null;
}

/** El enlace vigente de un usuario que se puede reenviar (hotfix login 2). */
export interface CurrentLoginToken {
  tokenHash: string;
  nonce: string;
  expiresAt: Date;
}

export interface PortalSession {
  /** Hash del valor de la cookie. */
  id: string;
  userId: number;
  expiresAt: Date;
  createdAt: Date;
}

export interface UserRepo {
  upsertUser(input: UserInput): Promise<PortalUser>;
  getUser(id: number): Promise<PortalUser | null>;
  getUserByWhatsapp(whatsapp: string): Promise<PortalUser | null>;
  listUsers(): Promise<PortalUser[]>;
  saveLoginToken(token: LoginToken): Promise<void>;
  /**
   * Un solo uso: si el token existe, no venció y no se usó, lo marca usado y devuelve el userId; si no, null. Atómico.
   * (Primitiva de antes; desde el hotfix login 2 la entrada usa useLoginTokenIntoSession, reutilizable.)
   */
  consumeLoginToken(tokenHash: string, now: Date): Promise<number | null>;
  /** Hotfix login 2: el enlace más reciente del usuario, vigente y que se puede reenviar (con nonce); null si no hay. */
  currentLoginToken(userId: number, now: Date): Promise<CurrentLoginToken | null>;
  /** Hotfix login 2: alarga el vencimiento del enlace hasta `expiresAt` (nunca lo acorta). */
  extendLoginToken(tokenHash: string, expiresAt: Date): Promise<void>;
  /** Hotfix login 2: userId si el enlace existe y no venció (ni anulado); null si no. No lo gasta ni lo marca. */
  peekLoginToken(tokenHash: string, now: Date): Promise<number | null>;
  createSession(session: { id: string; userId: number; expiresAt: Date }): Promise<PortalSession>;
  /**
   * Entrada con el enlace: si existe y no venció (hotfix login 2: sirve las veces que haga falta hasta vencer; la primera
   * deja `used_at`), crea la sesión. En UNA operación confirmada antes de volver (Postgres: una transacción en una conexión
   * reservada). userId, o null si el enlace no existe, venció o fue anulado (entonces no hay sesión).
   */
  useLoginTokenIntoSession(tokenHash: string, now: Date, session: { id: string; expiresAt: Date }): Promise<number | null>;
  /** null si no existe o venció. */
  getSession(id: string, now: Date): Promise<PortalSession | null>;
  /** Corrida R: la sesión vigente y su usuario en una sola lectura (cada navegación del portal la paga). */
  getSessionWithUser(id: string, now: Date): Promise<{ session: PortalSession; user: PortalUser | null } | null>;
  /** Hotfix login 2: alarga la sesión hasta `expiresAt` (con el uso; nunca la acorta). */
  renewSession(id: string, expiresAt: Date): Promise<void>;
  deleteSession(id: string): Promise<void>;
  /** Hotfix login 2 (`cerrar portal`): borra todas las sesiones del usuario y anula sus enlaces vigentes. Cuántos. */
  revokeUserAccess(userId: number, now: Date): Promise<{ sessions: number; links: number }>;
}

// ── CRM ──

/** Corrida P: papel de una persona en la compra. */
export const PAPELES_COMPRA = ["decide", "influye", "usa", "compra", "paga"] as const;
export type PapelCompra = (typeof PAPELES_COMPRA)[number];

export interface Contact {
  id: number;
  companyId: number;
  nombre: string;
  cargo: string | null;
  telefono: string | null;
  email: string | null;
  notas: string | null;
  /** Corrida P: lugar de la empresa donde está (company_places.id). Opcional en objetos armados a mano. */
  lugarId?: number | null;
  /** Corrida P: papeles en la compra (uno o varios). */
  papeles?: PapelCompra[];
  /** Corrida P: el decisor principal (uno por empresa; setDecisorPrincipal). */
  decisorPrincipal?: boolean;
  createdBy: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ContactInput {
  companyId: number;
  nombre: string;
  cargo?: string | null;
  telefono?: string | null;
  email?: string | null;
  notas?: string | null;
  lugarId?: number | null;
  papeles?: PapelCompra[];
  createdBy?: number | null;
}

export type ContactPatch = Partial<Pick<Contact, "nombre" | "cargo" | "telefono" | "email" | "notas" | "lugarId" | "papeles">>;

export interface ContactRepo {
  addContact(input: ContactInput): Promise<Contact>;
  getContact(id: number): Promise<Contact | null>;
  listContacts(companyId: number): Promise<Contact[]>;
  /** Corrida P: contactos de varias empresas (listas, tablero, exportación). Sin `companyIds`: todos. */
  listContactsFor(companyIds?: number[]): Promise<Contact[]>;
  updateContact(id: number, patch: ContactPatch): Promise<Contact | null>;
  /** Corrida P: marca a una persona como decisor principal (y le añade el papel "decide"); quita la marca a las demás de su empresa. null: ninguna. */
  setDecisorPrincipal(companyId: number, contactId: number | null): Promise<Contact | null>;
  deleteContact(id: number): Promise<boolean>;
  /**
   * Corrida P: une la persona `dropId` en `keepId` (misma empresa): suma papeles y la marca de decisor principal, pasa sus
   * encuestas a `keepId` y la borra. Los demás datos los une antes el servicio (centro/duplicados.ts). null si no se puede.
   */
  mergeContacts(keepId: number, dropId: number): Promise<Contact | null>;
}

// ── Corrida P: lugares de la empresa y centro de compra ──

export const TIPOS_LUGAR = ["oficina", "patio", "taller", "base", "otro"] as const;
export type PlaceTipo = (typeof TIPOS_LUGAR)[number];
/** De dónde salió: domicilio fiscal o local anexo de SUNAT, escrito, "Estoy aquí", ubicación de WhatsApp, o la dirección de operación de antes. */
export type PlaceOrigen = "fiscal" | "anexo" | "escrito" | "ubicacion" | "whatsapp" | "operacion" | "voz";

export interface CompanyPlace {
  id: number;
  companyId: number;
  tipo: PlaceTipo;
  /** Nombre corto opcional ("Base Lurín"). */
  nombre: string | null;
  direccion: string | null;
  distrito: string | null;
  /** Nota de referencia ("portón azul frente al grifo"). */
  referencia: string | null;
  /** Unidades que hay ahí (opcional). */
  unidades: number | null;
  lat: number | null;
  lng: number | null;
  origen: PlaceOrigen;
  sunatLocalId: number | null;
  esCentro: boolean;
  /** Uno por empresa: el que usan "Cómo llegar", la planificación por zona y la ficha. */
  centroPrincipal: boolean;
  /** Última visita registrada en este lugar (una visita a un lugar que no es centro marca "Oficina visitada"). */
  visitadoAt: Date | null;
  createdBy: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PlaceInput {
  companyId: number;
  tipo: PlaceTipo;
  nombre?: string | null;
  direccion?: string | null;
  distrito?: string | null;
  referencia?: string | null;
  unidades?: number | null;
  lat?: number | null;
  lng?: number | null;
  origen: PlaceOrigen;
  sunatLocalId?: number | null;
  /** Marcarlo como centro de compra al crearlo (si es el primero de la empresa, queda como principal). */
  esCentro?: boolean;
  createdBy?: number | null;
}

export type PlacePatch = Partial<Pick<CompanyPlace, "tipo" | "nombre" | "direccion" | "distrito" | "referencia" | "unidades" | "lat" | "lng" | "esCentro">>;

/** Resumen por empresa para el avance del paso 1 (solo empresas con algún lugar o persona). */
export interface CentroResumen {
  companyId: number;
  lugares: number;
  centros: number;
  /** El lugar principal (id) o null. */
  centroPrincipalId: number | null;
  /** Hay una visita registrada en un lugar que no es centro de compra. */
  oficinaVisitada: boolean;
  /** Fecha de la última visita registrada en un lugar (cualquiera). */
  ultimaVisitaLugarAt: Date | null;
  personas: number;
  /** Hay una persona con papel "decide" o marcada como decisor principal. */
  decisor: boolean;
  /** Hay un decisor principal marcado. */
  decisorPrincipal: boolean;
}

export interface PlaceRepo {
  addPlace(input: PlaceInput): Promise<CompanyPlace>;
  getPlace(id: number): Promise<CompanyPlace | null>;
  /** Lugares de una empresa: el centro principal primero, luego los centros, luego por id. */
  listPlaces(companyId: number): Promise<CompanyPlace[]>;
  /** Lugares de varias empresas (sin `companyIds`: todos), por empresa e id. */
  listPlacesFor(companyIds?: number[]): Promise<CompanyPlace[]>;
  /**
   * Edita un lugar. Quitar esCentro al principal le quita también la marca de principal (y la pasa al centro más antiguo
   * que quede, si hay). Si es el principal, companies.direccion / centro_lat / centro_lng se actualizan.
   */
  updatePlace(id: number, patch: PlacePatch): Promise<CompanyPlace | null>;
  /**
   * Marca el lugar como centro de compra principal de su empresa (y centro); los demás dejan de ser principal (siguen como
   * centro). Copia su dirección (si tiene) y coordenadas a companies.direccion / centro_lat / centro_lng.
   */
  setCentroPrincipal(companyId: number, placeId: number): Promise<CompanyPlace | null>;
  /** Registra una visita en el lugar (visitadoAt = at). */
  markPlaceVisited(placeId: number, at: Date): Promise<CompanyPlace | null>;
  /** Resumen del paso 1 de esas empresas (sin `companyIds`: todas las que tienen lugares o personas). */
  centroResumen(companyIds?: number[]): Promise<CentroResumen[]>;
  /**
   * Une el lugar `dropId` en `keepId` (misma empresa): las personas de ese lugar pasan a `keepId`, se conservan la marca
   * de centro (y de principal) y la última visita, y se borra. Los demás datos los une antes el servicio. null si no se puede.
   */
  mergePlaces(keepId: number, dropId: number): Promise<CompanyPlace | null>;
  /**
   * Corrida P (gestión): empresas con dueño en una consulta (tablero de los pasos 1 y 2, exportación). Con `ownerUserId`,
   * solo las de ese usuario. Por id.
   */
  listOwnedCompanies(ownerUserId?: number): Promise<Company[]>;
}

// ── Corrida P: sondeo (paso 2) ──

/** principal: el sondeo de flotas; revendedor: el juego corto de revendedores; oficina: el guion para recepción. */
export const JUEGOS_SONDEO = ["principal", "revendedor", "oficina"] as const;
export type SondeoJuego = (typeof JUEGOS_SONDEO)[number];
export const TIPOS_PREGUNTA = ["texto", "numero", "si_no", "opcion", "opciones", "medida", "marca"] as const;
export type SondeoTipo = (typeof TIPOS_PREGUNTA)[number];

export interface SondeoPregunta {
  id: number;
  juego: SondeoJuego;
  /**
   * Clave estable. Las sembradas tienen una conocida ("medidas", "marcas", "proveedor", "costo_km", "volumen", "operacion",
   * "servicio", "reencauche", "como_compran", "pago", "proxima_compra"); de ellas dependen Match Venta, la oportunidad y el
   * tablero. Las nuevas: "p<n>".
   */
  clave: string;
  texto: string;
  ayuda: string | null;
  tipo: SondeoTipo;
  /** Opciones (opcion / opciones). */
  opciones: string[];
  /** Unidad del número ("llantas al año"). */
  unidad: string | null;
  /** Pregunta de seguimiento en texto (si sí: "¿cuánto?"; "¿cada cuánto?"). null: no hay. */
  detalle: string | null;
  esClave: boolean;
  activa: boolean;
  orden: number;
  updatedBy: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SondeoPreguntaInput {
  juego: SondeoJuego;
  clave?: string;
  texto: string;
  ayuda?: string | null;
  tipo: SondeoTipo;
  opciones?: string[];
  unidad?: string | null;
  detalle?: string | null;
  esClave?: boolean;
  activa?: boolean;
  /** Sin orden: al final de su juego. */
  orden?: number;
  updatedBy?: number | null;
}

export type SondeoPreguntaPatch = Partial<Pick<SondeoPregunta, "texto" | "ayuda" | "tipo" | "opciones" | "unidad" | "detalle" | "esClave" | "activa" | "orden">> & { updatedBy?: number | null };

/** Valor de una respuesta según el tipo de su pregunta. `detalle`: la respuesta a la pregunta de seguimiento. */
export type SondeoValor =
  | { tipo: "texto"; texto: string }
  | { tipo: "numero"; numero: number; periodo?: "mes" | "anio" | null; detalle?: string | null }
  | { tipo: "si_no"; si: boolean; detalle?: string | null }
  | { tipo: "opcion"; opcion: string; detalle?: string | null }
  | { tipo: "opciones"; opciones: string[]; detalle?: string | null }
  | { tipo: "medida"; medidas: { medida: string; unidades: number | null }[] }
  | { tipo: "marca"; marcas: string[] };

/** portal (a mano), voz (nota de voz), bot (WhatsApp escrito), sistema (lo propuesto por el sistema y confirmado). */
export type SondeoOrigen = "portal" | "voz" | "bot" | "sistema";

export interface SondeoRespuesta {
  id: number;
  companyId: number;
  preguntaId: number;
  valor: SondeoValor;
  origen: SondeoOrigen;
  userId: number | null;
  createdAt: Date;
}

export interface SondeoRespuestaInput {
  companyId: number;
  preguntaId: number;
  valor: SondeoValor;
  origen: SondeoOrigen;
  userId?: number | null;
  createdAt?: Date;
}

export interface SondeoRepo {
  /** Preguntas en orden (juego, orden, id). Por defecto solo las activas. */
  listSondeoPreguntas(opts?: { juego?: SondeoJuego; incluirInactivas?: boolean }): Promise<SondeoPregunta[]>;
  getSondeoPregunta(id: number): Promise<SondeoPregunta | null>;
  addSondeoPregunta(input: SondeoPreguntaInput): Promise<SondeoPregunta>;
  updateSondeoPregunta(id: number, patch: SondeoPreguntaPatch): Promise<SondeoPregunta | null>;
  /** Reordena un juego: `ids` en el orden nuevo (orden = 1..n); las que no vienen quedan después, en su orden. */
  reorderSondeoPreguntas(juego: SondeoJuego, ids: number[], userId?: number | null): Promise<void>;
  /** Siembra las preguntas cuya (juego, clave) no existe; nunca toca las que ya están. Devuelve cuántas creó. */
  seedSondeoPreguntas(seeds: SondeoPreguntaInput[]): Promise<number>;
  /** Agrega respuestas (historial: nunca pisa; la vigente es la última de cada empresa y pregunta). */
  addSondeoRespuestas(rows: SondeoRespuestaInput[]): Promise<SondeoRespuesta[]>;
  /** Respuestas vigentes (la última por pregunta) de una empresa; con `historial`, todas (de la más nueva a la más vieja). */
  listSondeoRespuestas(companyId: number, opts?: { historial?: boolean }): Promise<SondeoRespuesta[]>;
  /** Respuestas vigentes de varias empresas (sin `companyIds`: todas). */
  listSondeoRespuestasFor(companyIds?: number[]): Promise<SondeoRespuesta[]>;
  /** Las empresas de esos ids que existen (una consulta; sin orden garantizado). La usa la oportunidad sugerida ("ya le ganamos clientes"). */
  getCompaniesByIds(ids: number[]): Promise<Company[]>;
}

export interface Opportunity {
  id: number;
  companyId: number;
  ownerUserId: number | null;
  etapa: StageId;
  probabilidad: number;
  montoEstimado: number | null;
  cierreEsperado: IsoDate | null;
  proximaAccion: string | null;
  proximaAccionAt: Date | null;
  quoteNumber: string | null;
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
  /** Corrida M: por qué se perdió o no tuvo interés (config proximaAccion.motivosPerdida). Opcional en objetos armados a mano. */
  motivoPerdida?: string | null;
}

export interface OpportunityInput {
  companyId: number;
  ownerUserId?: number | null;
  /** Por defecto "prospecto". */
  etapa?: StageId;
  montoEstimado?: number | null;
  cierreEsperado?: IsoDate | null;
  proximaAccion?: string | null;
  proximaAccionAt?: Date | null;
  quoteNumber?: string | null;
  /** Quién la crea (queda en el primer registro del historial). */
  createdBy?: number | null;
  /** Momento de creación / entrada en la primera etapa; por defecto ahora. */
  at?: Date;
}

/** La etapa se cambia solo con moveStage (guarda historial). */
export type OpportunityPatch = Partial<Pick<Opportunity, "ownerUserId" | "montoEstimado" | "cierreEsperado" | "proximaAccion" | "proximaAccionAt" | "quoteNumber" | "probabilidad" | "motivoPerdida">>;

export interface OpportunityFilter {
  ownerId?: number;
  companyId?: number;
  /** Corrida U: las de varias empresas en una consulta (vacío: ninguna). */
  companyIds?: number[];
  etapas?: StageId[];
  /** true = solo abiertas (sin closed_at); false = solo cerradas. */
  open?: boolean;
}

export interface StageHistoryEntry {
  id: number;
  opportunityId: number;
  etapa: StageId;
  enteredAt: Date;
  leftAt: Date | null;
  changedBy: number | null;
}

export interface OpportunityRepo {
  createOpportunity(input: OpportunityInput): Promise<Opportunity>;
  getOpportunity(id: number): Promise<Opportunity | null>;
  /** La abierta más reciente de la empresa (del dueño indicado, si se pasa). */
  getOpenOpportunity(companyId: number, ownerId?: number): Promise<Opportunity | null>;
  /**
   * La abierta más reciente de la empresa o, si no hay, una nueva con `input` (corrida H): en una sola operación, así
   * dos asignaciones a la vez (doble toque, dos instancias) no dejan dos oportunidades abiertas.
   */
  openOrCreateOpportunity(input: OpportunityInput): Promise<{ opportunity: Opportunity; created: boolean }>;
  /** Más reciente (updated_at) primero. */
  listOpportunities(filter?: OpportunityFilter): Promise<Opportunity[]>;
  /**
   * Cambia de etapa: cierra la fila abierta del historial (left_at = at), abre otra (entered_at = at), fija la probabilidad
   * de la etapa y closed_at (en etapas cerradas; se limpia si se reabre). Misma etapa = sin cambios. null si no existe.
   */
  moveStage(opportunityId: number, etapa: StageId, userId: number | null, at?: Date): Promise<Opportunity | null>;
  updateOpportunity(id: number, patch: OpportunityPatch): Promise<Opportunity | null>;
  /** Más antigua primero. */
  stageHistory(opportunityId: number): Promise<StageHistoryEntry[]>;
  /** Historial de varias oportunidades en una consulta (tablero); por oportunidad y, dentro, la más antigua primero. */
  stageHistoryFor(opportunityIds: number[]): Promise<StageHistoryEntry[]>;
}

export type ActivityTipo = "visita" | "llamada" | "nota" | "cotizacion" | "oc" | "cita" | (string & {});
export type ActivityCanal = "whatsapp" | "portal" | "voz" | (string & {});

export interface Activity {
  id: number;
  companyId: number;
  opportunityId: number | null;
  userId: number | null;
  tipo: ActivityTipo;
  texto: string;
  canal: ActivityCanal | null;
  data: Record<string, unknown> | null;
  occurredAt: Date;
  createdAt: Date;
}

export interface ActivityInput {
  companyId: number;
  opportunityId?: number | null;
  userId?: number | null;
  tipo: ActivityTipo;
  texto?: string;
  canal?: ActivityCanal | null;
  data?: Record<string, unknown> | null;
  /** Por defecto ahora. */
  occurredAt?: Date;
}

export interface ActivityFilter {
  companyId?: number;
  /** Corrida R: las de varias empresas en una consulta (vacío: ninguna). */
  companyIds?: number[];
  userId?: number;
  opportunityId?: number;
  /** occurred_at >= since */
  since?: Date;
  /** occurred_at < until */
  until?: Date;
  limit?: number;
}

export interface ActivityRepo {
  addActivity(input: ActivityInput): Promise<Activity>;
  /** Más reciente (occurred_at) primero. */
  listActivities(filter?: ActivityFilter): Promise<Activity[]>;
}

/** Corrida M: `no_realizada` (no fui) y `reprogramada` (se creó otra cita en su lugar; esta queda en el historial). */
export type AppointmentEstado = "programada" | "realizada" | "cancelada" | "no_realizada" | "reprogramada" | (string & {});

export interface Appointment {
  id: number;
  companyId: number;
  opportunityId: number | null;
  userId: number | null;
  startsAt: Date;
  lugar: string | null;
  conTecnico: boolean;
  notas: string | null;
  estado: AppointmentEstado;
  createdAt: Date;
}

export interface AppointmentInput {
  companyId: number;
  opportunityId?: number | null;
  userId?: number | null;
  startsAt: Date;
  lugar?: string | null;
  conTecnico?: boolean;
  notas?: string | null;
  estado?: AppointmentEstado;
}

export type AppointmentPatch = Partial<Pick<Appointment, "startsAt" | "lugar" | "conTecnico" | "notas" | "estado" | "opportunityId">>;

export interface AppointmentFilter {
  userId?: number;
  companyId?: number;
  /** Corrida R: las de varias empresas en una consulta (vacío: ninguna). */
  companyIds?: number[];
  /** starts_at >= from */
  from?: Date;
  /** starts_at < to */
  to?: Date;
  estado?: AppointmentEstado;
}

export interface AppointmentRepo {
  addAppointment(input: AppointmentInput): Promise<Appointment>;
  getAppointment(id: number): Promise<Appointment | null>;
  updateAppointment(id: number, patch: AppointmentPatch): Promise<Appointment | null>;
  /** La más próxima primero. */
  listAppointments(filter?: AppointmentFilter): Promise<Appointment[]>;
}

// ── Conversación del bot (fase B) ──

/**
 * Estado del portal en la conversación de WhatsApp de un usuario (paso pendiente: elegir empresa de una lista, confirmar
 * un reporte, preguntas del pedido...). Separado del estado del cotizador (`conversations`): el bot del portal lo
 * interpreta (src/lib/portal/bot/state.ts); el store solo lo guarda como JSON.
 */
export interface PortalConversation {
  /** Solo dígitos. */
  phone: string;
  state: Record<string, unknown>;
  updatedAt: Date;
}

export interface PortalConversationRepo {
  getPortalConversation(phone: string): Promise<PortalConversation | null>;
  /** null (o {}) borra el estado. */
  setPortalConversation(phone: string, state: Record<string, unknown> | null): Promise<void>;
}

// ── Vocabulario aprendido (fase B, voz) ──

/**
 * Término que el bot aprendió con `aprende X = Y`: `term` es como sale en la transcripción ("flama setenta y siete") y
 * `meaning` lo que significa ("Flama 77"). Único sin distinguir mayúsculas: volver a aprender el mismo término lo reemplaza.
 */
export interface VocabularyEntry {
  id: number;
  term: string;
  meaning: string;
  addedBy: number | null;
  createdAt: Date;
}

export interface VocabularyInput {
  term: string;
  meaning: string;
  addedBy?: number | null;
}

export interface VocabularyRepo {
  /** Más antiguo primero. */
  listVocabulary(): Promise<VocabularyEntry[]>;
  /** Inserta o, si el término ya existe (sin distinguir mayúsculas), actualiza su significado y quién lo añadió. */
  addVocabulary(input: VocabularyInput): Promise<VocabularyEntry>;
}

// ── corrida T (parte C): mensajes que las reglas no entendieron (intérprete con modelo y "enseñar") ──

/**
 * Qué resolvió el intérprete (bot/interprete): un comando del catálogo, la respuesta al paso en curso, una aclaración con
 * botones, fuera de tema, sugerencias por parecido (sin modelo), un término aprendido (vocabulario) o nada.
 */
export type NoEntendidoResolucion = "comando" | "respuesta" | "aclaracion" | "fuera_de_tema" | "sugerencias" | "aprendido" | "nada";

/** Un mensaje que las reglas del bot no entendieron (tabla bot_no_entendidos). */
export interface NoEntendido {
  id: number;
  userId: number | null;
  phone: string;
  texto: string;
  /** Llegó por nota de voz (texto = la transcripción). */
  voz: boolean;
  /** Parece un error de transcripción pura (dictado con un nombre parecido a uno conocido): se lista aparte. */
  transcripcion: boolean;
  /** Tipo del paso en curso, o null. */
  paso: string | null;
  /** Intento fallido seguido (1, 2…). */
  intento: number;
  resolucion: NoEntendidoResolucion;
  /** El comando (o la respuesta) que se propuso, tal como lo entiende el router. */
  comando: string | null;
  /** Por qué no hubo modelo o qué se descartó ("tiempo", "tope", "empresa no encontrada: …"). */
  motivo: string | null;
  /** El vendedor confirmó (Sí) o rechazó (No) lo propuesto; null = no se le preguntó o no respondió. */
  confirmado: boolean | null;
  ensenadoAt: Date | null;
  ensenadoBy: number | null;
  /** Lo que el administrador enseñó ("agenda", "ZBUSS"). */
  ensenadoComo: string | null;
  createdAt: Date;
}

export interface NoEntendidoInput {
  userId: number | null;
  phone: string;
  texto: string;
  voz?: boolean;
  transcripcion?: boolean;
  paso?: string | null;
  intento?: number;
  resolucion: NoEntendidoResolucion;
  comando?: string | null;
  motivo?: string | null;
  at?: Date;
}

export interface NoEntendidoRepo {
  addNoEntendido(input: NoEntendidoInput): Promise<NoEntendido>;
  /** Guarda si el vendedor confirmó lo propuesto (solo la primera vez: una respuesta repetida no lo cambia). */
  setNoEntendidoConfirmado(id: number, confirmado: boolean): Promise<NoEntendido | null>;
  /** El más reciente primero. */
  listNoEntendidos(filter?: { desde?: Date; limit?: number }): Promise<NoEntendido[]>;
  /** Marca esas filas como enseñadas (las ya enseñadas también se actualizan). Devuelve cuántas cambió. */
  markNoEntendidosEnsenados(ids: number[], input: { by: number | null; como: string; at: Date }): Promise<number>;
}

// Se suma a PortalStore por fusión de declaraciones (así no se toca su línea de `extends`, que comparten otras partes).
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface PortalStore extends NoEntendidoRepo {}

// ── Registro de transcripciones de voz (corrida F, punto 9: revisar los fallos del piloto con `npm run voice:review`) ──

/** Lo que el bot entendió de una nota de voz (para revisar desde consola; nunca en pantalla del portal). */
export interface VoiceUnderstood {
  /** Medidas canónicas que quedaron ("295/80R22.5"). */
  sizes: string[];
  quantities: number[];
  brand: string | null;
  design: string | null;
  customer: string | null;
  /** Lo que el bot tuvo que preguntar o no entendió ("medida «7 50 16»: 7.5R16 / 7.5-16", "sin medida"). */
  questions: string[];
  /** Lo corregido por parecido ("Fenix Way" -> Fenixway, "2 9 5 80 R 22.5" -> 295/80R22.5). */
  fixes: { from: string; to: string }[];
  /** El texto que se pasó al cotizador (si se llegó a armar). */
  text?: string | null;
}

/** ok = pasó al cotizador; pregunta = el bot preguntó (medida o cliente); fallo = no entendió la medida. */
export type VoiceOutcome = "ok" | "pregunta" | "fallo";

export interface VoiceTranscriptInput {
  phone: string;
  userId: number | null;
  /** cotizacion · medida (respuesta a "¿qué medida es?") · correccion · seguimiento (tras elegir cliente o medida). */
  context: string;
  transcript: string;
  understood: VoiceUnderstood;
  outcome: VoiceOutcome;
  createdAt?: Date;
}

export interface VoiceTranscript extends Required<Omit<VoiceTranscriptInput, "createdAt">> {
  id: number;
  createdAt: Date;
}

export interface VoiceTranscriptFilter {
  limit?: number;
  since?: Date;
  until?: Date;
  phone?: string;
  userId?: number;
  outcomes?: VoiceOutcome[];
}

export interface VoiceTranscriptRepo {
  logVoiceTranscript(input: VoiceTranscriptInput): Promise<void>;
  /** Más reciente primero. */
  listVoiceTranscripts(filter?: VoiceTranscriptFilter): Promise<VoiceTranscript[]>;
}

// ── Órdenes de compra y memoria del pedido por cliente (fase B, `oc`) ──

/**
 * Orden de compra que el vendedor recibió del cliente (`oc <empresa> [n°]`, con el PDF o la imagen adjunta o sin ella).
 * `data` = bytes en base64 (como quote_files). `status`: "recibida" al llegar; "pedido_generado" cuando el bot ya armó el
 * Excel para Patricia.
 */
export interface PurchaseOrder {
  id: number;
  companyId: number;
  opportunityId: number | null;
  userId: number | null;
  /** N° de OC del cliente ("4500123"). */
  numero: string | null;
  /** Cotización en la que se basa (número completo del cotizador). */
  quoteNumber: string | null;
  fileName: string | null;
  mimeType: string | null;
  data: string | null;
  status: string;
  createdAt: Date;
  /**
   * Corrida T (A): pedido aprobado por correo, sin OC todavía ("Aún no hay OC"). Queda por regularizar hasta que llega el
   * número (`oc <empresa> <n°>`): entonces `numero` y `regularizadaAt`. Quién aprobó y cuándo (AAAA-MM-DD), si se dijo.
   */
  porRegularizar: boolean;
  aprobadoPor: string | null;
  aprobadoEl: string | null;
  /** Respaldo del correo de aprobación (captura o PDF), en base64 como `data`. */
  respaldoFileName: string | null;
  respaldoMimeType: string | null;
  respaldoData: string | null;
  regularizadaAt: Date | null;
  /** El pedido generado (para el Excel actualizado y la lista del portal): `{ files: [{ fileName, data: PedidoData }] }`. */
  pedido: Record<string, unknown> | null;
}

export interface PurchaseOrderInput {
  companyId: number;
  opportunityId?: number | null;
  userId?: number | null;
  numero?: string | null;
  quoteNumber?: string | null;
  fileName?: string | null;
  mimeType?: string | null;
  data?: string | null;
  /** Por defecto "recibida". */
  status?: string;
  /** Por defecto ahora. */
  createdAt?: Date;
}

/** Una OC en un listado: sin `data` ni `respaldoData` (los archivos en base64 solo los trae getPurchaseOrder). */
export type PurchaseOrderSummary = Omit<PurchaseOrder, "data" | "respaldoData">;

export type PurchaseOrderPatch = Partial<
  Pick<
    PurchaseOrder,
    "opportunityId" | "numero" | "quoteNumber" | "fileName" | "mimeType" | "data" | "status" | "porRegularizar" | "aprobadoPor" | "aprobadoEl" | "respaldoFileName" | "respaldoMimeType" | "respaldoData" | "regularizadaAt" | "pedido"
  >
>;

export interface PurchaseOrderFilter {
  companyId?: number;
  /** Corrida R: los de varias empresas en una consulta (vacío: ninguno). */
  companyIds?: number[];
  userId?: number;
  status?: string;
  /** Corrida T (A): true = solo las aprobadas por correo que siguen sin OC (por_regularizar y sin regularizar). */
  porRegularizar?: boolean;
}

/**
 * Lo que el bot recuerda de un cliente para el pedido (direcciones, contacto, agencia y las últimas respuestas a las
 * preguntas). El store lo guarda como JSON; el bot lo interpreta (src/lib/portal/order/profile.ts).
 */
export interface CompanyOrderProfile {
  companyId: number;
  data: Record<string, unknown>;
  updatedAt: Date;
}

export interface PurchaseOrderRepo {
  addPurchaseOrder(input: PurchaseOrderInput): Promise<PurchaseOrder>;
  getPurchaseOrder(id: number): Promise<PurchaseOrder | null>;
  updatePurchaseOrder(id: number, patch: PurchaseOrderPatch): Promise<PurchaseOrder | null>;
  /** Más reciente primero. Sin `data` (el archivo): para eso, getPurchaseOrder. */
  listPurchaseOrders(filter?: PurchaseOrderFilter): Promise<PurchaseOrderSummary[]>;
  getOrderProfile(companyId: number): Promise<CompanyOrderProfile | null>;
  /** Reemplaza el perfil completo (quien llama mezcla con el anterior). */
  setOrderProfile(companyId: number, data: Record<string, unknown>): Promise<CompanyOrderProfile>;
}

// ── Crédito (fase C, bloque C4) ──

/** Estados de la evaluación crediticia; transiciones válidas en src/lib/portal/credit/states.ts. */
export type CreditEstado = "sin_evaluar" | "en_evaluacion" | "aprobado" | "observado" | "rechazado";

/**
 * Evaluación crediticia de una empresa (tabla company_credit, una fila por empresa). Sin fila = `sin_evaluar`.
 * Sin el PDF del reporte (base64): ese solo lo trae getCreditPdf; aquí van su nombre y tipo.
 */
export interface CompanyCredit {
  companyId: number;
  estado: CreditEstado;
  /** Calificación del reporte tal como la da la fuente ("A", "Normal", "CPP"...). */
  calificacion: string | null;
  /** Línea aprobada. */
  linea: number | null;
  /** "USD" | "PEN". */
  moneda: string | null;
  /** Plazo aprobado en días. */
  plazoDias: number | null;
  /** De dónde salió la evaluación ("manual", "Equifax (reporte en PDF)", ...). */
  fuente: string | null;
  consultadoAt: Date | null;
  consultadoPor: number | null;
  pdfName: string | null;
  pdfMime: string | null;
  notas: string | null;
  updatedAt: Date;
  updatedBy: number | null;
}

/** El PDF del reporte adjunto (data = bytes en base64). */
export interface CreditPdf {
  name: string;
  mime: string;
  data: string;
}

/**
 * Lo que se guarda: la evaluación completa (los campos ausentes quedan null). `pdf`: undefined = se conserva el adjunto,
 * null = se quita, objeto = se reemplaza.
 */
export interface CreditSaveInput {
  estado: CreditEstado;
  calificacion?: string | null;
  linea?: number | null;
  moneda?: string | null;
  plazoDias?: number | null;
  fuente?: string | null;
  consultadoAt?: Date | null;
  consultadoPor?: number | null;
  notas?: string | null;
  pdf?: CreditPdf | null;
}

/** Cambio de un campo en el historial: [antes, después] (fechas como texto ISO; el PDF por su nombre). */
export type CreditChanges = Record<string, [unknown, unknown]>;

export interface CreditHistoryEntry {
  id: number;
  companyId: number;
  /** null si la empresa no tenía fila (equivale a sin_evaluar). */
  estadoAnterior: CreditEstado | null;
  estadoNuevo: CreditEstado;
  cambios: CreditChanges;
  userId: number | null;
  createdAt: Date;
}

export interface CreditRepo {
  /** null si la empresa nunca se evaluó (= sin_evaluar). Sin el PDF. */
  getCredit(companyId: number): Promise<CompanyCredit | null>;
  getCreditPdf(companyId: number): Promise<CreditPdf | null>;
  /**
   * Guarda la evaluación y, en la misma operación (transacción en Postgres), una fila de historial con los campos que
   * cambiaron. Sin cambios = no escribe nada (`entry` null). No valida transiciones: eso lo hace src/lib/portal/credit.
   */
  saveCredit(companyId: number, input: CreditSaveInput, userId: number | null, at?: Date): Promise<{ credit: CompanyCredit; entry: CreditHistoryEntry | null }>;
  /** Más reciente primero. */
  creditHistory(companyId: number): Promise<CreditHistoryEntry[]>;
}

// ── Encuesta de satisfacción (fase C, bloque C3) ──

/** pendiente = creada, aún no entregada; enviada = correo enviado o enlace entregado al vendedor; vencida = pasó expires_at o falló el envío. */
export type SurveyEstado = "pendiente" | "enviada" | "respondida" | "vencida";
/** email = correo directo al contacto; whatsapp_vendedor = el vendedor reenvía el enlace; manual = botón de la ficha (copiar enlace). */
export type SurveyCanal = "email" | "whatsapp_vendedor" | "manual";

/** Encuesta: solo se guarda el sha256 del token del enlace (/encuesta/<token>); el token no se puede recuperar. */
export interface Survey {
  id: number;
  companyId: number;
  contactId: number | null;
  tokenHash: string;
  estado: SurveyEstado;
  canal: SurveyCanal;
  createdBy: number | null;
  enviadaAt: Date | null;
  respondidaAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
  /** Corrida M: firma con que salió ("Dpto. de Postventa · 360 Tyres"); null = antes de la corrida M. */
  firma?: string | null;
  /** Corrida M: vendedor dueño de la empresa al crearla (a quién se atribuye la calificación de la atención). */
  vendedorId?: number | null;
}

export interface SurveyInput {
  companyId: number;
  contactId?: number | null;
  tokenHash: string;
  canal: SurveyCanal;
  createdBy?: number | null;
  expiresAt: Date;
  /** Por defecto ahora. */
  createdAt?: Date;
  firma?: string | null;
  vendedorId?: number | null;
}

export interface SurveyAnswerInput {
  /** Recomendación 0–10. */
  nps: number;
  /** Ids de src/lib/portal/survey/questions.ts (hasta 3). */
  valora: string[];
  /** Satisfacción con la última entrega 1–5. */
  satisfaccionEntrega: number | null;
  mejorar: string | null;
  /** ¿Podemos citar su experiencia como referencia? */
  referencia: boolean | null;
  /** Corrida M: "¿Cómo califica la atención de su asesor comercial?" 1–5 (opcional; null = no respondió o es anterior). */
  atencion?: number | null;
  /** Si 4–5: qué destaca (ids de survey/atencion.ts, hasta 2). */
  atencionDestaca?: string[];
  /** Si 1–3: qué debería mejorar (hasta 2) y una línea libre. */
  atencionMejorar?: string[];
  atencionComentario?: string | null;
  /** Respuesta de prueba (sesión del portal o ?prueba=1): no cuenta en resultados ni dispara avisos. */
  esPrueba?: boolean;
  pruebaMotivo?: string | null;
}

export interface SurveyAnswer extends SurveyAnswerInput {
  id: number;
  surveyId: number;
  createdAt: Date;
}

/** Respuesta con los datos de su encuesta (ficha y tablero). */
export interface SurveyResponse extends SurveyAnswer {
  companyId: number;
  contactId: number | null;
  canal: SurveyCanal;
  /** Corrida M: de la encuesta (ver Survey). */
  firma?: string | null;
  vendedorId?: number | null;
  /** Cuándo se envió la encuesta (null si nunca se marcó enviada). */
  enviadaAt?: Date | null;
}

export interface SurveyFilter {
  companyId?: number;
  /** Solo empresas cuyo dueño actual es este usuario. */
  ownerUserId?: number;
  /** created_at >= since (encuestas) / created_at de la respuesta >= since (respuestas). */
  since?: Date;
  limit?: number;
  /** Respuestas: por defecto false (las de prueba no salen). */
  incluirPruebas?: boolean;
}

export type SurveyAnswerResult = { ok: true; survey: Survey; answer: SurveyAnswer } | { ok: false; reason: "no_existe" | "respondida" | "vencida" };

export interface SurveyRepo {
  /**
   * Crea la encuesta (estado pendiente). Con `onlyIfNoneSince`, de forma atómica (bloqueo por empresa en Postgres) no crea
   * nada y devuelve null si la empresa ya tiene una encuesta desde esa fecha que cuente (ver `surveyCounts`).
   */
  createSurvey(input: SurveyInput, opts?: { onlyIfNoneSince?: Date }): Promise<Survey | null>;
  getSurvey(id: number): Promise<Survey | null>;
  getSurveyByTokenHash(tokenHash: string): Promise<Survey | null>;
  /** Más reciente primero. */
  listSurveys(filter?: SurveyFilter): Promise<Survey[]>;
  /** pendiente -> enviada (enviada_at = at, y canal si se pasa). null si no existe. */
  markSurveySent(id: number, at: Date, canal?: SurveyCanal): Promise<Survey | null>;
  /** pendiente/enviada -> vencida (no toca las respondidas). null si no existe. */
  expireSurvey(id: number): Promise<Survey | null>;
  /**
   * Una sola respuesta, atómica: solo si la encuesta está pendiente/enviada y no venció; guarda la respuesta y la marca
   * respondida en la misma operación (transacción en Postgres). Si no, dice por qué.
   */
  answerSurvey(surveyId: number, answer: SurveyAnswerInput, now: Date): Promise<SurveyAnswerResult>;
  /** Respuestas (más reciente primero) con su empresa. */
  listSurveyResponses(filter?: SurveyFilter): Promise<SurveyResponse[]>;
}

/** Corrida M: respuesta de encuesta (de entrega o de valor) vista por un usuario. */
export type SurveySeenKind = "entrega" | "valor";
export interface SurveySeenRef {
  kind: SurveySeenKind;
  responseId: number;
}

/** Corrida M: respuestas vistas por usuario y ajustes del portal editables sin desplegar (clave -> JSON). */
export interface SurveyNoticeRepo {
  /** Marca vistas (idempotente: la primera fecha queda). */
  markSurveySeen(userId: number, refs: SurveySeenRef[], at?: Date): Promise<void>;
  /** De `refs`, las que este usuario ya vio. */
  listSurveySeen(userId: number, refs: SurveySeenRef[]): Promise<SurveySeenRef[]>;
  getPortalSetting(key: string): Promise<{ value: unknown; updatedBy: number | null; updatedAt: Date } | null>;
  setPortalSetting(key: string, value: unknown, userId: number | null, at?: Date): Promise<void>;
}

// ── Corrida S: recordatorios (registro de envíos, enlaces de un toque, suscripción al calendario, teléfonos) ──

export type ReminderCanal = "correo" | "push" | "whatsapp";
export type ReminderEstado = "enviado" | "programado" | "cancelado" | "error" | "simulado" | "omitido";

/** Un aviso enviado (o intentado): para el tope diario, la idempotencia del disparador y la medición del Tablero. */
export interface ReminderSend {
  id: number;
  userId: number;
  /** AvisoTipo (avisos/config.ts): tu_dia, cierre, semanal, tarea_con_hora, como_te_fue, vencidas, encuesta, prueba… */
  tipo: string;
  canal: ReminderCanal;
  /** Única: el mismo aviso no se registra (ni envía) dos veces ("tu_dia:12:2026-12-16", "hora:na:55:2026-12-16T15:00Z"…). */
  dedupeKey: string;
  /** Día de Lima (AAAA-MM-DD) al que corresponde. */
  dia: string;
  /** Claves de las tareas incluidas (AgendaTask.key: "na:55", derivadas…). */
  taskKeys: string[];
  /** Tarea a la que va ligado (aviso a la hora, correo programado), o null. */
  actionId: number | null;
  asunto: string | null;
  estado: ReminderEstado;
  /** Id del proveedor (Resend, push) para cancelar o rastrear. */
  providerId: string | null;
  /** Correo programado: cuándo sale. */
  programadoPara: Date | null;
  error: string | null;
  createdAt: Date;
  /** Corrida U (opcionales: las filas y fixtures de antes no los traen). Respuesta del servicio de push por dispositivo ("201", "201 · 410"), para el diagnóstico. */
  providerStatus?: string | null;
  /**
   * Corrida U: por qué no salió (estado "omitido": fuera_de_horario, tope, sin_canal, tipo_apagado, dia_sin_avisos,
   * apagado) o qué pasó con su respaldo (sin_correo, respaldo_correo, respaldo_innecesario, no_visible, reprogramada).
   */
  motivo?: string | null;
  /** Corrida U: el service worker confirmó que mostró la notificación (/api/avisos/mostrado). */
  mostradoAt?: Date | null;
  /** Corrida U: el usuario tocó la notificación. */
  abiertoAt?: Date | null;
}

/** Corrida U: lo que patchea updateReminderSend. */
export interface ReminderSendPatch {
  estado?: ReminderEstado;
  providerId?: string | null;
  error?: string | null;
  programadoPara?: Date | null;
  providerStatus?: string | null;
  motivo?: string | null;
}

export interface ReminderSendInput {
  userId: number;
  tipo: string;
  canal: ReminderCanal;
  dedupeKey: string;
  dia: string;
  taskKeys?: string[];
  actionId?: number | null;
  asunto?: string | null;
  estado: ReminderEstado;
  providerId?: string | null;
  programadoPara?: Date | null;
  error?: string | null;
  motivo?: string | null;
  at?: Date;
}

export interface ReminderSendFilter {
  userId?: number;
  userIds?: number[];
  tipo?: string;
  tipos?: string[];
  canal?: ReminderCanal;
  estado?: ReminderEstado;
  estados?: ReminderEstado[];
  actionId?: number;
  dia?: string;
  /** createdAt >= desde */
  desde?: Date;
  /** createdAt < hasta */
  hasta?: Date;
  limit?: number;
}

/** Uso de un enlace de un toque del correo (idempotencia: un mismo enlace registra una sola vez). */
export interface ReminderLinkUse {
  /** Identificador único del enlace (va dentro del enlace firmado). */
  jti: string;
  userId: number;
  /** AgendaTask.key de la tarea. */
  taskKey: string;
  /** "hecho", "no_contesto", "manana", "fui", "no_fui", "reprogramar"… */
  accion: string;
  /** Resultado registrado (texto corto para mostrar al volver a abrirlo). */
  resultado: string | null;
  usedAt: Date;
}

export interface CalendarFeed {
  userId: number;
  /** sha256 del token (el token en claro nunca se guarda). */
  tokenHash: string;
  createdAt: Date;
}

/** Suscripción Web Push de un dispositivo. */
export interface PushSubscriptionRow {
  id: number;
  userId: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent: string | null;
  createdAt: Date;
  lastOkAt: Date | null;
  lastError: string | null;
}

export interface PushSubscriptionInput {
  userId: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string | null;
  at?: Date;
}

export interface ReminderRepo {
  /**
   * Registra un aviso si su dedupeKey no existe; si ya existe no hace nada y devuelve null (dos corridas del disparador a
   * la vez no envían dos veces). Atómico (Postgres: insert … on conflict do nothing).
   */
  claimReminderSend(input: ReminderSendInput): Promise<ReminderSend | null>;
  updateReminderSend(id: number, patch: ReminderSendPatch): Promise<ReminderSend | null>;
  getReminderSendByKey(dedupeKey: string): Promise<ReminderSend | null>;
  /** Corrida U. */
  getReminderSend(id: number): Promise<ReminderSend | null>;
  /**
   * Corrida U: confirmación del teléfono. Anota la primera vez (idempotente: no cambia una fecha ya anotada); "abierto"
   * también anota "mostrado" si faltaba. null si no existe.
   */
  markReminderSendEvento(id: number, evento: "mostrado" | "abierto", at: Date): Promise<ReminderSend | null>;
  /** Más recientes primero. */
  listReminderSends(filter?: ReminderSendFilter): Promise<ReminderSend[]>;
  /** Primer uso de un enlace: { first: true }; si ya se usó: { first: false, use } con lo que se registró entonces. */
  useReminderLink(input: Omit<ReminderLinkUse, "usedAt"> & { at?: Date }): Promise<{ first: boolean; use: ReminderLinkUse }>;
  getReminderLinkUse(jti: string): Promise<ReminderLinkUse | null>;
  listReminderLinkUses(filter?: { userId?: number; desde?: Date; hasta?: Date }): Promise<ReminderLinkUse[]>;
  getCalendarFeed(userId: number): Promise<CalendarFeed | null>;
  getCalendarFeedByHash(tokenHash: string): Promise<CalendarFeed | null>;
  /** Crea o reemplaza (regenerar invalida la dirección anterior). */
  setCalendarFeed(userId: number, tokenHash: string, at?: Date): Promise<CalendarFeed>;
  deleteCalendarFeed(userId: number): Promise<void>;
  /** Por endpoint (un dispositivo que se vuelve a suscribir actualiza sus claves y su dueño). */
  upsertPushSubscription(input: PushSubscriptionInput): Promise<PushSubscriptionRow>;
  listPushSubscriptions(filter?: { userId?: number }): Promise<PushSubscriptionRow[]>;
  /** Con userId: solo si es de ese usuario. true si borró. */
  deletePushSubscription(endpoint: string, userId?: number): Promise<boolean>;
  markPushSubscription(endpoint: string, patch: { lastOkAt?: Date | null; lastError?: string | null }): Promise<void>;
}

// ── Encuesta de valor (corrida N): una vez a toda la cartera; enlace personal por empresa y enlace general ──

/**
 * Enlace personal de una empresa (/encuesta/v/<token>): sirve para varias personas, no vence y se puede revocar. El token
 * es HMAC(secreto, empresa + versión) (src/lib/portal/survey/valor/tokens.ts): en la base solo va su sha256 y la versión.
 * Revocar = `revokedAt`; el siguiente enlace de la empresa lleva la versión siguiente.
 */
export interface ValueSurveyLink {
  id: number;
  companyId: number;
  tokenHash: string;
  version: number;
  createdBy: number | null;
  createdAt: Date;
  revokedAt: Date | null;
  /** Aperturas reales (no de prueba) del enlace: alimentan el estado "abrió". */
  firstOpenedAt: Date | null;
  lastOpenedAt: Date | null;
  openCount: number;
}

export interface ValueSurveyLinkInput {
  companyId: number;
  tokenHash: string;
  version: number;
  createdBy?: number | null;
  /** Por defecto ahora. */
  at?: Date;
}

/**
 * Respuestas guardadas (ids de config/encuesta-valor.json). Todo opcional: se guarda pregunta por pregunta al avanzar.
 * `orden`: orden aleatorio de los atributos para este respondiente (preguntas 2 y 3), fijado al empezar.
 */
export interface ValueSurveyAnswers {
  orden?: string[];
  cargo?: string;
  cargoOtro?: string;
  /** Pregunta 2: los 3 atributos más importantes. */
  mas?: string[];
  /** Pregunta 3: los 2 menos importantes (ninguno de `mas`). */
  menos?: string[];
  /** Pregunta 4: atributo de `mas` -> nota 1–5. */
  notas?: Record<string, number>;
  primeraVez?: string;
  primeraVezOtro?: string;
  /** Pregunta 6: proveedores y marcas (texto) y comparación por fila (precio/entrega/asesoria -> mejor/igual/peor). */
  competidores?: string;
  comparacion?: Record<string, string>;
  participacion?: string;
  masCompra?: string[];
  masCompraOtro?: string;
  nps?: number;
  npsPorque?: string;
  extranaria?: string;
  mide?: string;
  inspeccion?: string;
  inspeccionNombre?: string;
  inspeccionCelular?: string;
  inspeccionHorario?: string;
  /** Corrida M: atención del asesor comercial (opcional, al final). Ver survey/atencion.ts. */
  atencion?: number;
  atencionDestaca?: string[];
  atencionMejorar?: string[];
  atencionComentario?: string;
  /** Vendedor dueño de la empresa al responder la atención (a quién se atribuye). */
  atencionUserId?: number;
}

export type ValueResponseEstado = "parcial" | "completa";
/** empresa = enlace personal; general = enlace general (la empresa la escribe el respondiente). */
export type ValueResponseOrigen = "empresa" | "general";

export interface ValueSurveyResponse {
  id: number;
  origen: ValueResponseOrigen;
  linkId: number | null;
  /** null = enlace general sin empresa reconocida (se enlaza a mano después). */
  companyId: number | null;
  /** Lo que escribió en el enlace general (RUC o razón social). */
  empresaTexto: string | null;
  /** sha256 del identificador del respondiente (cookie): permite retomar con el mismo enlace. Único. */
  respondentHash: string;
  estado: ValueResponseEstado;
  /** Última pregunta guardada (0 = solo empezó). */
  paso: number;
  answers: ValueSurveyAnswers;
  /** Respuesta de prueba (usuario del portal con sesión o parámetro de prueba): se excluye de resultados y estados. */
  esPrueba: boolean;
  pruebaMotivo: string | null;
  enlazadaBy: number | null;
  enlazadaAt: Date | null;
  startedAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

export interface ValueResponseInput {
  origen: ValueResponseOrigen;
  linkId?: number | null;
  companyId?: number | null;
  empresaTexto?: string | null;
  respondentHash: string;
  answers?: ValueSurveyAnswers;
  esPrueba?: boolean;
  pruebaMotivo?: string | null;
  at?: Date;
}

export interface ValueResponsePatch {
  /** Se combina con lo guardado (clave por clave, primer nivel); una clave con null se borra. */
  answers?: { [K in keyof ValueSurveyAnswers]?: ValueSurveyAnswers[K] | null };
  /** paso = max(guardado, este). */
  paso?: number;
  /** true: pasa a completa (completedAt la primera vez). */
  completar?: boolean;
}

export interface ValueResponseFilter {
  companyId?: number;
  companyIds?: number[];
  /** Solo empresas cuyo dueño actual es este usuario. */
  ownerUserId?: number;
  /** Por defecto false: las de prueba no salen. */
  incluirPruebas?: boolean;
  estado?: ValueResponseEstado;
  origen?: ValueResponseOrigen;
  /** true: solo las del enlace general sin empresa. */
  sinEmpresa?: boolean;
}

/** correo_cco = un solo correo con CCO; correo_personal = combinación de correspondencia; whatsapp = uno por uno; correo_portal = envío directo (apagado). */
export type ValueInviteCanal = "correo_cco" | "correo_personal" | "whatsapp" | "correo_portal";
export type ValueInviteTipo = "invitacion" | "recordatorio";

export interface ValueInvite {
  id: number;
  companyId: number;
  canal: ValueInviteCanal;
  tipo: ValueInviteTipo;
  userId: number | null;
  createdAt: Date;
  /** Corrida M: firma con que salió la invitación (null = antes de la corrida M). */
  firma?: string | null;
}

export interface ValueInviteInput {
  companyId: number;
  canal: ValueInviteCanal;
  tipo: ValueInviteTipo;
  userId?: number | null;
  at?: Date;
  firma?: string | null;
}

export interface ValueSurveyRepo {
  /** Crea el enlace (lanza si el token ya existe). */
  createValueLink(input: ValueSurveyLinkInput): Promise<ValueSurveyLink>;
  getValueLinkByTokenHash(tokenHash: string): Promise<ValueSurveyLink | null>;
  /** El enlace sin revocar más reciente de la empresa. */
  getActiveValueLink(companyId: number): Promise<ValueSurveyLink | null>;
  /** Todos (también revocados), por empresa y versión. */
  listValueLinks(filter?: { companyIds?: number[] }): Promise<ValueSurveyLink[]>;
  /** Marca revocado (si no lo estaba). null si no existe. */
  revokeValueLink(id: number, at: Date): Promise<ValueSurveyLink | null>;
  /** Cuenta una apertura real (firstOpenedAt la primera vez). */
  markValueLinkOpened(id: number, at: Date): Promise<void>;
  /** Lanza si `respondentHash` ya existe. */
  createValueResponse(input: ValueResponseInput): Promise<ValueSurveyResponse>;
  getValueResponse(id: number): Promise<ValueSurveyResponse | null>;
  getValueResponseByRespondent(respondentHash: string): Promise<ValueSurveyResponse | null>;
  /** Guarda un paso (atómico: combina `answers` con lo guardado en la misma operación). null si no existe. */
  saveValueResponse(id: number, patch: ValueResponsePatch, at: Date): Promise<ValueSurveyResponse | null>;
  /** Enlaza a mano una respuesta del enlace general a una empresa (o la desenlaza con null). */
  linkValueResponse(id: number, companyId: number | null, userId: number | null, at: Date): Promise<ValueSurveyResponse | null>;
  /** Más reciente primero (updatedAt, id). */
  listValueResponses(filter?: ValueResponseFilter): Promise<ValueSurveyResponse[]>;
  recordValueInvites(rows: ValueInviteInput[]): Promise<ValueInvite[]>;
  /** Más antigua primero. */
  listValueInvites(filter?: { companyIds?: number[] }): Promise<ValueInvite[]>;
  /** Corrida N (resultados): agrupado por temas guardado (null si no hay para esa clave). */
  getValueThemes(key: string): Promise<ValueThemesEntry | null>;
  /** Guarda (o reemplaza) el agrupado de esa clave. */
  saveValueThemes(input: ValueThemesInput): Promise<ValueThemesEntry>;
}

/**
 * Corrida N (resultados): agrupado por temas de las respuestas abiertas, hecho con el modelo al pedirlo ("Agrupar por
 * temas") y guardado para no volver a llamar al modelo en cada carga. `key` = sha256 de las respuestas agrupadas (ids y
 * textos): si cambian, la clave cambia y hay que volver a pedirlo. `data` lo arma src/lib/portal/survey/valor/themes.ts.
 */
export interface ValueThemesEntry {
  key: string;
  data: Record<string, unknown>;
  createdBy: number | null;
  createdAt: Date;
}

export interface ValueThemesInput {
  key: string;
  data: Record<string, unknown>;
  createdBy?: number | null;
  at?: Date;
}

/**
 * Corrida E, punto 5: contadores del límite de intentos de las entradas públicas (src/lib/portal/auth/rate-limit.ts).
 * `bucket` ya viene hasheado (nunca una IP ni un token en claro).
 */
export interface RateLimitRepo {
  /** Suma 1 al contador de (bucket, ventana) de forma atómica y devuelve el total de esa ventana. */
  hitRateLimit(bucket: string, windowStart: Date): Promise<number>;
  /** Borra las ventanas que empezaron antes de `before` (limpieza del cron). Devuelve cuántas. */
  pruneRateLimitHits(before: Date): Promise<number>;
}

// ── Puntaje de atractivo (corrida G) ──

export type Nivel = "A" | "B" | "C";
export type ScoreFactorId = "potencial" | "encaje" | "espacio" | "familiaridad" | "cercania" | "antiguedad";

/**
 * Lo que se guarda en companies.score_detalle: el aporte de cada factor (valor 0–1 y puntos) con los datos que lo
 * explican, y los frenos. El texto para el vendedor se arma al mostrarlo (src/lib/portal/scoring/explain.ts).
 */
export interface ScoreDetail {
  v: 1;
  factores: ScoreFactor[];
  frenos: ScoreBrake[];
  /** Nivel por percentil, antes de los frenos. */
  nivelBase: Nivel | null;
}

export interface ScoreFactor {
  id: ScoreFactorId;
  /** 0–1. */
  valor: number;
  /** Aporte al puntaje (valor × peso, reescalado a 100). */
  puntos: number;
  /** Puntos máximos del factor. */
  max: number;
  /** true = faltaba el dato: vale 0 y la explicación lo dice. */
  sinDato: boolean;
  /** Datos para explicarlo (números de la empresa, no del modelo). */
  dato: Record<string, string | number | boolean | null>;
}

export type ScoreBrake = { id: "credito"; estado: string } | { id: "perdida"; dias: number };

/** Lo que el cálculo necesita de cada empresa (una consulta por tabla para todas, o para las indicadas). */
export interface ScoreInput {
  companyId: number;
  ruc: string;
  unidades: number;
  llantasPiso: number;
  sector: Sector | null;
  departamento: string | null;
  antiguedadMedia: number | null;
  /** Marcada como cliente en el portal (p. ej. al registrar una OC). */
  esClienteMarcado: boolean;
  /** Unidades por medida probable (sin las que no tienen medida inferida). */
  medidas: Record<string, number>;
  /** Unidades por marca de vehículo preferida (marca normalizada). */
  marcasPreferidas: Record<string, number>;
  /** Neumáticos vendidos (ventas reales, sin demo) desde `since12m`. */
  vendidos12m: number;
  /** Tiene alguna venta real (no demo), de cualquier fecha. */
  ventasReales: boolean;
  /** Tiene ventas demo (y ninguna real: se trata como prospecto). */
  ventasDemo: boolean;
  credito: CreditEstado | null;
  /** Cierre de la oportunidad perdida más reciente desde `lostSince` (null si ninguna). */
  perdidaAt: Date | null;
}

export interface ScoreInputQuery {
  /** Solo estas empresas (recálculo puntual); sin esto, todas. */
  companyIds?: number[];
  /** Marcas preferidas (normalizadas con normMarca). */
  marcas: string[];
  since12m: IsoDate;
  lostSince: Date;
}

export interface ScoreUpdate {
  companyId: number;
  score: number;
  nivel: Nivel;
  detalle: ScoreDetail;
}

export interface ScoreRun {
  id: number;
  runAt: Date;
  empresas: number;
  /** Puntaje mínimo para A y para B en ese cálculo (los usa el recálculo de una sola empresa). */
  cutA: number | null;
  cutB: number | null;
  conteo: Record<Nivel, number>;
  duracionMs: number | null;
}

export type ScoreRunInput = Omit<ScoreRun, "id" | "runAt"> & { runAt?: Date };

/** Empresa de "tus mejores flotas" (Hoy y el bot). */
export interface BestCompany extends Company {
  /** true = ya es del usuario (sin actividad reciente); false = sin dueño. */
  propia: boolean;
  /** Corrida L: lo de SUNAT (null si su RUC no se importó). */
  sunat?: SunatBrief | null;
}

export interface BestCompaniesQuery {
  userId: number;
  /** Las propias entran si nadie registró actividad con ellas desde esta fecha. */
  activeSince: Date;
  limit: number;
  offset?: number;
  /**
   * Corrida L: estados y condiciones de SUNAT en alerta (config/portal.json `sunat`, comparación por inicio del texto):
   * esas empresas van al final (sin ocultarse). Sin esto, el orden de siempre.
   */
  alerta?: SunatAlertMatch;
  /** Corrida P: solo esos tipos de cliente (por defecto, quien llama pasa Flota y Sin clasificar). */
  tipoCliente?: TipoClienteFiltro;
}

/** Prefijos de estado / condición de SUNAT que son alerta ("BAJA" vale para "BAJA DE OFICIO", "BAJA DEFINITIVA"...). */
export interface SunatAlertMatch {
  estados: string[];
  condiciones: string[];
}

export type ValidationAnswer = Nivel | "desconocida";

export interface RankingValidation {
  id: number;
  userId: number;
  companyId: number;
  nivelVendedor: ValidationAnswer;
  nota: string | null;
  /** Nivel y puntaje del sistema cuando el vendedor respondió. */
  nivelSistema: Nivel | null;
  scoreSistema: number | null;
  createdAt: Date;
}

export type RankingValidationInput = Omit<RankingValidation, "id" | "createdAt"> & { createdAt?: Date };

export interface ScoringRepo {
  scoringInputs(q: ScoreInputQuery): Promise<ScoreInput[]>;
  /** Guarda puntaje, nivel y detalle (por lotes en Postgres). Devuelve cuántas empresas actualizó. */
  saveScores(rows: ScoreUpdate[], at: Date): Promise<number>;
  saveScoreRun(run: ScoreRunInput): Promise<ScoreRun>;
  latestScoreRun(): Promise<ScoreRun | null>;
  /** Con puntaje, sin dueño o del usuario sin actividad reciente; de mayor a menor puntaje. Nunca las de otro vendedor. */
  bestCompanies(q: BestCompaniesQuery): Promise<{ rows: BestCompany[]; total: number }>;
  addRankingValidations(rows: RankingValidationInput[]): Promise<RankingValidation[]>;
  /** Más reciente primero. */
  listRankingValidations(filter?: { userId?: number; since?: Date }): Promise<RankingValidation[]>;
  /** Marca el aviso como dado: true si es la primera vez (atómico), false si ya se había dado. */
  markUserNotice(userId: number, aviso: string): Promise<boolean>;
}

// ── Match Venta (corrida K) ──

/** Cambios de la marca de prioridad (y de la aplicación) de un producto del stock propio; quedan en match_priority_log. */
export type MatchPriorityAction = "activar" | "quitar" | "sin_stock" | "aplicacion" | "sembrada";

/**
 * Producto del stock propio en Match Venta, ligado al CÓDIGO de Odoo ("P0433"): sobrevive a una carga nueva de stock.
 * `prioridad`: el vendedor lo quiere vender ya. `sinStockAt`: la prioridad se apagó sola al llegar el disponible a 0.
 */
export interface MatchProduct {
  code: string;
  /** "Delantera regional", "Tracción bloque on/off road"… (editable). */
  aplicacion: string | null;
  prioridad: boolean;
  prioridadAt: Date | null;
  prioridadBy: number | null;
  sinStockAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MatchProductSeed {
  code: string;
  aplicacion: string | null;
  prioridad: boolean;
}

export interface MatchPriorityLogEntry {
  id: number;
  code: string;
  accion: MatchPriorityAction;
  userId: number | null;
  detalle: string | null;
  createdAt: Date;
}

export interface MatchPriorityInput {
  userId: number | null;
  accion: MatchPriorityAction;
  detalle?: string | null;
  at?: Date;
  /** Solo si la prioridad sigue prendida (apagado automático: un solo aviso aunque dos procesos lo intenten). */
  onlyIfOn?: boolean;
}

/** Flota de una empresa en una medida probable: unidades, llantas conocidas y vehículos sin N_LLANTAS por número de ejes. */
export interface MatchFleetSize {
  unidades: number;
  llantas: number;
  /** ejes ("2", "3"; "?" sin ejes) -> vehículos sin llantas en el padrón (se estiman con match.llantasPorEjes). */
  sinLlantas: Record<string, number>;
}

/** Lo que el cruce necesita de cada empresa (una consulta por tabla, todas las empresas). */
export interface MatchCompanyInput {
  companyId: number;
  ruc: string;
  razonSocial: string;
  sector: Sector | null;
  departamento: string | null;
  provincia: string | null;
  distrito: string | null;
  unidades: number;
  ownerUserId: number | null;
  esCliente: boolean;
  credito: CreditEstado | null;
  /** Medida probable -> flota en esa medida. */
  medidas: Record<string, MatchFleetSize>;
  /** Clase de vehículo -> unidades. */
  clases: Record<string, number>;
  /** Corrida P: tipo de cliente confirmado (null: sin confirmar; también en una base sin esa columna). */
  tipoCliente?: TipoCliente | null;
  /** Corrida U: sector del cliente guardado (null en una base sin la migración). */
  sectorSugerido?: string | null;
  sectorConfirmado?: string | null;
}

/**
 * Corrida P: lo que el sondeo confirma de una empresa para el cruce (sondeo/estado.ts sondeoConfirmado). Con medidas, el
 * cruce usa esas en lugar de las inferidas por tipo de vehículo; con llantas al año, ese volumen en lugar del estimado.
 */
export interface MatchSondeoInput {
  medidas: { medida: string; unidades: number | null }[];
  llantasAnio: number | null;
  /** Fecha de la respuesta de medidas. */
  at?: Date | null;
}

export type MatchTipo = "directo" | "migracion" | "solo_ventas";
export type MatchExclusion = "estado" | "leasing";

/** "Ya te compró esta medida": dato real (ventas de Odoo), nunca mezclado con la estimación. */
export interface MatchPurchase {
  /** Neumáticos netos de la medida. */
  cantidad: number;
  ultimaFecha: IsoDate;
  /** Cantidad de la última compra (todas las líneas de esa fecha). */
  ultimaCantidad: number;
  /** Precio unitario de la última compra (sin IGV) y su moneda. */
  precioUnitario: number | null;
  moneda: "USD" | "PEN" | null;
  /** Margen ponderado de las compras de la medida (%). */
  margenPct: number | null;
  facturas: number;
  /** Alguna línea fue de este mismo código de producto. */
  mismoProducto: boolean;
  /** Neumáticos de este mismo código (de `cantidad`, que es toda la medida). Opcional en resultados guardados antes. */
  cantidadMismoProducto?: number;
  /** Días promedio entre compras (con 2 o más fechas). */
  ritmoDias: number | null;
  /** "le tocaría reponer" según su ritmo (o sin ritmo, pasado match.reposicionDias). */
  reponer: boolean;
}

/** Cómo salió el porcentaje (se guarda con el resultado; de aquí sale el desglose). */
export interface MatchDetail {
  /** Factores 0–1. */
  encaje: number;
  volumen: number;
  historial: number;
  /** Puntos de cada factor y de la aplicación (sumados y redondeados dan el porcentaje). */
  puntos: { encaje: number; volumen: number; historial: number; aplicacion: number };
  /** El desglose en una línea ("92% de su flota usa 12R22.5 · 368 llantas en piso · aún no es cliente"). */
  desglose: string;
  /** Migración: medida de la flota desde la que migraría y la etiqueta para el vendedor. */
  migracionDesde?: string;
  etiquetaMigracion?: string;
  /** Por qué la aplicación la sube ("buses y carga en carretera"). */
  aplicacion?: string;
  compra?: MatchPurchase;
  /** Solo ventas: llantas compradas a un banco de leasing sin cliente final asignado. */
  bancoSinClienteFinal?: boolean;
  /**
   * Corrida P: "confirmado" si el sondeo confirmó sus medidas (el cruce las usó en lugar de las inferidas); sin el campo
   * (resultados de antes) o "estimado": inferido por tipo de vehículo.
   */
  fuente?: "confirmado" | "estimado";
  /** Corrida P (solo con sondeo): lo inferido del padrón, para comparar con lo confirmado. */
  inferido?: { medidas: { medida: string; unidades: number }[]; llantasAnio: number };
  /** Corrida P (solo con sondeo): lo que confirmó el sondeo y cómo se repartieron las unidades. */
  confirmado?: { medidas: { medida: string; unidades: number | null; unidadesUsadas: number }[]; llantasAnio: number | null; reparto: string | null; at: string | null };
}

export interface MatchResultInput {
  productCode: string;
  medida: string;
  /** null: compró la medida pero no está en el padrón (bloque "Clientes que ya compraron esta medida"). */
  companyId: number | null;
  ruc: string;
  razonSocial: string;
  tipo: MatchTipo;
  /** null en solo_ventas (sin flota no hay porcentaje). */
  pct: number | null;
  llantasMedida: number;
  unidadesMedida: number;
  podriaLlevar: number | null;
  yaCompro: boolean;
  excluida: MatchExclusion | null;
  detalle: MatchDetail;
}

export interface MatchResult extends MatchResultInput {
  id: number;
}

/** Resultado con los datos vivos de la empresa (dueño, crédito, ubicación, última actividad) para mostrarlo. */
export interface MatchResultView extends MatchResult, MatchCompanyLive {}

/** Lo mismo sin el detalle (listas largas: filtros, conteos y orden; el detalle se pide solo para la página). */
export type MatchResultSummary = Omit<MatchResult, "detalle"> & MatchCompanyLive;

export interface MatchCompanyLive {
  ownerUserId: number | null;
  esCliente: boolean;
  credito: CreditEstado | null;
  sector: Sector | null;
  departamento: string | null;
  provincia: string | null;
  distrito: string | null;
  direccion: string | null;
  unidades: number;
  lastActivityAt: Date | null;
  /** Corrida P: coordenadas del centro de compra principal (Cómo llegar al punto exacto) y tipo de cliente confirmado. */
  centroLat?: number | null;
  centroLng?: number | null;
  tipoCliente?: TipoCliente | null;
  /** Corrida U: sector del cliente (sugerido con su motivo y confirmado; ver sector/sector.ts sectorDe). */
  sectorSugerido?: string | null;
  sectorSugeridoMotivo?: string | null;
  sectorConfirmado?: string | null;
  /**
   * Corrida L: lo de SUNAT del RUC de la fila (también las de "solo ventas", sin empresa); null si no se importó.
   * departamento / provincia / distrito de arriba son los de la empresa (MTC); la ubicación efectiva la arma read.ts.
   */
  sunat?: SunatBrief | null;
}

export interface MatchResultQuery {
  productCodes?: string[];
  companyIds?: number[];
  tipos?: MatchTipo[];
  ids?: number[];
  /** Solo pct >= minPct, las que ya compraron y las de solo ventas. */
  minPct?: number;
}

export interface MatchRunInput {
  motivo: string;
  productos: number;
  empresas: number;
  filas: number;
  duracionMs: number;
  /** Foto del stock de los productos y notas por producto (lo lee la vista sin ir a la tabla de precios). */
  data: Record<string, unknown>;
  runAt?: Date;
}

export interface MatchRun extends Omit<MatchRunInput, "runAt"> {
  id: number;
  runAt: Date;
}

/** Visita agendada desde Match Venta: ligada a la cita y al producto que la originó, con su motivo. */
export interface MatchVisit {
  id: number;
  appointmentId: number;
  companyId: number;
  userId: number | null;
  productCode: string;
  /** "ofrecer 295/80R22.5 Flama 66: ya te compró 40 en marzo" */
  motivo: string | null;
  /** La actividad (visita) con la que el vendedor la reportó; null mientras no se reporta. */
  activityId: number | null;
  reportedAt: Date | null;
  createdAt: Date;
}

export interface MatchVisitInput {
  appointmentId: number;
  companyId: number;
  userId: number | null;
  productCode: string;
  motivo: string | null;
}

export interface MatchVisitFilter {
  userId?: number;
  companyId?: number;
  productCode?: string;
  appointmentIds?: number[];
  /** true = solo sin reportar. */
  pending?: boolean;
}

export interface MatchRepo {
  /** Empresas con su flota por medida probable y por clase, dueño, cliente y crédito. Corrida P: `companyIds` = solo esas. */
  matchInputs(companyIds?: number[]): Promise<MatchCompanyInput[]>;
  listMatchProducts(): Promise<MatchProduct[]>;
  /** Agrega los códigos que no existen (idempotente: no toca los que ya están). Devuelve los agregados. */
  seedMatchProducts(seeds: MatchProductSeed[], at?: Date): Promise<string[]>;
  /** Prende / apaga la prioridad (crea el producto si no existe) y deja el registro. null si `onlyIfOn` y ya estaba apagada. */
  setMatchPriority(code: string, on: boolean, input: MatchPriorityInput): Promise<MatchProduct | null>;
  setMatchApplication(code: string, aplicacion: string | null, userId: number | null, at?: Date): Promise<MatchProduct>;
  /** Más reciente primero. */
  matchPriorityLog(code?: string): Promise<MatchPriorityLogEntry[]>;
  /** Guarda un cálculo completo: reemplaza todos los resultados (atómico) y registra la corrida. */
  saveMatchRun(run: MatchRunInput, rows: MatchResultInput[]): Promise<MatchRun>;
  latestMatchRun(): Promise<MatchRun | null>;
  /**
   * Corrida P: recálculo de una sola empresa (al confirmar su sondeo): reemplaza sus filas (atómico, con el mismo candado
   * que saveMatchRun) dentro del último cálculo, sin tocar las demás ni la corrida. Devuelve cuántas filas quedaron.
   */
  replaceMatchResultsForCompany(companyId: number, rows: MatchResultInput[]): Promise<number>;
  listMatchResults(q?: MatchResultQuery): Promise<MatchResultView[]>;
  /** Como listMatchResults sin el detalle (rápido para miles de filas). */
  listMatchSummaries(q?: MatchResultQuery): Promise<MatchResultSummary[]>;
  /**
   * Corrida R: versión de lo que devuelve listMatchSummaries (para la caché en memoria, cache/versioned.ts): cambia con
   * cada cálculo o recálculo de una empresa, y con cada cambio de las empresas (dueño, tipo, dirección), su crédito, su
   * actividad o su SUNAT. Una consulta mínima.
   */
  matchVersion(): Promise<string>;
  addMatchVisit(input: MatchVisitInput): Promise<MatchVisit>;
  listMatchVisits(filter?: MatchVisitFilter): Promise<MatchVisit[]>;
  /** La visita quedó reportada con esa actividad (solo la primera vez). */
  markMatchVisitReported(id: number, activityId: number, at?: Date): Promise<MatchVisit | null>;
}

// ── Corrida L: domicilio fiscal y locales anexos del padrón reducido del RUC de SUNAT ──

/**
 * Piezas de la dirección tal como vienen del padrón (sin los "-"). OJO: en las filas reales la columna "CÓDIGO DE ZONA"
 * trae el tipo de zona ("URB.") y "TIPO DE ZONA" el nombre: aquí van por contenido. `dpto` = columna DEPARTAMENTO
 * (departamento u oficina: "Dpto. 902"), no la región. Ver src/lib/portal/sunat/address.ts.
 */
export interface SunatPiezasRecord {
  tipoVia: string | null;
  nombreVia: string | null;
  tipoZona: string | null;
  nombreZona: string | null;
  numero: string | null;
  interior: string | null;
  lote: string | null;
  dpto: string | null;
  manzana: string | null;
  kilometro: string | null;
}

/**
 * Lo que SUNAT dice de un RUC del portal (tabla sunat_padron, una fila por RUC). Lo escribe solo `npm run
 * portal:import-sunat`; nunca toca companies (la dirección de operación escrita por el vendedor, companies.direccion,
 * queda como está).
 */
export interface SunatRecordInput {
  ruc: string;
  /** false: el RUC no está en el padrón de esa fecha (el resto va en null). */
  encontrado: boolean;
  /** Razón social de SUNAT solo si difiere mucho de la del portal (no la reemplaza); null si es la misma. */
  razonSocial: string | null;
  /** "ACTIVO", "BAJA DE OFICIO", "SUSPENSION TEMPORAL"... tal cual (SUNAT corta a 20 caracteres). */
  estado: string | null;
  /** "HABIDO", "NO HABIDO", "NO HALLADO SE MUDO D"... tal cual. */
  condicion: string | null;
  /** 6 dígitos INEI, o null. */
  ubigeo: string | null;
  /** Del ubigeo, como el padrón del MTC (mayúsculas sin tildes: "LIMA", "SANTIAGO DE SURCO"); null si el código no está en la tabla. */
  departamento: string | null;
  provincia: string | null;
  distrito: string | null;
  /** Dirección armada en una línea ("Jr. Monterrosa 271, Dpto. 902, Santiago de Surco, Lima"); null sin dirección. */
  direccion: string | null;
  piezas: SunatPiezasRecord | null;
  /** Locales anexos en sunat_locales. */
  anexos: number;
  /** Fecha del archivo de SUNAT (la de la entrada del zip): "según SUNAT al …". */
  fecha: IsoDate;
}

export interface SunatRecord extends SunatRecordInput {
  updatedAt: Date;
}

/** Lo de SUNAT que traen las listas (Prospectos, Match Venta, mejores): sin piezas ni razón social. */
export type SunatBrief = Pick<SunatRecord, "encontrado" | "estado" | "condicion" | "ubigeo" | "departamento" | "provincia" | "distrito" | "direccion" | "anexos" | "fecha">;

/** Local anexo de un RUC (tabla sunat_locales). */
export interface SunatLocalInput {
  ruc: string;
  ubigeo: string | null;
  departamento: string | null;
  provincia: string | null;
  distrito: string | null;
  direccion: string | null;
  piezas: SunatPiezasRecord;
  fecha: IsoDate;
}

export interface SunatLocal extends SunatLocalInput {
  id: number;
}

/** RUC del portal: empresas (padrón MTC y manuales) y clientes de ventas (RUC de la línea o su cliente final). */
export interface PortalRuc {
  ruc: string;
  /** Razón social del portal (la de la empresa o la de la venta más reciente). */
  razonSocial: string;
  fuente: "padron" | "manual" | "ventas";
}

/**
 * Distrito con empresas (opciones del filtro "Distrito" de Prospectos y Match Venta). Por la ubicación efectiva:
 * SUNAT si su domicilio está en el departamento de la empresa (Lima y Callao cuentan como uno), si no la del MTC.
 */
export interface DistritoCount {
  /** Código INEI si se encuentra en la tabla (null: nombre del MTC que no coincide con la tabla). */
  ubigeo: string | null;
  departamento: string;
  provincia: string | null;
  distrito: string;
  empresas: number;
}

export interface SunatRepo {
  /** Inserta o reemplaza por RUC (idempotente: reimportar con un archivo más nuevo actualiza sin duplicar). */
  upsertSunat(rows: SunatRecordInput[]): Promise<{ inserted: number; updated: number }>;
  /** Deja como locales anexos de esos RUC exactamente `rows` (borra los anteriores de esos RUC). */
  replaceSunatLocales(rucs: string[], rows: SunatLocalInput[]): Promise<{ removed: number; inserted: number }>;
  getSunat(ruc: string): Promise<SunatRecord | null>;
  getSunatByRucs(rucs: string[]): Promise<SunatRecord[]>;
  /** Locales anexos del RUC, por ubigeo y dirección. */
  listSunatLocales(ruc: string): Promise<SunatLocal[]>;
  /** Todos los RUC del portal (sin repetir; una empresa gana sobre la venta). Orden por RUC. */
  listPortalRucs(): Promise<PortalRuc[]>;
  /** Distritos con empresas del portal (ubicación efectiva), de más a menos empresas; con `departamento`, solo los de ese. */
  listDistritos(q?: { departamento?: string }): Promise<DistritoCount[]>;
}

// ── Corrida O: datos del sistema (/portal/datos y el comando `datos`) ──

/** Por dónde entró una carga de datos. */
export type DataLoadCanal = "portal" | "whatsapp" | "terminal";

/**
 * Una carga de datos (tabla data_loads): qué fuente, qué archivo, cuántas filas y quién. La escriben desde la corrida O los
 * cargadores (stock y listas por WhatsApp y por el portal, proveedores, contactos, padrón del MTC y SUNAT); lo cargado antes
 * no tiene registro y se muestra como "desconocido".
 */
export interface DataLoadInput {
  /** "stock", "lista_propia", "precios:jch", "proveedores", "contactos", "mtc", "sunat" (ver portal/datos/loads.ts). */
  fuente: string;
  archivo?: string | null;
  filas?: number | null;
  userId?: number | null;
  /** Nombre de quien cargó (o su número si no es usuario del portal). */
  usuario?: string | null;
  canal: DataLoadCanal;
  at?: Date;
}

export interface DataLoad {
  id: number;
  fuente: string;
  archivo: string | null;
  filas: number | null;
  userId: number | null;
  usuario: string | null;
  canal: DataLoadCanal;
  createdAt: Date;
}

/** Agregados del store del portal para el inventario de datos (conteos y fechas; nada de traer tablas enteras). */
export interface PortalDataCounts {
  companies: { mtc: number; manual: number; clientes: number; lastManualAt: Date | null };
  fleet: number;
  /** Ventas reales (sin demo) y su rango de fechas (AAAA-MM-DD). */
  sales: { reales: number; demo: number; desde: string | null; hasta: string | null };
  sunat: { padron: number; fecha: string | null; locales: number; localesRucs: number; localesFecha: string | null };
  users: { rol: UserRole; activos: number; inactivos: number }[];
  contacts: { total: number; empresas: number; lastAt: Date | null; lastBy: number | null };
  /** Perfiles de pedido recordados; `sucursales`: los que tienen memoria por sucursal (Prosegur), con cuántas. */
  orderProfiles: { total: number; lastAt: Date | null; sucursales: { companyId: number; razonSocial: string; sucursales: number }[] };
  matchProducts: { total: number; prioritarios: number; lastPrioridadAt: Date | null };
}

export interface DataInventoryRepo {
  dataCounts(): Promise<PortalDataCounts>;
  recordDataLoad(input: DataLoadInput): Promise<DataLoad>;
  /** La última carga de cada fuente (una fila por fuente). */
  lastDataLoads(): Promise<DataLoad[]>;
}

// ── Corrida M: próxima acción con tipo (tareas de la Agenda) ──

/**
 * Tipos de contacto (`es_paso`: cuentan como "la próxima acción" de la empresa) y tipos de tarea. La lista con sus
 * etiquetas está en config/portal.json (proximaAccion.tipos); src/lib/portal/agenda/config.ts.
 */
export const NEXT_ACTION_PASOS = ["llamar", "whatsapp", "correo", "visita", "otro"] as const;
export const NEXT_ACTION_TAREAS = ["cotizacion", "seguimiento_cotizacion", "pedido", "sondeo", "libre", "encuesta", "pedir_oc"] as const;
export type NextActionPaso = (typeof NEXT_ACTION_PASOS)[number];
export type NextActionTipo = NextActionPaso | (typeof NEXT_ACTION_TAREAS)[number];
export type NextActionEstado = "pendiente" | "hecha" | "reemplazada" | "reprogramada" | "no_realizada" | "cancelada";
export type NextActionOrigen = "ficha" | "match" | "pipeline" | "prospectos" | "agenda" | "bot" | "sistema" | (string & {});

export interface NextAction {
  id: number;
  /** null solo en una tarea libre sin empresa. */
  companyId: number | null;
  opportunityId: number | null;
  contactId: number | null;
  /** Dueño de la tarea (el vendedor que la tiene que hacer). */
  userId: number | null;
  tipo: NextActionTipo;
  /** true en los tipos de contacto: a lo más una pendiente por empresa (índice único parcial). */
  esPaso: boolean;
  dueAt: Date;
  /** false = sin hora (se guarda a las 09:00 de Lima de ese día). */
  conHora: boolean;
  nota: string | null;
  origen: NextActionOrigen;
  /** Código de producto de Match, número de cotización, id de respuesta de encuesta… */
  origenRef: string | null;
  /** Visita: su cita (appointments). */
  appointmentId: number | null;
  estado: NextActionEstado;
  resultado: string | null;
  motivo: string | null;
  /** N.º de intento en la racha sin respuesta del mismo canal (1 = primero). */
  intento: number;
  doneAt: Date | null;
  doneBy: number | null;
  createdBy: number | null;
  createdAt: Date;
  updatedAt: Date;
  /** La que la reemplazó (estado `reemplazada`). */
  reemplazadaPor: number | null;
}

export interface NextActionInput {
  companyId: number | null;
  opportunityId?: number | null;
  contactId?: number | null;
  userId: number | null;
  tipo: NextActionTipo;
  /** Por defecto: true en los tipos de contacto (NEXT_ACTION_PASOS). */
  esPaso?: boolean;
  dueAt: Date;
  conHora?: boolean;
  nota?: string | null;
  origen: NextActionOrigen;
  origenRef?: string | null;
  appointmentId?: number | null;
  intento?: number;
  createdBy?: number | null;
  /** Momento de creación; por defecto ahora. */
  at?: Date;
}

export type NextActionPatch = Partial<
  Pick<NextAction, "userId" | "contactId" | "opportunityId" | "dueAt" | "conHora" | "nota" | "appointmentId" | "estado" | "resultado" | "motivo" | "intento" | "doneAt" | "doneBy" | "reemplazadaPor">
>;

export interface NextActionFilter {
  userId?: number;
  companyId?: number;
  /** Las de varias empresas en una consulta (vacío: ninguna). */
  companyIds?: number[];
  estado?: NextActionEstado | NextActionEstado[];
  esPaso?: boolean;
  appointmentIds?: number[];
  /**
   * Las pendientes y, además, las cerradas (cualquier otro estado) con updated_at >= esta fecha: lo que necesita la
   * Agenda (pestañas Hoy/Atrasadas/Semana y Hechas) en una consulta. Se combina con los demás filtros.
   */
  pendientesOCerradasDesde?: Date;
  /** due_at < dueBefore */
  dueBefore?: Date;
  /** Tablero (avance de Match Venta): solo las de ese origen ("match"). */
  origen?: string;
  limit?: number;
}

export interface NextActionRepo {
  /**
   * Crea la tarea. Si es un paso (`esPaso`) y la empresa ya tiene uno pendiente: con `replacePending` la anterior queda
   * `reemplazada` (con `reemplazadaPor`) en la misma operación; sin él, devuelve `{ action: null, existing }` sin crear.
   * Atómico: dos a la vez nunca dejan dos pasos pendientes de una empresa (índice único parcial en Postgres).
   */
  createNextAction(input: NextActionInput, opts?: { replacePending?: boolean }): Promise<{ action: NextAction | null; replaced: NextAction | null; existing: NextAction | null }>;
  getNextAction(id: number): Promise<NextAction | null>;
  /** Con `onlyIfEstado`, solo cambia si está en ese estado (cerrar dos veces = null la segunda). */
  updateNextAction(id: number, patch: NextActionPatch, opts?: { onlyIfEstado?: NextActionEstado }): Promise<NextAction | null>;
  /** Por due_at y luego id (la más próxima primero). */
  listNextActions(filter?: NextActionFilter): Promise<NextAction[]>;
}

// ── Corrida M: modelo del vehículo (sección 12) ──

/**
 * De dónde salió el modelo: la lista de flota del cliente, una consulta en SUNARP hecha por un usuario (el portal nunca
 * consulta solo), una inspección en el patio o un dictado por el bot.
 */
export const MODELO_ORIGENES = ["lista_cliente", "sunarp_usuario", "inspeccion", "dictado"] as const;
export type ModeloOrigen = (typeof MODELO_ORIGENES)[number];

/**
 * Modelo de un vehículo, por placa (tabla vehicle_models; aparte de fleet_vehicles: una reimportación o poda del padrón no
 * lo toca). `probable`: se aplicó a todo su grupo (marca + clase + año + ejes) desde otra placa consultada; uno confirmado
 * (probable false) nunca se pisa con uno probable.
 */
export interface VehicleModel {
  /** Placa comparable: mayúsculas, sin guion ni espacios ("ABC123"). */
  placaKey: string;
  placa: string;
  marca: string | null;
  /** Marca comparable (mayúsculas, solo letras y cifras: "MERCEDES BENZ" = "Mercedes-Benz" = "MERCEDESBENZ"). */
  marcaKey: string | null;
  modelo: string;
  /** Modelo comparable ("O 500" = "O500" = "o-500"). */
  modeloKey: string;
  origen: ModeloOrigen;
  probable: boolean;
  /** Medida declarada en la lista del cliente (canónica); manda sobre la de la tabla de modelos y la inferida. */
  medida: string | null;
  /** Posición declarada en la lista ("direccional", "tracción"...), tal cual. */
  posicion: string | null;
  userId: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface VehicleModelInput {
  placa: string;
  marca: string | null;
  modelo: string;
  origen: ModeloOrigen;
  probable?: boolean;
  medida?: string | null;
  posicion?: string | null;
  userId?: number | null;
  at?: Date;
}

/** Tabla modelo -> medida de equipo original (y alternativas). La editan supervisor y administrador. */
export interface ModeloMedida {
  id: number;
  marca: string;
  marcaKey: string;
  modelo: string;
  modeloKey: string;
  /** Medida de equipo original (canónica, "295/80R22.5"). */
  medidaOe: string;
  alternativas: string[];
  /** Fuente pública (ficha técnica del fabricante) o nota del área técnica. */
  fuente: string | null;
  updatedBy: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ModeloMedidaInput {
  marca: string;
  modelo: string;
  medidaOe: string;
  alternativas?: string[];
  fuente?: string | null;
  userId?: number | null;
  at?: Date;
}

/** Un vehículo del padrón de la empresa con su modelo (si lo hay) y la medida que da la tabla de modelos. */
export interface FleetModelVehicle {
  id: number;
  placa: string;
  /** Marca normalizada (normMarca). */
  marca: string | null;
  clase: string | null;
  anio: number | null;
  ejes: number | null;
  /** Dato MTC (null si no se encontró). */
  llantas: number | null;
  /** La inferida (config/tyre-inference.json). */
  medidaInferida: string | null;
  confianzaInferida: Confianza | null;
  modelo: VehicleModel | null;
  /** Medida de la tabla modelo -> medida para su marca y modelo (null si el modelo no está o no hay modelo). */
  medidaModelo: string | null;
}

/** Modelo ya registrado para una marca (sugerencias del campo "Modelo"), con cuántos vehículos lo tienen. */
export interface ModelSuggestion {
  marcaKey: string;
  modelo: string;
  vehiculos: number;
}

/** Fila agregada para el tablero de modelos: vehículos con modelo por empresa, modelo y medida inferida. */
export interface ModelStatsRow {
  companyId: number;
  marca: string | null;
  marcaKey: string | null;
  modelo: string;
  modeloKey: string;
  medidaInferida: string | null;
  medidaOe: string | null;
  alternativas: string[];
  vehiculos: number;
}

export interface ModelStatsData {
  rows: ModelStatsRow[];
  /** Vehículos del padrón (sin los cargados a mano) y de cuántas empresas. */
  totalVehiculos: number;
  /** Vehículos del padrón por empresa, solo de las empresas con algún modelo. */
  flotas: { companyId: number; razonSocial: string; vehiculos: number }[];
}

export interface VehicleModelRepo {
  /**
   * Guarda el modelo de esas placas (una por placa; la última gana). Con `keepConfirmed`, no pisa una placa que ya tiene
   * un modelo confirmado (probable false): así se aplica "a todo el grupo". Devuelve cuántas guardó y cuántas saltó.
   */
  saveVehicleModels(rows: VehicleModelInput[], opts?: { keepConfirmed?: boolean }): Promise<{ saved: number; skipped: number }>;
  /** Los modelos de esas placas (sin guion ni mayúsculas que importen). */
  listVehicleModels(placas: string[]): Promise<VehicleModel[]>;
  /** El padrón de la empresa (sin los cargados a mano) con su modelo y la medida por modelo, por placa. Una consulta. */
  fleetModelView(companyId: number): Promise<FleetModelVehicle[]>;
  /**
   * Modelos ya registrados (en cualquier empresa) y los de la tabla de medidas, para las marcas de la flota de esa empresa;
   * por marca, de más a menos vehículos. Una consulta (no espera a la flota: va en la misma ronda de la ficha).
   */
  modelSuggestions(companyId: number): Promise<ModelSuggestion[]>;
  listModeloMedidas(): Promise<ModeloMedida[]>;
  /** Crea o actualiza por (marca, modelo) comparables. */
  saveModeloMedida(input: ModeloMedidaInput): Promise<ModeloMedida>;
  deleteModeloMedida(id: number): Promise<boolean>;
  /** Empresas con algún vehículo de ese modelo (para recalcular Match y el puntaje al cambiar su medida). */
  companiesWithModel(marcaKey: string, modeloKey: string): Promise<number[]>;
  /** Lo que necesita el tablero de modelos (model-stats.ts lo resume). */
  modelStatsData(): Promise<ModelStatsData>;
}

// ── Corrida U: reparto de cartera ──

/** propuesta: "Proponer cartera" aprobada por el supervisor; bloque: selección múltiple "Asignar a…" de Prospectos o Match Venta. */
export type RepartoOrigen = "propuesta" | "bloque";

/** Un reparto confirmado: qué empresas se asignaron a quién y quién lo hizo (para deshacerlo entero dentro del plazo). */
export interface CarteraReparto {
  id: number;
  vendedorUserId: number;
  createdBy: number | null;
  /** Las que de verdad se asignaron (las que ya tenían dueño al confirmar no entran). */
  companyIds: number[];
  origen: RepartoOrigen;
  /** Los criterios con que se propuso (zona, sector, flota, tipo de cliente, cuántas). */
  criterios: Record<string, unknown> | null;
  createdAt: Date;
  deshechoAt: Date | null;
  deshechoBy: number | null;
}

export interface CarteraRepartoInput {
  vendedorUserId: number;
  createdBy: number | null;
  companyIds: number[];
  origen: RepartoOrigen;
  criterios?: Record<string, unknown> | null;
  at?: Date;
}

export interface CarteraRepo {
  addReparto(input: CarteraRepartoInput): Promise<CarteraReparto>;
  getReparto(id: number): Promise<CarteraReparto | null>;
  /** El más reciente primero. */
  listRepartos(filter?: { vendedorUserId?: number; desde?: Date; limit?: number }): Promise<CarteraReparto[]>;
  /** Solo si aún no estaba deshecho (dos toques a la vez: uno gana; el otro recibe null). */
  markRepartoDeshecho(id: number, userId: number | null, at: Date): Promise<CarteraReparto | null>;
}

/**
 * Corrida U (rendimiento) — lo que deciden la etapa de una empresa (companies/etapa.ts) y "Sin contactar"
 * (cartera/sin-contacto.ts), en UNA consulta en Postgres (antes 5 cada uno). Qué cuenta como contacto, cotización o cita
 * fuera de agenda está en store/senales.ts (lo mismo en JSON y en Postgres).
 */
export interface EtapaSenales {
  companyId: number;
  /** Una tarea pendiente o una cita que sigue en agenda. */
  pendiente: boolean;
  /** Una llamada, WhatsApp, correo o visita registrados, un paso hecho o una cita realizada. */
  contactada: boolean;
  /** Una visita registrada o una cita realizada. */
  visita: boolean;
  /** Una actividad de cotización. */
  cotizacion: boolean;
  /** Una orden de compra no cancelada. */
  pedido: boolean;
  /** La oportunidad más reciente (id mayor), abierta o no. */
  oportunidad: { etapa: string; closedAt: Date | null; quoteNumber: string | null } | null;
}

export type SinContactoActividadRow = Pick<Activity, "companyId" | "tipo" | "texto" | "data" | "occurredAt">;

export interface SinContactoSenales {
  companyId: number;
  /** Actividades desde `since` (la más reciente primero). */
  activities: SinContactoActividadRow[];
  /** Una tarea pendiente o una cita programada. */
  pendiente: boolean;
  /** El doneAt más reciente de las tareas hechas / no realizadas tocadas desde `since`. */
  ultimaHecha: Date | null;
  /** Su última oportunidad (updated_at, luego id) está en Cerrado perdido. */
  perdida: boolean;
}

export interface SenalesRepo {
  /** Una fila por id pedido (sin repetir), por id. Sin ids, nada. */
  listEtapaSenales(companyIds: number[]): Promise<EtapaSenales[]>;
  /**
   * Las empresas (las de `companyIds`, si no las que tienen dueño —de `ownerUserId` si viene—, por id) y sus señales de
   * "Sin contactar". Con `ownerUserId`, la última oportunidad se toma entre las de ese vendedor.
   */
  listSinContactoDatos(opts: { since: Date; ownerUserId?: number; companyIds?: number[] }): Promise<{ companies: Company[]; senales: SinContactoSenales[] }>;
}

// ── Corrida T (parte D): aviso antes de que venza un proceso en pausa del bot (bot/pausa-vence.ts) ──

/** reservado: una corrida lo está enviando; enviado: salió por `canal`; reintentar: no salió (fuera de horario, sin canal…). */
export type PauseNoticeEstado = "reservado" | "enviado" | "reintentar";

/** La marca idempotente del aviso de un proceso en pausa: una por proceso (número, referencia y hora de la pausa). */
export interface PauseNotice {
  id: number;
  /** Solo dígitos. */
  phone: string;
  userId: number | null;
  /** PausedProcess.ref ("2"). */
  ref: string;
  /** PausedProcess.pausedAt (ISO, tal cual): con la prórroga cambia, y el proceso prorrogado tiene su propio aviso. */
  pausedAt: string;
  venceAt: Date;
  estado: PauseNoticeEstado;
  /** push | whatsapp | plantilla | correo (el que lo entregó), o null. */
  canal: string | null;
  /** Por qué no salió, o qué canales se intentaron antes. */
  detalle: string | null;
  intentos: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface PauseNoticeInput {
  phone: string;
  userId: number | null;
  ref: string;
  pausedAt: string;
  venceAt: Date;
  at?: Date;
}

export interface PauseNoticeRepo {
  /**
   * Reserva el aviso del proceso: si no existe lo crea "reservado"; si estaba en "reintentar" (o "reservado" hace más de
   * PAUSE_NOTICE_STALE_MS: la corrida anterior se cayó a la mitad) lo vuelve a reservar con un intento más. Si ya está
   * enviado o lo reservó otra corrida, null. Atómico (Postgres: insert … on conflict do update … where).
   */
  claimPauseNotice(input: PauseNoticeInput): Promise<PauseNotice | null>;
  updatePauseNotice(id: number, patch: { estado?: PauseNoticeEstado; canal?: string | null; detalle?: string | null; at?: Date }): Promise<PauseNotice | null>;
  getPauseNotice(phone: string, ref: string, pausedAt: string): Promise<PauseNotice | null>;
}

/** Una reserva más vieja que esto se puede volver a tomar (la corrida que la tomó se cayó antes de anotar el resultado). */
export const PAUSE_NOTICE_STALE_MS = 10 * 60_000;

export interface PortalStore extends ScoringRepo, CompanyRepo, FleetRepo, SalesRepo, UserRepo, ContactRepo, OpportunityRepo, ActivityRepo, AppointmentRepo, PortalConversationRepo, VocabularyRepo, VoiceTranscriptRepo, PurchaseOrderRepo, CreditRepo, SurveyRepo, SurveyNoticeRepo, ValueSurveyRepo, RateLimitRepo, MatchRepo, SunatRepo, DataInventoryRepo, PlaceRepo, SondeoRepo, NextActionRepo, VehicleModelRepo, ReminderRepo, CarteraRepo, SenalesRepo, PauseNoticeRepo {
  /** Escribe lo pendiente (JSON); no-op en Postgres. Los CLI la llaman antes de salir. */
  flush(): Promise<void>;
  close(): Promise<void>;
}
