/**
 * Layout del portal: exige sesión (requireUser redirige a /portal/login), barra con navegación, usuario y "Cerrar sesión",
 * y al pie la dirección fija del portal (hotfix login 2).
 * /portal/login es un route handler y no pasa por aquí. Cada página y cada server action vuelve a llamar a requireUser().
 * Fuentes: Inter (texto) y Space Grotesk (títulos) con next/font (se descargan en el build y se sirven desde la app).
 * Corrida M: la marca lleva a la Agenda (la pantalla de inicio); el menú en el teléfono es una barra inferior (Nav.tsx);
 * la hoja "Agendar" se monta una sola vez aquí (cada botón solo la abre); se puede instalar en la pantalla de inicio
 * (src/app/manifest.ts: abre directo en la Agenda).
 */
import type { ReactNode } from "react";
import { Inter, Space_Grotesk } from "next/font/google";
import { requireUser } from "@/lib/portal/auth/session";
import { fixedPortalAddress } from "@/lib/portal/auth/tokens";
import { rolLabel } from "@/lib/portal/ui/labels";
import { canSeeData, canSeeSalesHistory, canValidateRanking } from "@/lib/portal/ui/permissions";
import { canUseMatch } from "@/lib/portal/ui/match";
import { canSeeAll } from "@/lib/portal/auth/permissions";
import { canUseValueInvites } from "@/lib/portal/survey/valor/invites";
import { Nav } from "./_components/Nav";
import { AgendarHoja } from "./_components/Agendar";
import { HOME_PATH } from "@/lib/portal/auth/constants";
import { limaDateKey } from "@/lib/portal/ui/time";
import "./portal.css";
import "./_components/agenda-ui.css";

const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-inter" });
const spaceGrotesk = Space_Grotesk({ subsets: ["latin"], display: "swap", variable: "--font-space-grotesk", weight: ["500", "600", "700"] });

export const metadata = {
  title: "Portal 360 Tyres",
  robots: { index: false, follow: false },
  // corrida M: instalable en la pantalla de inicio (Android: manifest; iPhone: estas etiquetas)
  appleWebApp: { capable: true, title: "360 Tyres", statusBarStyle: "black" as const },
};
/**
 * Tope de cada pantalla del portal en Vercel (antes, el de la plataforma: 300 s). Cada pantalla responde en < 2 s contra la
 * base real; si algo se traba, la función corta a los 30 s y no queda colgada (corrida F, punto 1).
 */
export const maxDuration = 30;
export const viewport = { width: "device-width", initialScale: 1, themeColor: "#16181c" };

export default async function PortalLayout({ children }: { children: ReactNode }) {
  const user = await requireUser();
  const encuestas = canUseValueInvites(user);
  return (
    <div className={`pt-shell ${inter.variable} ${spaceGrotesk.variable}`}>
      <header className="pt-top">
        <div className="pt-top-inner">
          <a className="pt-brand" href={HOME_PATH}>
            360 <span>Tyres</span>
          </a>
          <Nav validar={canValidateRanking(user)} ventas={canSeeSalesHistory(user)} match={canUseMatch(user)} encuestas={encuestas} datos={canSeeData(user)} reparto={canSeeAll(user)} pedidos={user.rol !== "tecnico"} />
          <form className="pt-user" action="/api/portal/logout" method="post">
            <span>
              {user.nombre} · {rolLabel(user.rol)}
            </span>
            <button type="submit">Cerrar sesión</button>
          </form>
        </div>
      </header>
      <main className="pt-main">{children}</main>
      <AgendarHoja today={limaDateKey(new Date())} />
      {/* hotfix login 2: la dirección fija, para no depender del enlace del chat */}
      <footer className="pt-foot">
        <p>
          Guarda esta página: <b>{fixedPortalAddress()}</b>
        </p>
        <p className="pt-foot-how">
          En el teléfono: menú del navegador (⋮) › <i>Agregar a la pantalla principal</i>. En iPhone: Compartir › <i>Agregar a inicio</i>.
        </p>
      </footer>
    </div>
  );
}
