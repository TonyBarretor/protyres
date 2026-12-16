/** Corrida S — tarjeta de "Avisos" (esqueleto: la completa su parte de la corrida). */
import type { AvisosConfig, AvisosPrefs } from "@/lib/portal/avisos/config";
import type { PortalUser } from "@/lib/portal/store/types";

export interface AvisosCardProps {
  user: PortalUser;
  prefs: AvisosPrefs;
  generales: AvisosConfig;
  searchParams: Record<string, string | string[] | undefined>;
}

export async function CalendarioCard(_props: AvisosCardProps) {
  return <section className="pt-card" aria-label="Calendario" />;
}
