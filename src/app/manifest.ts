/**
 * Corrida M, punto 10 — el portal se instala en la pantalla de inicio del teléfono y abre directo en la Agenda.
 * Next sirve esto en /manifest.webmanifest (fuera de /portal: no pide sesión) y pone el <link rel="manifest">.
 * Íconos: los genera icon.tsx / apple-icon.tsx (en config/branding no hay un ícono cuadrado).
 */
import type { MetadataRoute } from "next";
import { HOME_PATH } from "@/lib/portal/auth/constants";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "360 Tyres · Portal comercial",
    short_name: "360 Tyres",
    description: "Tu agenda de contactos, prospectos y Match Venta.",
    lang: "es-PE",
    start_url: HOME_PATH,
    scope: "/portal",
    display: "standalone",
    orientation: "portrait",
    background_color: "#f4f5f7",
    theme_color: "#16181c",
    icons: [
      { src: "/icon", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/apple-icon", sizes: "180x180", type: "image/png" },
    ],
  };
}
