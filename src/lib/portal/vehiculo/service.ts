/**
 * Corrida M (sección 12) — guardar el modelo de un vehículo (una placa y, por defecto, su grupo como "modelo probable del
 * grupo") o de todos los de una marca de la empresa, y la tabla modelo -> medida. Lo usan la ficha (asistente "Consultar en
 * SUNARP"), el bot (texto y voz), el importador de la lista de flota y /portal/modelos.
 *
 * LÍMITE: nada de aquí consulta SUNARP ni ningún otro sitio. El portal ayuda a una persona a consultar (copia la placa y
 * abre el sitio oficial en otra pestaña) y guarda lo que ella encontró. vehiculo/sin-sunarp.test.ts lo vigila.
 *
 * Tras cada cambio que puede mover la medida de una empresa se recalculan su puntaje y su Match Venta (solo esas empresas).
 */
import { loadPortalConfig } from "../config";
import { recalcMatchTrasSondeo } from "../match/recalc";
import { recalcScoresSafely, type PriceSizesSource } from "../scoring/recalc";
import type { Company, FleetModelVehicle, ModeloMedida, ModeloOrigen, PortalStore, PortalUser } from "../store/types";
import { canonicalTyre, cleanModelo, marcaKey, modeloKey, placaDisplay, placaKey, textKey } from "./keys";
import { marcaDeFlota } from "./marcas";
import { agruparFlota, grupoKey, type GrupoFlota } from "./muestreo";

type UserLike = Pick<PortalUser, "id" | "nombre" | "rol" | "activo">;

export { SUNARP_CONSULTA_URL } from "./sunarp";

export const ORIGEN_LABEL: Record<ModeloOrigen, string> = {
  lista_cliente: "lista del cliente",
  sunarp_usuario: "consulta SUNARP",
  inspeccion: "inspección",
  dictado: "dictado",
};

/** Registrar modelos: supervisor, admin y técnico siempre; el vendedor en sus empresas y en las que no tienen dueño. */
export function canEditModelo(user: UserLike | null | undefined, company: Pick<Company, "ownerUserId"> | null | undefined): boolean {
  if (!user || !user.activo || !company) return false;
  if (user.rol === "supervisor" || user.rol === "admin" || user.rol === "tecnico") return true;
  return user.rol === "vendedor" && (company.ownerUserId === null || company.ownerUserId === user.id);
}

/** La tabla modelo -> medida: supervisor y administrador. */
export function canEditModeloMedida(user: UserLike | null | undefined): boolean {
  return !!user && user.activo && (user.rol === "supervisor" || user.rol === "admin");
}

export const NO_EDITA_MODELO = "Esa empresa es de otro vendedor: no puedes registrar sus modelos.";

/** "Volkswagen 17.230" con marca VOLKSWAGEN -> "17.230" (la marca dicha delante del modelo no es parte del modelo). */
export function quitarMarca(modelo: string, marca: string | null): string {
  const m = cleanModelo(modelo);
  if (!marca) return m;
  const words = m.split(" ");
  const full = textKey(marca);
  for (let n = Math.min(3, words.length - 1); n >= 1; n--) {
    const head = textKey(words.slice(0, n).join(" "));
    // la marca entera, un alias ("VW", "Mercedes") o su comienzo ("Mercedes" de MERCEDES BENZ), nunca algo más largo
    if (head.length >= 2 && (head === full || (head.length >= 3 && full.startsWith(head)) || (marcaDeFlota(head, [marca]) === marca && head.length < full.length))) return words.slice(n).join(" ");
  }
  return m;
}

export interface ModeloDeps {
  prices?: PriceSizesSource | null;
  log?: (m: string) => void;
  now?: Date;
}

/** Recalcula puntaje y Match Venta de esas empresas (nunca rompe a quien llama). */
export async function recalcTrasModelo(store: PortalStore, companyIds: number[], deps: ModeloDeps = {}): Promise<void> {
  const ids = [...new Set(companyIds)];
  if (!ids.length) return;
  const log = deps.log ?? (() => undefined);
  await recalcScoresSafely(store, loadPortalConfig().scoring, { companyIds: ids, prices: deps.prices ?? null, now: deps.now, why: "modelo del vehículo", log });
  for (const id of ids) await recalcMatchTrasSondeo(store, id, { cambioMatch: true, log, now: deps.now });
}

export type GuardarModeloResult =
  | { ok: true; mensaje: string; placa: string; modelo: string; aplicadas: number; grupo: GrupoFlota; medidaOe: string | null; sinMedida: boolean }
  | { ok: false; error: string };

async function medidaDe(store: PortalStore, marca: string | null, modelo: string): Promise<ModeloMedida | null> {
  const mk = marcaKey(marca);
  if (!mk) return null;
  const k = modeloKey(modelo);
  return (await store.listModeloMedidas()).find((m) => m.marcaKey === mk && m.modeloKey === k) ?? null;
}

const unid = (n: number) => `${n} unidad${n === 1 ? "" : "es"}`;

/**
 * El modelo de una placa del padrón de la empresa (confirmado) y, con `aplicarGrupo`, el mismo como probable en las demás
 * placas de su grupo (marca + clase + año + ejes) que no tengan uno confirmado.
 */
export async function guardarModeloPlaca(
  store: PortalStore,
  user: UserLike,
  company: Company,
  input: { placa: string; modelo: string; origen: ModeloOrigen; aplicarGrupo: boolean; canal: string },
  deps: ModeloDeps = {},
  view?: FleetModelVehicle[],
): Promise<GuardarModeloResult> {
  if (!canEditModelo(user, company)) return { ok: false, error: NO_EDITA_MODELO };
  const vehicles = view ?? (await store.fleetModelView(company.id));
  const key = placaKey(input.placa);
  const v = vehicles.find((x) => placaKey(x.placa) === key);
  if (!key || !v) return { ok: false, error: `La placa ${placaDisplay(input.placa || "?")} no está en la flota de ${company.razonSocial}.` };
  const modelo = quitarMarca(input.modelo, v.marca);
  if (!modelo) return { ok: false, error: "Escribe el modelo (por ejemplo: 17.230, O500, FH 460)." };
  const at = deps.now ?? new Date();
  await store.saveVehicleModels([{ placa: v.placa, marca: v.marca, modelo, origen: input.origen, probable: false, userId: user.id, at }]);
  const gk = grupoKey(v);
  const otros = input.aplicarGrupo ? vehicles.filter((x) => x.id !== v.id && grupoKey(x) === gk) : [];
  const r = otros.length
    ? await store.saveVehicleModels(
        otros.map((x) => ({ placa: x.placa, marca: x.marca, modelo, origen: input.origen, probable: true, userId: user.id, at })),
        { keepConfirmed: true },
      )
    : { saved: 0, skipped: 0 };
  const mm = await medidaDe(store, v.marca, modelo);
  const marca = v.marca ?? "";
  const grupoTxt = r.saved ? ` y como probable a ${unid(r.saved)} más de su grupo` : "";
  await store.addActivity({
    companyId: company.id,
    userId: user.id,
    tipo: "nota",
    texto: `${user.nombre} registró el modelo ${[marca, modelo].filter(Boolean).join(" ")} de la placa ${placaDisplay(v.placa)} (${ORIGEN_LABEL[input.origen]})${grupoTxt}.`,
    canal: input.canal,
    data: { evento: "modelo_vehiculo", placa: v.placa, modelo, origen: input.origen, grupo: r.saved },
    occurredAt: at,
  });
  await recalcTrasModelo(store, [company.id], deps);
  const after = await store.fleetModelView(company.id);
  const grupo = agruparFlota(after.filter((x) => grupoKey(x) === gk))[0];
  const medidaTxt = mm ? ` Medida de equipo original: ${mm.medidaOe} (confianza alta).` : " Ese modelo aún no tiene medida en la tabla: queda en «Modelos sin medida» para el área técnica.";
  return {
    ok: true,
    mensaje: `Modelo ${modelo} guardado en ${placaDisplay(v.placa)}${grupoTxt}.${medidaTxt}`,
    placa: v.placa,
    modelo,
    aplicadas: r.saved,
    grupo,
    medidaOe: mm?.medidaOe ?? null,
    sinMedida: !mm,
  };
}

export type GuardarMarcaResult =
  | { ok: true; mensaje: string; marca: string; modelo: string; aplicadas: number; confirmadas: number; medidaOe: string | null }
  | { ok: false; error: string; marcas?: string[] };

/**
 * "Los buses Mercedes de ZBUSS son O500": el modelo como probable en todos los vehículos de esa marca (y de esas clases, si
 * se dijo el tipo) de la empresa, sin pisar los confirmados.
 */
export async function guardarModeloMarca(
  store: PortalStore,
  user: UserLike,
  company: Company,
  input: { marca: string; clases: string[] | null; modelo: string; origen: ModeloOrigen; canal: string },
  deps: ModeloDeps = {},
): Promise<GuardarMarcaResult> {
  if (!canEditModelo(user, company)) return { ok: false, error: NO_EDITA_MODELO };
  const vehicles = await store.fleetModelView(company.id);
  const marcas = [...new Set(vehicles.map((v) => v.marca).filter((m): m is string => !!m))];
  const marca = marcaDeFlota(input.marca, marcas);
  if (!marca) return { ok: false, error: `${company.razonSocial} no tiene vehículos ${input.marca} en el padrón.`, marcas };
  const modelo = quitarMarca(input.modelo, marca);
  if (!modelo) return { ok: false, error: "Falta el modelo." };
  const target = vehicles.filter((v) => v.marca === marca && (!input.clases || (v.clase !== null && input.clases.includes(v.clase))));
  if (!target.length) return { ok: false, error: `${company.razonSocial} no tiene ${input.clases?.join(" / ").toLowerCase() ?? "vehículos"} ${marca} en el padrón.`, marcas };
  const at = deps.now ?? new Date();
  const r = await store.saveVehicleModels(
    target.map((v) => ({ placa: v.placa, marca: v.marca, modelo, origen: input.origen, probable: true, userId: user.id, at })),
    { keepConfirmed: true },
  );
  const mm = await medidaDe(store, marca, modelo);
  const tipo = input.clases ? ` (${input.clases.join(", ").toLowerCase()})` : "";
  await store.addActivity({
    companyId: company.id,
    userId: user.id,
    tipo: "nota",
    texto: `${user.nombre} registró el modelo ${marca} ${modelo} como probable en ${unid(r.saved)}${tipo}.`,
    canal: input.canal,
    data: { evento: "modelo_vehiculo", marca, modelo, origen: input.origen, grupo: r.saved },
    occurredAt: at,
  });
  await recalcTrasModelo(store, [company.id], deps);
  const keep = r.skipped ? ` (${unid(r.skipped)} ya tenía${r.skipped === 1 ? "" : "n"} su modelo confirmado y no cambi${r.skipped === 1 ? "ó" : "aron"})` : "";
  const medidaTxt = mm ? ` Medida de equipo original: ${mm.medidaOe}.` : " Ese modelo aún no tiene medida en la tabla: queda en «Modelos sin medida».";
  return { ok: true, mensaje: `${marca} ${modelo} como modelo probable de ${unid(r.saved)}${tipo}${keep}.${medidaTxt}`, marca, modelo, aplicadas: r.saved, confirmadas: r.skipped, medidaOe: mm?.medidaOe ?? null };
}

// ── tabla modelo -> medida ──

export type ModeloMedidaResult = { ok: true; mensaje: string; row: ModeloMedida; empresas: number } | { ok: false; error: string };

export async function guardarModeloMedida(
  store: PortalStore,
  user: UserLike,
  input: { marca: string; modelo: string; medidaOe: string; alternativas: string[]; fuente: string | null },
  deps: ModeloDeps = {},
): Promise<ModeloMedidaResult> {
  if (!canEditModeloMedida(user)) return { ok: false, error: "La tabla de modelos la editan el supervisor y el administrador." };
  if (!marcaKey(input.marca) || !cleanModelo(input.modelo)) return { ok: false, error: "Escribe la marca y el modelo." };
  const medida = canonicalTyre(input.medidaOe);
  if (!medida) return { ok: false, error: `«${input.medidaOe}» no es una medida de llanta (ejemplo: 295/80R22.5).` };
  const malas = input.alternativas.filter((a) => a.trim() && !canonicalTyre(a));
  if (malas.length) return { ok: false, error: `No reconozco ${malas.map((m) => `«${m}»`).join(", ")} como medida.` };
  const row = await store.saveModeloMedida({ ...input, medidaOe: medida, userId: user.id, at: deps.now });
  const empresas = await store.companiesWithModel(row.marcaKey, row.modeloKey);
  await recalcTrasModelo(store, empresas, deps);
  return { ok: true, mensaje: `${row.marca} ${row.modelo}: ${row.medidaOe}${row.alternativas.length ? ` (alternativas: ${row.alternativas.join(", ")})` : ""}. ${empresas.length ? `Recalculadas ${empresas.length} empresa${empresas.length === 1 ? "" : "s"}.` : ""}`.trim(), row, empresas: empresas.length };
}

export async function borrarModeloMedida(store: PortalStore, user: UserLike, id: number, deps: ModeloDeps = {}): Promise<{ ok: true; mensaje: string } | { ok: false; error: string }> {
  if (!canEditModeloMedida(user)) return { ok: false, error: "La tabla de modelos la editan el supervisor y el administrador." };
  const row = (await store.listModeloMedidas()).find((m) => m.id === id);
  if (!row || !(await store.deleteModeloMedida(id))) return { ok: false, error: "Ese modelo ya no está en la tabla." };
  await recalcTrasModelo(store, await store.companiesWithModel(row.marcaKey, row.modeloKey), deps);
  return { ok: true, mensaje: `${row.marca} ${row.modelo} salió de la tabla.` };
}
