/** Corrida M: ícono del portal instalado en la pantalla de inicio (y de la pestaña): "360" sobre fondo oscuro. */
import { ImageResponse } from "next/og";

export const size = { width: 512, height: 512 };
export const contentType = "image/png";

export default function Icon() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: "#16181c", color: "#f5b400", fontSize: 220, fontWeight: 700, letterSpacing: -8 }}>
        360
      </div>
    ),
    size,
  );
}
