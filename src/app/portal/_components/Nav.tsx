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
 *
 * Corrida M: "Hoy" pasa a ser "Agenda" y va primero (navLinks fija el orden). En el teléfono el mismo menú es una barra
 * inferior con las secciones del día a día (Agenda, Prospectos, Match Venta, Pipeline) y "Más" para el resto (si la
 * sección abierta está en "Más", el botón lleva su nombre: la sección activa siempre se ve). `encuestasSinVer` pinta el
 * globo con las respuestas de encuesta sin ver junto a "Encuestas".
 */
import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type MouseEvent } from "react";

const isLista = (p: string) => p.startsWith("/portal/ventas/lista");

export interface NavLink {
  href: string;
  label: string;
  match: (p: string) => boolean;
  /** Corrida M: va en la barra inferior del teléfono (las del día a día); el resto, en "Más". */
  principal?: boolean;
}

const AGENDA: NavLink = { href: "/portal/agenda", label: "Agenda", match: (p) => p.startsWith("/portal/agenda") || p.startsWith("/portal/hoy"), principal: true };
const PROSPECTOS: NavLink = { href: "/portal", label: "Prospectos", match: (p) => p === "/portal" || p.startsWith("/portal/empresas"), principal: true };
const MATCH: NavLink = { href: "/portal/match", label: "Match Venta", match: (p) => p.startsWith("/portal/match"), principal: true };
const PIPELINE: NavLink = { href: "/portal/pipeline", label: "Pipeline", match: (p) => p.startsWith("/portal/pipeline"), principal: true };
const VENTAS: NavLink = { href: "/portal/ventas/lista", label: "Ventas", match: isLista };
const TABLERO: NavLink = { href: "/portal/tablero", label: "Tablero", match: (p) => p.startsWith("/portal/tablero") };
const ENCUESTAS: NavLink = { href: "/portal/encuestas", label: "Encuestas", match: (p) => p.startsWith("/portal/encuestas") };
const SUBIR: NavLink = { href: "/portal/ventas", label: "Subir ventas", match: (p) => p.startsWith("/portal/ventas") && !isLista(p) };
const VALIDAR: NavLink = { href: "/portal/validar-ranking", label: "Validar", match: (p) => p.startsWith("/portal/validar-ranking") };
const DATOS: NavLink = { href: "/portal/datos", label: "Datos", match: (p) => p.startsWith("/portal/datos") };
/** Corrida S: "Avisos" (qué te recuerda el portal, por dónde y cuándo), para todos; en el teléfono va en "Más". */
const AVISOS: NavLink = { href: "/portal/avisos", label: "Avisos", match: (p) => p.startsWith("/portal/avisos") };
/** Corrida U: "Reparto" (reparto de cartera: capacidad, proponer, aprobar, deshacer) para supervisor y administrador; en "Más". */
const REPARTO: NavLink = { href: "/portal/reparto", label: "Reparto", match: (p) => p.startsWith("/portal/reparto") };
/** Corrida T (A): "Pedidos" (los pedidos para Patricia y el filtro OC por regularizar) a vendedor, supervisor y admin; en "Más". */
const PEDIDOS: NavLink = { href: "/portal/pedidos", label: "Pedidos", match: (p) => p.startsWith("/portal/pedidos") };

const NUEVAS_URL = "/portal/encuestas/nuevas";
export interface NavPermisos {
  validar?: boolean;
  ventas?: boolean;
  match?: boolean;
  encuestas?: boolean;
  datos?: boolean;
  reparto?: boolean;
  pedidos?: boolean;
}

/**
 * Corrida M: el orden del menú. Agenda · Prospectos · Match Venta · Pipeline · Ventas · Tablero · Encuestas, y al final
 * lo de administración (Subir ventas, Validar, Datos), cada una según el rol (como antes). Corrida S: "Avisos" (de cada
 * usuario) después de Encuestas. Corrida U: "Reparto" (supervisor y administrador) después del Tablero.
 */
export function navLinks(p: NavPermisos): NavLink[] {
  return [
    AGENDA,
    PROSPECTOS,
    ...(p.match ? [MATCH] : []),
    PIPELINE,
    ...(p.ventas ? [VENTAS] : []),
    ...(p.pedidos ? [PEDIDOS] : []),
    TABLERO,
    ...(p.reparto ? [REPARTO] : []),
    ...(p.encuestas ? [ENCUESTAS] : []),
    AVISOS,
    SUBIR,
    ...(p.validar ? [VALIDAR] : []),
    ...(p.datos ? [DATOS] : []),
  ];
}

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

/** Íconos de la barra inferior (trazo simple, sin librerías). */
function Icono({ href }: { href: string }) {
  const d: Record<string, string> = {
    "/portal/agenda": "M4 6h16M4 12h16M4 18h10M18 16l2 2 3-4",
    "/portal": "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5",
    "/portal/match": "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
    "/portal/pipeline": "M4 4h4v16H4zM10 4h4v11h-4zM16 4h4v7h-4z",
    mas: "M5 12h.01M12 12h.01M19 12h.01",
  };
  return (
    <svg className="pt-nav-ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={d[href] ?? d.mas} />
    </svg>
  );
}

export function Nav({ validar = false, ventas = false, match = false, encuestas = false, datos = false, reparto = false, pedidos = false, encuestasSinVer = 0 }: NavPermisos & { encuestasSinVer?: number }) {
  const pathname = usePathname() ?? "";
  const [eleccion, setEleccion] = useState<Eleccion | null>(null);
  const [mas, setMas] = useState(false);
  const [nuevas, setNuevas] = useState(encuestasSinVer);
  // corrida M: el globo de "Encuestas" se pide después de pintar (no suma consultas a la página; presupuesto de la corrida R)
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
  const links = navLinks({ validar, ventas, match, encuestas, datos, reparto, pedidos });
  const marks = navMarks(links, pathname, eleccion);
  // al cambiar de página, el panel "Más" se cierra y queda anotada la anterior (el "← Volver" de las fichas)
  const prev = useRef<string | null>(null);
  useEffect(() => {
    setMas(false);
    try {
      if (prev.current && prev.current !== pathname) sessionStorage.setItem("pt-desde", prev.current);
    } catch {
      /* sin almacenamiento: Volver lleva al enlace fijo */
    }
    prev.current = pathname;
  }, [pathname]);
  const extraMarcada = links.find((l, i) => !l.principal && marks[i].marcado);
  const item = (l: NavLink, i: number) => (
    <Link
      key={l.href}
      href={l.href}
      className={l.principal ? "pt-nav-principal" : "pt-nav-extra"}
      aria-current={marks[i].actual ? "page" : undefined}
      data-marcado={marks[i].marcado ? "" : undefined}
      onClick={(e) => {
        if (esClicPropio(e)) setEleccion({ href: l.href, desde: pathname });
      }}
    >
      {l.principal && <Icono href={l.href} />}
      <span className="pt-nav-txt">{l.label}</span>
      {l.href === ENCUESTAS.href && nuevas > 0 && (
        <span className="pt-nav-globo" aria-label={`${nuevas} ${nuevas === 1 ? "respuesta nueva" : "respuestas nuevas"}`}>
          {nuevas > 99 ? "99+" : nuevas}
        </span>
      )}
      <Cargando />
    </Link>
  );
  return (
    <nav className="pt-nav" aria-label="Secciones del portal" data-mas={mas ? "" : undefined}>
      {links.map((l, i) => (l.principal ? item(l, i) : null))}
      {/* en el escritorio es parte de la fila (display: contents); en el teléfono, el panel que abre "Más" */}
      <div className="pt-nav-panel" id="pt-nav-panel">
        {links.map((l, i) => (l.principal ? null : item(l, i)))}
      </div>
      {/* solo en el teléfono (CSS): abre el resto de secciones; si la abierta es una de ellas, lleva su nombre */}
      <button type="button" className="pt-nav-mas" aria-expanded={mas} aria-controls="pt-nav-panel" data-marcado={extraMarcada ? "" : undefined} onClick={() => setMas((v) => !v)}>
        <Icono href="mas" />
        <span className="pt-nav-txt">{extraMarcada ? extraMarcada.label : "Más"}</span>
      </button>
    </nav>
  );
}
