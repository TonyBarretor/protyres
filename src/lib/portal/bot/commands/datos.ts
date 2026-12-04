/**
 * Corrida O — `datos` (supervisor y administrador): qué datos están cargados en el sistema y de qué fecha, en pocas líneas,
 * con el enlace a /portal/datos (detalle y subida de archivos). Al vendedor, una línea amable.
 */
import { portalBaseUrl } from "../../auth/tokens";
import { loadPortalConfig } from "../../config";
import { loadInventory } from "../../datos/inventory";
import { inventoryBotText } from "../../datos/summary";
import { canSeeData } from "../../ui/permissions";
import { loadSettings, type Settings } from "../../../settings";
import { getStore } from "../../../store";
import type { PriceStore } from "../../../store/types";
import { registerPortalCommand } from "../registry";

export const DATOS_PATH = "/portal/datos";
export const DATOS_SOLO_SUPERVISOR = "El resumen de *datos* del sistema es para el supervisor y el administrador. Si ves algo raro en el stock o en los precios, avísales.";

export interface DatosBotDeps {
  priceStore?: PriceStore;
  settings?: Settings;
}

let deps: DatosBotDeps = {};

/** Tests y simulador: store de precios y configuración del cotizador (null vuelve a getStore / loadSettings). */
export function configureDatosBot(d: DatosBotDeps | null): void {
  deps = d ?? {};
}

registerPortalCommand("datos", async (ctx) => {
  if (!canSeeData(ctx.user)) {
    await ctx.reply(DATOS_SOLO_SUPERVISOR);
    return;
  }
  const cfg = loadPortalConfig();
  const settings = deps.settings ?? loadSettings();
  const list = await loadInventory(deps.priceStore ?? (await getStore()), ctx.store, { customers: settings.customers, umbrales: cfg.datos.umbralesDias, mtcCut: cfg.import.currentCut, now: ctx.now });
  await ctx.reply(inventoryBotText(list, ctx.now, `${portalBaseUrl(ctx.env)}${DATOS_PATH}`));
});
