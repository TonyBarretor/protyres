/**
 * Corrida P — quién ve y edita lugares, personas y sondeo (verificado en el servidor: las acciones y el bot llaman aquí).
 *  - Ver: supervisor, administrador y técnico siempre; vendedor, sus empresas y las que no tienen dueño (las de otro
 *    vendedor no: ni lugares, ni personas, ni sondeo).
 *  - Editar (lugares, personas, respuestas del sondeo): supervisor y administrador; vendedor, sus empresas y las sin dueño.
 *  - Tipo de cliente: supervisor y administrador; vendedor, solo sus empresas.
 *  - Preguntas del sondeo y guion de oficina: solo supervisor y administrador.
 *  - Exportar lugares, personas y sondeos a Excel: solo supervisor y administrador.
 */
import type { Company, PortalUser } from "../store/types";

type UserLike = Pick<PortalUser, "id" | "rol" | "activo">;
type CompanyLike = Pick<Company, "ownerUserId">;

const jefe = (u: UserLike) => u.rol === "supervisor" || u.rol === "admin";

export function canSeeCentro(user: UserLike | null | undefined, company: CompanyLike | null | undefined): boolean {
  if (!user || !user.activo || !company) return false;
  if (jefe(user) || user.rol === "tecnico") return true;
  return user.rol === "vendedor" && (company.ownerUserId === null || company.ownerUserId === user.id);
}

export function canEditCentro(user: UserLike | null | undefined, company: CompanyLike | null | undefined): boolean {
  if (!user || !user.activo || !company) return false;
  if (jefe(user)) return true;
  return user.rol === "vendedor" && (company.ownerUserId === null || company.ownerUserId === user.id);
}

export function canEditTipoCliente(user: UserLike | null | undefined, company: CompanyLike | null | undefined): boolean {
  if (!user || !user.activo || !company) return false;
  if (jefe(user)) return true;
  return user.rol === "vendedor" && company.ownerUserId === user.id;
}

export function canEditPreguntas(user: UserLike | null | undefined): boolean {
  return !!user && user.activo && jefe(user);
}

export function canExportCentro(user: UserLike | null | undefined): boolean {
  return !!user && user.activo && jefe(user);
}
