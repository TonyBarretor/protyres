/**
 * Corrida T (2d) — contexto corto: la última empresa mencionada por el vendedor (por defecto 30 minutos,
 * config/portal.json → conversacion.contextoMinutos) resuelve lo que se dice sin nombrarla: _agéndale una llamada mañana_,
 * _¿cuál es su dirección?_, _su última venta_, _llámale el viernes_.
 *
 * No es una memoria de chat: es el `lastCompany` / `prevCompany` del estado del portal, que ya escribe resolveCompany
 * (bot/companies.ts) cada vez que un comando o un reporte resuelve una empresa. Si las dos últimas empresas distintas se
 * nombraron con menos de `dudaEntreEmpresasMinutos` entre ellas, hay duda: se pregunta con un botón por empresa (id = el
 * comando ya armado con su RUC, que el router entiende tal cual).
 *
 * La frase se reescribe como el comando explícito con el RUC ("dirección 20602221505", "llamar a 20602221505 mañana") y
 * sigue por el mismo camino que si se hubiera escrito así.
 */
import type { Company, PortalConversation, PortalStore } from "../store/types";
import { fold } from "../../tyre/brands";
import { conversacionConfig } from "./conversacion-config";
import { recentCompaniesOf } from "./state";

/** La última empresa del contexto (o las dos si hay duda); vacía si no hay o pasó el plazo. */
export interface UltimaEmpresa {
  company: Company | null;
  /** Dos candidatas cuando hay duda (la más reciente primero). */
  duda: Company[];
}

export async function ultimaEmpresa(store: PortalStore, conv: PortalConversation | null, now: Date): Promise<UltimaEmpresa> {
  const cfg = conversacionConfig();
  const ttl = cfg.contextoMinutos * 60_000;
  const recent = recentCompaniesOf(conv).filter((c) => now.getTime() - c.at.getTime() <= ttl);
  if (!recent.length) return { company: null, duda: [] };
  const [last, prev] = recent;
  const companies = await store.getCompaniesByIds(recent.map((r) => r.id)).catch(() => [] as Company[]);
  const byId = (id: number) => companies.find((c) => c.id === id) ?? null;
  const a = byId(last.id);
  if (!a) return { company: null, duda: [] };
  const b = prev ? byId(prev.id) : null;
  if (b && Math.abs(last.at.getTime() - prev!.at.getTime()) < cfg.dudaEntreEmpresasMinutos * 60_000) return { company: null, duda: [a, b] };
  return { company: a, duda: [] };
}

/** Una frase que habla de "la empresa de la que veníamos hablando" y cómo armar el comando con su RUC. */
export interface ReferenciaEmpresa {
  /** Para el mensaje de duda / sin contexto: "agendar la llamada", "ver su dirección". */
  que: string;
  comando(ruc: string): string;
}

const AGENDA_VERBO: Record<string, string> = { llamada: "llamar a", llamar: "llamar a", whatsapp: "WhatsApp a", mensaje: "WhatsApp a", correo: "correo a", mail: "correo a", visita: "visitar a", cita: "visitar a" };

/**
 * "agéndale una llamada mañana", "prográmale una visita el viernes 10am", "llámale el lunes", "escríbele por WhatsApp
 * mañana", "mándale un correo en 3 días", "¿cuál es su dirección?", "su última venta", "¿cómo va?", "su estado", "su
 * sondeo", "su centro de compra", "su sector", "su ficha". null = no es una referencia (sigue el enrutamiento de siempre).
 */
export function parseReferencia(raw: string): ReferenciaEmpresa | null {
  const text = (raw ?? "").trim().replace(/^[¿¡\s]+|[\s.!?¿¡]+$/g, "");
  if (!text || /[\r\n]/.test(text)) return null;
  const t = fold(text);
  // agendar con pronombre ("le"): el resto (la fecha) se pasa tal cual
  const ag = /^(?:agendale|programale|ponle|anotale)\s+(?:una?\s+)?(llamada|whatsapp|mensaje|correo|mail|visita|cita)(?:\s+(.*))?$/.exec(t);
  if (ag) {
    const rest = restOf(text, t, ag[2]);
    const verbo = AGENDA_VERBO[ag[1]];
    return { que: `agendar ${ag[1] === "llamada" ? "la llamada" : ag[1] === "visita" || ag[1] === "cita" ? "la visita" : `el ${ag[1]}`}`, comando: (ruc) => `${verbo} ${ruc}${rest ? ` ${rest}` : ""}` };
  }
  const v = /^(llamale|llamalo|llamala|escribele|whatsappeale|mandale\s+(?:un\s+)?(?:whatsapp|mensaje)|mandale\s+(?:un\s+)?(?:correo|mail)|visitale|visitalo|visitala)(?:\s+(?:por\s+whatsapp))?\s+(\S.*)$/.exec(t);
  if (v) {
    const rest = restOf(text, t, v[2]);
    const verbo = /^llam/.test(v[1]) ? "llamar a" : /correo|mail/.test(v[1]) ? "correo a" : /^visit/.test(v[1]) ? "visitar a" : "WhatsApp a";
    return { que: verbo.replace(/ a$/, "").toLowerCase(), comando: (ruc) => `${verbo} ${ruc} ${rest}` };
  }
  if (/^(?:y\s+)?(?:cual\s+es\s+|dame\s+|pasame\s+|cual\s+es\s+la\s+)?su\s+direccion(?:\s+fiscal)?$|^(?:y\s+)?donde\s+queda(?:n)?$|^como\s+llego$/.test(t)) return { que: "ver su dirección", comando: (ruc) => `direccion ${ruc}` };
  if (/^(?:y\s+)?(?:cual\s+(?:es|fue)\s+)?(?:dame\s+)?su\s+ultima\s+venta$|^(?:y\s+)?(?:sus\s+)?ultimas\s+ventas$|^(?:y\s+)?cuando\s+(?:fue\s+)?(?:nos\s+)?(?:compro|compraron)(?:\s+por\s+ultima\s+vez)?$/.test(t)) return { que: "ver su última venta", comando: (ruc) => `ultima venta ${ruc}` };
  if (/^(?:y\s+)?(?:como\s+va(?:mos)?(?:\s+con\s+(?:el|ella|ellos))?|(?:cual\s+es\s+|ver\s+)?su\s+estado|en\s+que\s+paso\s+(?:va|esta))$/.test(t)) return { que: "ver su estado", comando: (ruc) => `estado ${ruc}` };
  if (/^(?:y\s+)?(?:ver\s+|completa(?:r)?\s+)?su\s+sondeo$|^(?:y\s+)?que\s+(?:le\s+)?falta\s+del\s+sondeo$/.test(t)) return { que: "ver su sondeo", comando: (ruc) => `sondeo ${ruc}` };
  if (/^(?:y\s+)?(?:ver\s+)?su\s+centro(?:\s+de\s+compras?)?$|^(?:y\s+)?sus\s+lugares$/.test(t)) return { que: "ver su centro de compra", comando: (ruc) => `centro ${ruc}` };
  if (/^(?:y\s+)?(?:cual\s+es\s+|ver\s+)?su\s+sector$/.test(t)) return { que: "ver su sector", comando: (ruc) => `sector ${ruc}` };
  if (/^(?:y\s+)?(?:ver\s+|dame\s+|pasame\s+)?su\s+ficha$|^(?:y\s+)?(?:ver\s+)?sus\s+(?:contactos|datos)$/.test(t)) return { que: "ver su ficha", comando: (ruc) => `empresa ${ruc}` };
  return null;
}

/** Lo que sigue en el texto original (con tildes y mayúsculas) a partir de la parte plegada `tail`. */
function restOf(original: string, folded: string, tail: string | undefined): string {
  if (!tail) return "";
  const at = folded.lastIndexOf(tail);
  if (at < 0) return tail;
  // fold no cambia el largo salvo signos: si las palabras coinciden, se usa lo original
  const words = original.split(/\s+/);
  const n = tail.split(" ").filter(Boolean).length;
  return words.slice(words.length - n).join(" ") || tail;
}
