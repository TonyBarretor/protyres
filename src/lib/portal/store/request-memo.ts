/**
 * Corrida R — una misma lectura no sale dos veces en la misma petición. Las pantallas del vendedor (ficha, Hoy, Match)
 * juntan varios cargadores que piden lo mismo por su cuenta (la empresa, el resumen del paso 1, las preguntas y respuestas
 * del sondeo, los usuarios, la última corrida de Match): en la ficha eran 4 lecturas de la empresa y 2 de casi todo lo
 * demás, algunas en serie. `requestStore()` devuelve el store envuelto: las lecturas de MEMO con los mismos argumentos
 * comparten una consulta durante la petición (React `cache`: una memoria por petición; fuera de una petición de
 * componentes del servidor, como en una server action o un comando, cada llamada crea su propia memoria).
 *
 * - Cada quien recibe su copia (structuredClone): nadie ve lo que otro ordenó o cambió en su arreglo.
 * - Cualquier llamada que no sea una lectura conocida (una escritura, p. ej. sembrar las preguntas del sondeo) vacía la
 *   memoria: lo que se lea después sale de la base.
 * - Nada se guarda más allá de la petición: los datos del vendedor siguen frescos en la siguiente.
 */
import { cache } from "react";
import { getPortalStore } from "./index";
import type { PortalStore } from "./types";

/** Lecturas que se comparten dentro de la petición (mismos argumentos -> una consulta). */
const MEMO = new Set<string>([
  "getCompany",
  "getCompaniesByIds",
  "listUsers",
  "centroResumen",
  "listSondeoPreguntas",
  "listSondeoRespuestas",
  "listSondeoRespuestasFor",
  "latestMatchRun",
  "listMatchProducts",
  "getSunat",
  "listSunatLocales",
  "listContacts",
  "listContactsFor",
  "listPlaces",
  "getOpenOpportunity",
  "listOpportunities",
  "querySales",
  "participation",
  "salesByClient",
  "listActivities",
  "getCredit",
  "listValueResponses",
  "fleetByBrand",
  "listMatchVisits",
  "listAppointments",
  "getPortalConversation",
]);

/** Otras lecturas: pasan sin memoria y sin vaciarla. Todo lo demás vacía la memoria. */
// corrida U: `model…` (modelSuggestions, modelStatsData) son lecturas; antes vaciaban la memoria y la ficha volvía a leer la empresa
const READ = /^(get|list|count|search|query|latest|best|fleet|sales|participation|centro|match|data|last|current|peek|existing|scoring|stage|credit|find|company|model)/;

export function memoReads<S extends object>(store: S): S {
  let memo = new Map<string, Promise<unknown>>();
  return new Proxy(store, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof prop !== "string" || typeof value !== "function") return value;
      if (MEMO.has(prop)) {
        return (...args: unknown[]) => {
          const key = `${prop}:${JSON.stringify(args)}`;
          let p = memo.get(key);
          if (!p) {
            p = Promise.resolve((value as (...a: unknown[]) => unknown).apply(target, args));
            memo.set(key, p);
            // un error no queda guardado: la siguiente llamada lo vuelve a intentar
            p.catch(() => {
              if (memo.get(key) === p) memo.delete(key);
            });
          }
          return p.then((v) => structuredClone(v));
        };
      }
      if (READ.test(prop)) return (value as (...a: unknown[]) => unknown).bind(target);
      return (...args: unknown[]) => {
        memo = new Map();
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

/** El store del portal con las lecturas compartidas durante esta petición. */
export const requestStore = cache(async (): Promise<PortalStore> => memoReads(await getPortalStore()));
