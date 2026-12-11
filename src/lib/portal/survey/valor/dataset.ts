/**
 * Corrida N — datos de la encuesta de valor para los resultados, con el alcance del usuario:
 *   supervisor y administrador: todo (también las respuestas del enlace general sin empresa);
 *   vendedor (y cualquier otro rol): solo las empresas de las que es dueño (las respuestas sin empresa no son de nadie).
 * Las respuestas de prueba nunca entran (listValueResponses las excluye por defecto).
 * Corrida M: para el vendedor, las respuestas llegan sin la atención del asesor (ni la nota ni sus temas ni el comentario).
 */
import { canSeeAll } from "../../auth/permissions";
import { stripValorAtencion } from "../atencion";
import type { Company, PortalStore, PortalUser, TipoCliente, ValueInvite, ValueSurveyLink, ValueSurveyResponse } from "../../store/types";
import { tiposDe } from "../../dashboard/tipo-filtro";
import { loadSalesSettings } from "../../sales/config";

/** Una respuesta con su empresa (null = enlace general sin empresa reconocida). */
export interface ValorItem {
  r: ValueSurveyResponse;
  company: Company | null;
  /** Corrida P: tipo de cliente de la empresa (confirmado o sugerido), calculado una vez al cargar. */
  tipo?: TipoCliente;
}

export interface ValorDataset {
  /** Respuestas reales (parciales y completas), más reciente primero. */
  items: ValorItem[];
  invites: ValueInvite[];
  links: ValueSurveyLink[];
  companies: Map<number, Company>;
  users: PortalUser[];
  /** "todo" = supervisor/administrador; "propio" = solo sus empresas. */
  scope: "todo" | "propio";
}

type ScopeUser = Pick<PortalUser, "id" | "rol" | "activo">;

/** ¿Puede este usuario ver la respuesta de esta empresa en los resultados? */
export function canSeeValorCompany(user: ScopeUser, company: Pick<Company, "ownerUserId"> | null): boolean {
  if (canSeeAll(user)) return true;
  return !!company && company.ownerUserId === user.id;
}

/** Arma el conjunto a partir de lo leído del store (puro: las pruebas lo usan sin store). */
export function buildValorDataset(
  user: ScopeUser,
  input: { responses: ValueSurveyResponse[]; invites: ValueInvite[]; links: ValueSurveyLink[]; companies: Company[]; users: PortalUser[] },
): ValorDataset {
  const companies = new Map(input.companies.map((c) => [c.id, c]));
  const all = canSeeAll(user);
  const inScope = (companyId: number | null) => (companyId === null ? all : canSeeValorCompany(user, companies.get(companyId) ?? null));
  return {
    // corrida M: el vendedor no recibe la calificación de su atención respuesta por respuesta (anonimato)
    items: input.responses
      .filter((r) => !r.esPrueba && inScope(r.companyId))
      .map((r) => ({ r: all ? r : { ...r, answers: stripValorAtencion(r.answers) }, company: r.companyId === null ? null : (companies.get(r.companyId) ?? null) })),
    invites: input.invites.filter((i) => inScope(i.companyId)),
    links: input.links.filter((l) => inScope(l.companyId)),
    companies,
    users: input.users,
    scope: all ? "todo" : "propio",
  };
}

export async function loadValorDataset(store: PortalStore, user: ScopeUser): Promise<ValorDataset> {
  const all = canSeeAll(user);
  // corrida R: el resumen de ventas (para el tipo de cliente) va en la misma tanda; las empresas, en una sola consulta
  // (antes una por empresa con enlace, invitación o respuesta: ~200 en producción)
  const ventasP = store.salesByClient();
  ventasP.catch(() => undefined);
  const [responses, invites, links, users] = await Promise.all([
    store.listValueResponses(all ? {} : { ownerUserId: user.id }),
    store.listValueInvites(),
    store.listValueLinks(),
    store.listUsers(),
  ]);
  const ids = new Set<number>();
  for (const r of responses) if (r.companyId !== null) ids.add(r.companyId);
  for (const i of invites) ids.add(i.companyId);
  for (const l of links) ids.add(l.companyId);
  const byId = new Map((await store.getCompaniesByIds([...ids])).map((c) => [c.id, c]));
  const companies = [...ids].map((id) => byId.get(id)).filter((c): c is Company => !!c);
  const ds = buildValorDataset(user, { responses, invites, links, companies, users });
  const faltan = companies.some((c) => !c.tipoCliente);
  const tipos = tiposDe(companies, faltan ? await ventasP : [], faltan ? loadSalesSettings().leasingRucs : []);
  for (const it of ds.items) if (it.company) it.tipo = tipos.get(it.company.id);
  return ds;
}
