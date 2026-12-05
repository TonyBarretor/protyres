/**
 * Corrida O — umbrales del semáforo de /portal/datos y del comando `datos` (config/portal.json → datos.umbralesDias).
 * Días desde la fecha de los datos (la del archivo de stock o de la lista, la última venta del reporte, el corte del
 * padrón) tras los que una fuente pasa a "Desactualizado".
 *
 * Valores por defecto y por qué:
 *  - stock 7: el stock propio cambia todos los días y el vendedor cotiza con él (pedido de la especificación).
 *  - ventas 35: el reporte de Odoo es mensual; 35 días deja margen para cargarlo a inicios de mes (especificación).
 *  - precios 30: listas de proveedores; el cotizador ya marca un precio de más de 30 días (pricing.stalePriceDays).
 *  - listaPropia 60: la lista de precios propia cambia menos que las de los proveedores.
 *  - proveedores 180: contactos de proveedores; cambian poco (las condiciones de cada pedido se recuerdan aparte).
 *  - mtc 400: el padrón del MTC sale una vez al año (corte al 31/12); 400 días desde el corte dan tiempo al siguiente.
 *  - sunat 45: el padrón reducido de SUNAT sale a diario pero las direcciones cambian poco: una vez al mes y algo basta.
 *  - match 7: Match Venta se recalcula al cargar stock o ventas; más viejo que el stock ya no refleja lo disponible.
 *  - puntajes 35: el puntaje se recalcula con las ventas (mensuales).
 * `stockParcialMinPct` (70): seguro contra PDF de stock parciales (ver own-stock-load.ts).
 * `avisoStock`: el bot dice "Ojo: stock propio del 23/11" una vez al día por vendedor, al cotizar, si el stock pasa su umbral.
 */
import { z } from "zod";

const Days = z.number().int().min(1).max(3650);

export const DatosSchema = z.looseObject({
  umbralesDias: z
    .object({
      stock: Days.default(7),
      ventas: Days.default(35),
      precios: Days.default(30),
      listaPropia: Days.default(60),
      proveedores: Days.default(180),
      mtc: Days.default(400),
      sunat: Days.default(45),
      match: Days.default(7),
      puntajes: Days.default(35),
    })
    .prefault({}),
  avisoStock: z.boolean().default(true),
  /**
   * Un PDF de stock propio nuevo reemplaza todo el stock propio (lo que no trae queda en 0). Si trae menos de este % de
   * los productos que hoy tienen stock, no se reemplaza solo: se pregunta «Reemplazar todo» o «Solo actualizar los que trae».
   */
  stockParcialMinPct: z.number().min(0).max(100).default(70),
});

export type DatosConfig = z.infer<typeof DatosSchema>;
export type Umbrales = DatosConfig["umbralesDias"];
