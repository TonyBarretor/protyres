"use client";
/**
 * Navegación del portal; marca la sección actual. `validar`: muestra "Validar" (ranking, corrida G) a quien puede.
 * `ventas`: muestra "Ventas" (pantalla general de ventas, corrida J) a vendedor, supervisor y admin; la página lo vuelve a
 * comprobar en el servidor. `match`: "Match Venta" (corrida K) a vendedor, supervisor y admin. `encuestas`: "Encuestas"
 * (corrida N: invitaciones y resultados de la encuesta de valor, y la de cada entrega) a vendedor, supervisor y admin.
 * `datos`: "Datos" (corrida O: qué está cargado y de qué fecha, y subir archivos) a supervisor y admin.
 * `encuestasNuevas` (corrida M): respuestas de encuesta sin ver por este usuario; > 0 muestra un globo con el número
 * junto a "Encuestas". El menú lo vuelve a pedir (GET /portal/encuestas/nuevas) después de pintar y en cada cambio de
 * sección: así no suma consultas al render de las páginas.
 *
 * Corrida R: la sección tocada se marca en el mismo toque (antes de que responda el servidor) y, mientras llega, una
 * barrita bajo su nombre (useLinkStatus) avisa que está cargando. `aria-current` sigue en la página que de verdad está
 * abierta hasta que cambia la dirección; la marca visual (`data-marcado`) pasa a la elegida. Precarga: la de Next por
 * defecto (`prefetch` sin fijar = "auto"): en estas páginas dinámicas solo trae la estructura hasta su `loading.tsx` (el
 * esqueleto), sin las consultas de la página; nunca `prefetch={true}`, que traería la página entera por cada enlace.
 */
import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type MouseEvent } from "react";

const isLista = (p: string) => p.startsWith("/portal/ventas/lista");

export interface NavLink {
  href: string;
  label: string;
  match: (p: string) => boolean;
}

const LINKS: NavLink[] = [
  { href: "/portal", label: "Prospectos", match: (p: string) => p === "/portal" || p.startsWith("/portal/empresas") },
  { href: "/portal/pipeline", label: "Pipeline", match: (p: string) => p.startsWith("/portal/pipeline") },
  { href: "/portal/hoy", label: "Hoy", match: (p: string) => p.startsWith("/portal/hoy") },
  { href: "/portal/tablero", label: "Tablero", match: (p: string) => p.startsWith("/portal/tablero") },
];

const VENTAS = { href: "/portal/ventas/lista", label: "Ventas", match: isLista };
const SUBIR = { href: "/portal/ventas", label: "Subir ventas", match: (p: string) => p.startsWith("/portal/ventas") && !isLista(p) };
const MATCH = { href: "/portal/match", label: "Match Venta", match: (p: string) => p.startsWith("/portal/match") };
const ENCUESTAS = { href: "/portal/encuestas", label: "Encuestas", match: (p: string) => p.startsWith("/portal/encuestas") };
const VALIDAR = { href: "/portal/validar-ranking", label: "Validar", match: (p: string) => p.startsWith("/portal/validar-ranking") };
const NUEVAS_URL = "/portal/encuestas/nuevas";
const DATOS = { href: "/portal/datos", label: "Datos", match: (p: string) => p.startsWith("/portal/datos") };

/** El toque pendiente: a qué enlace y desde qué dirección (al cambiar la dirección, deja de contar). */
export interface Eleccion {
  href: string;
  desde: string;
}

/**
 * Por enlace: `actual` (la página abierta: aria-current) y `marcado` (lo que se ve como sección actual). Mientras hay un
 * toque pendiente desde esta misma dirección, se marca el elegido y ningún otro.
 */
export function navMarks(links: NavLink[], pathname: string, eleccion: Eleccion | null): { href: string; actual: boolean; marcado: boolean }[] {
  const pendiente = eleccion && eleccion.desde === pathname ? eleccion.href : null;
  return links.map((l) => {
    const actual = l.match(pathname);
    return { href: l.href, actual, marcado: pendiente ? l.href === pendiente : actual };
  });
}

/** Un clic que abre otra pestaña o ventana (Ctrl, Cmd, Shift, Alt, botón del medio) no navega aquí: no se marca. */
export function esClicPropio(e: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented">): boolean {
  return !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

/** Barrita de "cargando" bajo el nombre, siempre presente (no mueve nada); se ve solo si la navegación tarda (CSS). */
function Cargando() {
  const { pending } = useLinkStatus();
  return <span aria-hidden="true" className={pending ? "pt-nav-wait is-pending" : "pt-nav-wait"} />;
}

export function Nav({
  validar = false,
  ventas = false,
  match = false,
  encuestas = false,
  datos = false,
  encuestasNuevas = 0,
}: {
  validar?: boolean;
  ventas?: boolean;
  match?: boolean;
  encuestas?: boolean;
  datos?: boolean;
  encuestasNuevas?: number;
}) {
  const pathname = usePathname() ?? "";
  const [eleccion, setEleccion] = useState<Eleccion | null>(null);
  const [nuevas, setNuevas] = useState(encuestasNuevas);
  useEffect(() => {
    if (!encuestas) return;
    let vivo = true;
    fetch(NUEVAS_URL, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { count?: unknown } | null) => {
        if (vivo && d && typeof d.count === "number") setNuevas(d.count);
      })
      .catch(() => undefined);
    return () => {
      vivo = false;
    };
  }, [encuestas, pathname]);
  const links = [LINKS[0], ...(match ? [MATCH] : []), ...LINKS.slice(1), ...(ventas ? [VENTAS] : []), SUBIR, ...(encuestas ? [ENCUESTAS] : []), ...(validar ? [VALIDAR] : []), ...(datos ? [DATOS] : [])];
  const marks = navMarks(links, pathname, eleccion);
  return (
    <nav className="pt-nav" aria-label="Secciones del portal">
      {links.map((l, i) => (
        <Link
          key={l.href}
          href={l.href}
          aria-current={marks[i].actual ? "page" : undefined}
          data-marcado={marks[i].marcado ? "" : undefined}
          onClick={(e) => {
            if (esClicPropio(e)) setEleccion({ href: l.href, desde: pathname });
          }}
        >
          {l.label}
          {l.href === ENCUESTAS.href && nuevas > 0 && (
            <span className="pt-nav-badge" aria-label={`${nuevas} ${nuevas === 1 ? "respuesta nueva" : "respuestas nuevas"}`}>
              {nuevas > 99 ? "99+" : nuevas}
            </span>
          )}
          <Cargando />
        </Link>
      ))}
    </nav>
  );
}
