/**
 * Corrida S, parte 4 — genera el par de claves VAPID de las notificaciones del teléfono (Web Push) y dice cómo cargarlas en
 * Vercel. No toca la base ni escribe archivos: solo imprime. Las claves se generan una vez; si se cambian, cada teléfono
 * tiene que volver a tocar "Activar avisos" (las suscripciones quedan ligadas a la clave pública).
 *
 *   npm run portal:vapid-keys
 *   npm run portal:vapid-keys -- --sujeto mailto:avisos@midominio.pe
 */
import { parseArgs } from "node:util";
import webpush from "web-push";

const { values } = parseArgs({ options: { sujeto: { type: "string" } } });

function main(): void {
  const keys = webpush.generateVAPIDKeys();
  const subject = values.sujeto?.trim() || "mailto:<tu correo>";
  const lines = [
    "Claves VAPID nuevas (notificaciones del teléfono). La privada es secreta: no la pegues en el chat ni en el repo.",
    "",
    `VAPID_PUBLIC_KEY=${keys.publicKey}`,
    `VAPID_PRIVATE_KEY=${keys.privateKey}`,
    `VAPID_SUBJECT=${subject}`,
    "",
    "Cargarlas en Vercel (producción; repite con preview si lo usas). Cada comando pide el valor: pega el de arriba.",
    "  vercel env add VAPID_PUBLIC_KEY production",
    "  vercel env add VAPID_PRIVATE_KEY production --sensitive",
    "  vercel env add VAPID_SUBJECT production",
    "Luego vuelve a desplegar (las variables nuevas valen desde el siguiente despliegue).",
    "",
    "VAPID_SUBJECT: un correo (mailto:avisos@tu-dominio.pe) o la dirección https del portal; si falta, se usa PORTAL_BASE_URL.",
    "Comprobar: /api/health → \"push\": { \"ready\": true }. Sin claves el canal queda apagado y los avisos van por correo.",
    "Para probar en local, ponlas en .env (nunca en git).",
  ];
  console.log(lines.join("\n"));
}

main();
