/**
 * Corrida N — datos de la encuesta de valor para los resultados, con el alcance del usuario:
 *   supervisor y administrador: todo (también las respuestas del enlace general sin empresa);
 *   vendedor (y cualquier otro rol): solo las empresas de las que es dueño (las respuestas sin empresa no son de nadie).
 * Las respuestas de prueba nunca entran (listValueResponses las excluye por defecto).
 */
import { canSeeAll } from "../../auth/permissions";
import type { Company, PortalStore, PortalUser, ValueInvite, ValueSurveyLink, ValueSurveyResponse } from "../../store/types";

/** Una respuesta con su empresa (null = enlace general sin empresa reconocida). */
export interface ValorItem {
  r: ValueSurveyResponse;
  company: Company | null;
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
    items: input.responses.filter((r) => !r.esPrueba && inScope(r.companyId)).map((r) => ({ r, company: r.companyId === null ? null : (companies.get(r.companyId) ?? null) })),
    invites: input.invites.filter((i) => inScope(i.companyId)),
    links: input.links.filter((l) => inScope(l.companyId)),
    companies,
    users: input.users,
    scope: all ? "todo" : "propio",
  };
}

export async function loadValorDataset(store: PortalStore, user: ScopeUser): Promise<ValorDataset> {
  const all = canSeeAll(user);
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
  const companies = (await Promise.all([...ids].map((id) => store.getCompany(id)))).filter((c): c is Company => !!c);
  return buildValorDataset(user, { responses, invites, links, companies, users });
}
