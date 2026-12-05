"use client";
/**
 * Corrida P — "Estoy aquí": toma la ubicación del navegador del teléfono para el lugar que se está guardando. Explica para
 * qué antes de pedir el permiso; si el usuario lo niega o falla, lo dice y el formulario se guarda igual con la dirección
 * escrita (las coordenadas van en campos ocultos lat/lng del mismo formulario). La lógica está en lib/portal/ui/geo.ts.
 */
import { useState } from "react";
import { GEO_EXPLICACION, geoResultado, type GeoEstado } from "@/lib/portal/ui/geo";

export function EstoyAqui({ inicial }: { inicial?: { lat: number | null; lng: number | null } }) {
  const [paso, setPaso] = useState<"inicio" | "explicado" | "pidiendo">("inicio");
  const [geo, setGeo] = useState<GeoEstado | null>(null);

  const pedir = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGeo(geoResultado({ ok: false, code: "sin_soporte" }));
      return;
    }
    if (typeof window !== "undefined" && window.isSecureContext === false) {
      setGeo(geoResultado({ ok: false, code: "inseguro" }));
      return;
    }
    setPaso("pidiendo");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGeo(geoResultado({ ok: true, lat: pos.coords.latitude, lng: pos.coords.longitude, precision: pos.coords.accuracy }));
        setPaso("explicado");
      },
      (err) => {
        setGeo(geoResultado({ ok: false, code: err.code }));
        setPaso("explicado");
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  };

  return (
    <div className="pc-geo">
      <input type="hidden" name="lat" value={geo?.lat ?? ""} />
      <input type="hidden" name="lng" value={geo?.lng ?? ""} />
      {paso === "inicio" && !geo ? (
        <button type="button" className="pt-btn pt-btn-sm" onClick={() => setPaso("explicado")}>
          📍 Estoy aquí
        </button>
      ) : (
        <>
          {!geo && <p className="pt-small pc-geo-msg">{GEO_EXPLICACION}</p>}
          {geo && (
            <p className={`pt-small pc-geo-msg pc-geo-${geo.estado}`} role="status">
              {geo.mensaje}
            </p>
          )}
          {geo?.estado !== "ok" && (
            <button type="button" className="pt-btn pt-btn-sm" onClick={pedir} disabled={paso === "pidiendo"}>
              {paso === "pidiendo" ? "Tomando la ubicación…" : geo ? "Intentar otra vez" : "Usar mi ubicación"}
            </button>
          )}
        </>
      )}
      {inicial?.lat !== null && inicial?.lat !== undefined && !geo && <p className="pt-small pt-muted pc-geo-msg">Ya tiene una ubicación guardada; «Estoy aquí» la reemplaza.</p>}
    </div>
  );
}
