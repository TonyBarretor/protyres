"use client";
/**
 * Corrida U (agendar) — la hora del portal es la de Lima. En el navegador se lee la zona del dispositivo y, si da otra
 * hora (el administrador en California), se muestra la equivalencia: "15:00 Lima · 12:00 tu hora". En el servidor (y en
 * la primera pintura) no se sabe la zona: se pinta solo la hora de Lima, sin saltos de hidratación.
 *  - HoraLima: en las tarjetas ("<b>15:35</b> Lima · 12:35 tu hora").
 *  - HoraLimaNota: junto a un selector ("hora de Lima" y, con la hora elegida, la equivalencia).
 * `zona` fija la zona (pruebas); sin ella se usa la del dispositivo.
 */
import { useSyncExternalStore } from "react";
import { equivalenciaLocal, textoEquivalencia, textoLocal, zonaDistintaDeLima } from "@/lib/portal/ui/hora-lima";

const nada = () => () => undefined;
function zonaDispositivo(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/** La zona del dispositivo (null en el servidor y en la hidratación). */
export function useZona(zona?: string | null): string | null {
  const z = useSyncExternalStore(nada, zonaDispositivo, () => null);
  return zona !== undefined ? zona : z;
}

export function HoraLima({ fecha, hora, zona }: { fecha: string | null | undefined; hora: string; zona?: string | null }) {
  const z = useZona(zona);
  const eq = fecha ? equivalenciaLocal(fecha, hora, z) : null;
  return (
    <>
      <b>{hora}</b>
      {eq && <span className="pt-hora-local"> Lima · {textoLocal(eq)}</span>}
    </>
  );
}

export function HoraLimaNota({ fecha, hora, zona }: { fecha: string | null | undefined; hora: string; zona?: string | null }) {
  const z = useZona(zona);
  const eq = fecha && hora ? equivalenciaLocal(fecha, hora, z) : null;
  const otra = !eq && !hora && zonaDistintaDeLima(z, fecha ? new Date(`${fecha}T12:00:00-05:00`) : new Date());
  return (
    <span className="pt-hora-lima">
      hora de Lima
      {eq && <span className="pt-hora-local"> · {textoEquivalencia(hora, eq)}</span>}
      {otra && <span className="pt-hora-local"> · Tu teléfono está en otra zona: elige la hora de Lima.</span>}
    </span>
  );
}
