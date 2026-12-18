/**
 * Corrida U (4) — sector del cliente (rubro del negocio: minería, construcción, avícola…), config/portal.json → `sector`.
 * No es el `sector` de siempre de la empresa (carga / pasajeros / mixto, que sale del padrón del MTC): ese sigue igual.
 *
 *  - lista: los sectores que se pueden elegir (id estable que se guarda; label que se ve; alias opcionales para el bot y la
 *    voz). Un id que se quita de la lista deja de mostrarse (la empresa vuelve a "Sin clasificar" en pantalla) pero el dato
 *    guardado no se borra.
 *  - reglas del sugerido, en este orden (la primera que da evidencia manda; sin evidencia: "Sin clasificar", no se adivina):
 *      1. sondeo: la respuesta vigente a la pregunta de esa clave (p. ej. servicio = "Mina" → minería).
 *      2. razonSocial: alguna palabra de la razón social EMPIEZA con una de la lista (sin tildes ni mayúsculas; "construc"
 *         toma CONSTRUCTORA y CONSTRUCCIONES); de 3 letras o menos va como palabra entera ("gas" no toma GASTON); con
 *         espacio es una frase de palabras completas ("transporte de personal").
 *      3. clases: el % de la flota del padrón cuya clase (o carrocería, si el padrón la trae) contiene uno de los patrones
 *         llega a `minPct` (y al menos `minUnidades` vehículos).
 *      4. padron: el sector del padrón (carga / pasajeros / mixto) → un sector de la lista (p. ej. pasajeros → Pasajeros).
 */
import { z } from "zod";

const Id = z.string().regex(/^[a-z0-9_]+$/, "id de sector: minúsculas, números y _");

export const SectorItemSchema = z.object({ id: Id, label: z.string().min(1), alias: z.array(z.string()).default([]) });

export const SectorSchema = z.looseObject({
  lista: z
    .array(SectorItemSchema)
    .min(1)
    .default([
      { id: "cisterna", label: "Cisterna / combustibles", alias: ["cisterna", "combustibles", "combustible", "cisternas"] },
      { id: "mineria", label: "Minería", alias: ["mina", "minera", "minero"] },
      { id: "construccion", label: "Construcción", alias: ["obra", "obras", "constructora"] },
      { id: "avicola", label: "Avícola", alias: ["pollos", "granja"] },
      { id: "agroindustria", label: "Agroindustria", alias: ["agro", "agricola", "agroindustrial"] },
      { id: "carga_general", label: "Carga general", alias: ["carga"] },
      { id: "pasajeros", label: "Pasajeros", alias: ["buses", "transporte de pasajeros"] },
      { id: "courier", label: "Courier y distribución", alias: ["courier", "distribucion", "reparto"] },
      { id: "residuos", label: "Residuos y servicios", alias: ["residuos", "basura", "limpieza", "servicios"] },
      { id: "otro", label: "Otro", alias: [] },
    ]),
  reglas: z
    .object({
      sondeo: z
        .array(z.object({ clave: z.string().min(1), opcion: z.string().min(1), sector: Id }))
        .default([
          { clave: "servicio", opcion: "Pasajeros", sector: "pasajeros" },
          { clave: "servicio", opcion: "Carga", sector: "carga_general" },
          { clave: "servicio", opcion: "Construcción", sector: "construccion" },
          { clave: "servicio", opcion: "Mina", sector: "mineria" },
        ]),
      razonSocial: z
        .array(z.object({ sector: Id, palabras: z.array(z.string().min(2)).min(1) }))
        .default([
          { sector: "cisterna", palabras: ["cisterna", "combustible", "petrol", "petroper", "hidrocarburo", "grifo", "gas", "glp"] },
          { sector: "mineria", palabras: ["miner", "mining", "minas"] },
          { sector: "construccion", palabras: ["construc", "concret", "agregados", "edifica", "obras civiles"] },
          { sector: "avicola", palabras: ["avicol", "avicult", "pollo"] },
          { sector: "agroindustria", palabras: ["agro", "agric", "azucar"] },
          { sector: "residuos", palabras: ["residuo", "ambiental", "reciclaj", "saneamiento", "limpieza publica"] },
          { sector: "courier", palabras: ["courier", "encomienda", "distribu", "delivery", "reparto"] },
          { sector: "pasajeros", palabras: ["turismo", "tours", "pasajero", "expreso", "transporte de personal", "bus", "buses"] },
          { sector: "carga_general", palabras: ["carga", "cargo", "freight"] },
        ]),
      clases: z
        .array(z.object({ sector: Id, patrones: z.array(z.string().min(2)).min(1), minPct: z.number().min(1).max(100).default(50), minUnidades: z.number().int().min(1).default(1) }))
        .default([
          { sector: "pasajeros", patrones: ["omnibus", "microbus", "minibus"], minPct: 50, minUnidades: 1 },
          { sector: "cisterna", patrones: ["cisterna", "tanque"], minPct: 30, minUnidades: 1 },
          { sector: "construccion", patrones: ["volquete", "mezclador", "hormigon"], minPct: 30, minUnidades: 1 },
          { sector: "residuos", patrones: ["compactador", "recolector"], minPct: 30, minUnidades: 1 },
        ]),
      padron: z.record(z.string(), Id).default({ pasajeros: "pasajeros" }),
    })
    .prefault({}),
});

export type SectorConfig = z.infer<typeof SectorSchema>;
export type SectorItem = z.infer<typeof SectorItemSchema>;
