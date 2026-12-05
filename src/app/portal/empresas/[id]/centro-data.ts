/**
 * Corrida P — lo que leen los bloques de la ficha "Centro de compra", "Personas", "Sondeo" y "Oportunidad sugerida", en
 * un solo paso y sin N+1: lugares, personas y avance (cargarCentro), sondeo (cargarSondeo), las ventas de la empresa (una
 * consulta: tipo de cliente sugerido y lo que el sistema propone), las respuestas vigentes de todas las empresas (una
 * consulta: sugerencias de "a quién le compran" y "ya le ganamos clientes") y la oportunidad. La flota, SUNAT y los
 * usuarios ya los leyó la página. Privacidad: si quien mira no puede ver el centro (empresa de otro vendedor), no se lee
 * nada de esto.
 */
import { canEditCentro, canEditPreguntas, canEditTipoCliente, canSeeCentro } from "@/lib/portal/centro/permisos";
import { cargarCentro, type CentroView } from "@/lib/portal/centro/service";
import { tipoCliente, type TipoClienteInfo } from "@/lib/portal/centro/tipo-cliente";
import { loadSalesSettings } from "@/lib/portal/sales/config";
import { CLAVES, respuestasInactivas, type SondeoItem } from "@/lib/portal/sondeo/estado";
import { cargarOportunidad, type Oportunidad } from "@/lib/portal/sondeo/oportunidad";
import { propuestasSondeo, type Propuesta } from "@/lib/portal/sondeo/propuestas";
import { avisoCotizar, cargarSondeo, type SondeoView } from "@/lib/portal/sondeo/service";
import type { OwnStockSource } from "@/lib/portal/match/stock";
import { saleActive, saleCountRuc, saleUnits } from "@/lib/portal/store/shared";
import type { Company, FleetGroup, PortalStore, PortalUser, SunatRecord } from "@/lib/portal/store/types";
import type { LocalesUi } from "@/lib/portal/ui/direccion";

export interface SunatOpcion {
  /** "fiscal" o el id del local anexo. */
  value: string;
  texto: string;
}

export interface CentroFicha {
  /** false: empresa de otro vendedor (no se muestra nada de lugares, personas ni sondeo). */
  visible: boolean;
  canEdit: boolean;
  canTipo: boolean;
  canPreguntas: boolean;
  tipo: TipoClienteInfo;
  centro: CentroView | null;
  sondeo: SondeoView | null;
  propuestas: Map<number, Propuesta[]>;
  inactivas: SondeoItem[];
  /** Lo que otras empresas respondieron a "a quién le compran" (sugerencias al escribir). */
  proveedores: string[];
  /** Domicilio fiscal y locales anexos de SUNAT que aún no son lugares. */
  sunatOpciones: SunatOpcion[];
  oportunidad: Oportunidad | null;
  /** Aviso de una línea al cotizar (sin decisor / sin claves); null: nada que avisar. */
  aviso: string | null;
  nombres: Map<number, string>;
}

export interface CentroYa {
  flota: FleetGroup[];
  sunat: SunatRecord | null;
  locales: LocalesUi | null;
  users: Pick<PortalUser, "id" | "nombre">[];
}

export async function loadCentroFicha(
  store: PortalStore,
  user: PortalUser,
  company: Company,
  /** Corrida R: puede llegar como promesa (la página la lee a la vez): lo de aquí no la espera para empezar. */
  yaIn: CentroYa | Promise<CentroYa>,
  deps: { prices?: OwnStockSource | null; now?: Date } = {},
): Promise<CentroFicha> {
  const visible = canSeeCentro(user, company);
  // corrida R: las ventas, lugares, personas y sondeo a la vez (antes las ventas primero y lo demás después)
  const restoP = visible
    ? Promise.all([cargarCentro(store, user, company.id), cargarSondeo(store, user, company.id), store.listSondeoRespuestasFor(), avisoCotizar(store, company.id)])
    : null;
  // si las ventas fallan, que no quede una promesa rechazada sin esperar
  restoP?.catch(() => undefined);
  const [ventas, ya] = await Promise.all([store.querySales({ companyRucs: [company.ruc], limit: 2000 }), yaIn]);
  const mias = ventas.filter((s) => !s.isDemo && saleActive(s) && saleCountRuc(s) === company.ruc);
  const resumenVentas = mias.length ? { lineas: mias.length, neumaticos: mias.reduce((n, s) => n + saleUnits(s), 0) } : null;
  const tipo = tipoCliente(company, resumenVentas, { leasingRucs: loadSalesSettings().leasingRucs });
  const base: CentroFicha = {
    visible,
    canEdit: canEditCentro(user, company),
    canTipo: canEditTipoCliente(user, company),
    canPreguntas: canEditPreguntas(user),
    tipo,
    centro: null,
    sondeo: null,
    propuestas: new Map(),
    inactivas: [],
    proveedores: [],
    sunatOpciones: [],
    oportunidad: null,
    aviso: null,
    nombres: new Map(ya.users.map((u) => [u.id, u.nombre])),
  };
  if (!visible) return base;

  const [centro, sondeo, todas, aviso] = await restoP!;
  if (!centro || !sondeo) return base;

  const proveedorIds = new Set(sondeo.preguntas.filter((p) => p.clave === CLAVES.proveedor).map((p) => p.id));
  const proveedores = [...new Set(todas.filter((r) => r.companyId !== company.id && proveedorIds.has(r.preguntaId) && r.valor.tipo === "texto").map((r) => (r.valor as { texto: string }).texto))].sort((a, b) =>
    a.localeCompare(b, "es"),
  );

  const yaFiscal = centro.lugares.some((p) => p.origen === "fiscal");
  const yaLocales = new Set(centro.lugares.filter((p) => p.origen === "anexo").map((p) => p.sunatLocalId));
  const sunatOpciones: SunatOpcion[] = [
    ...(ya.sunat?.direccion && !yaFiscal ? [{ value: "fiscal", texto: `Domicilio fiscal: ${ya.sunat.direccion}` }] : []),
    // en el orden de la ficha (los del departamento de su flota primero) y los mismos que la lista muestra ("ver todos": todos)
    ...(ya.locales?.items ?? []).filter((l) => !yaLocales.has(l.id)).map((l) => ({ value: String(l.id), texto: `Local anexo: ${l.texto}` })),
  ];

  const oportunidad = await cargarOportunidad(store, company, sondeo, { prices: deps.prices ?? null, now: deps.now, respuestasTodas: todas });
  return {
    ...base,
    centro,
    sondeo,
    propuestas: propuestasSondeo(company, sondeo.preguntas, sondeo.respuestas, sondeo.juego, { flota: ya.flota, ventas }),
    inactivas: respuestasInactivas(sondeo.preguntas, sondeo.respuestas, sondeo.juego),
    proveedores,
    sunatOpciones,
    oportunidad,
    aviso,
  };
}
