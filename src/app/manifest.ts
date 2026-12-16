/**
 * Corrida M, punto 10 / corrida S, parte 4 — el portal se instala en la pantalla de inicio del teléfono (PWA "360 Tyres")
 * y abre en la Agenda (HOME_PATH, dentro del alcance /portal; /portal a secas es Prospectos). `id` = la misma dirección de
 * inicio que ya tenía (corrida M): quien ya lo instaló no ve una app distinta. Next sirve esto en /manifest.webmanifest
 * (fuera de /portal: no pide sesión) y pone el <link rel="manifest">. Íconos PNG generados del logo
 * (config/branding/logo.png) con `npm run portal:pwa-iconos`; src/app/icon.png y apple-icon.png ponen el ícono de la pestaña y el de "Añadir a pantalla de inicio" del iPhone.
 * Service worker: public/sw.js (solo notificaciones y la página sin conexión), registrado desde "Avisos".
 */
import type { MetadataRoute } from "next";
import { HOME_PATH } from "@/lib/portal/auth/constants";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: HOME_PATH,
    name: "360 Tyres",
    short_name: "360 Tyres",
    description: "Tu Agenda de 360 Tyres: llamadas, visitas y avisos en el teléfono.",
    lang: "es-PE",
    start_url: HOME_PATH,
    scope: "/portal",
    display: "standalone",
    orientation: "portrait",
    background_color: "#16181c",
    theme_color: "#16181c",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  };
}
