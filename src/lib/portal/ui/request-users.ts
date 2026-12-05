/**
 * Corrida R — la lista de usuarios, una vez por petición (React `cache`): el tablero la usaba en la página, en sus cifras,
 * en el consumo y en la validación del ranking (cuatro `select * from users` por vista). Nunca entre peticiones: un
 * usuario creado o desactivado se ve en la siguiente vista.
 */
import { cache } from "react";
import { getPortalStore, type PortalUser } from "../store";

export const listUsersOnce = cache(async (): Promise<PortalUser[]> => (await getPortalStore()).listUsers());
