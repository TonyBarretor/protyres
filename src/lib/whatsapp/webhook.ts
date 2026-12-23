import { createHmac, timingSafeEqual } from "node:crypto";
import { isPortalId, stripPortalPrefix } from "./interactive";

export interface InboundMessage {
  id: string;
  from: string;
  timestamp: string;
  type: string;
  text?: string;
  /** Message was forwarded by the salesman (e.g. a provider's price message). */
  forwarded: boolean;
  media?: { id: string; mimeType: string; fileName?: string; caption?: string; sha256?: string };
  /** Reply to one of our messages (context.id) */
  replyTo?: string;
  /** Display name from the contacts array. */
  profileName?: string;
  /** Respuesta a un botón o lista (type "interactive"): el id tal como llegó (con prefijo `pt:` si es del portal). */
  interactiveId?: string;
  /** "button_reply" o "list_reply". */
  interactiveType?: string;
  /** Título del botón / fila pulsado. */
  interactiveTitle?: string;
  /**
   * Solo interno (nunca del webhook): el texto es la versión normalizada de una nota de voz y esto, lo que se transcribió.
   * El cotizador no arma el PDF de una cotización por voz sin un *ok* escrito (portal, corrida D punto 8).
   */
  voiceTranscript?: string;
  /**
   * Solo interno (corrida T, 3b: menos mensajes): lo que el portal ya iba a decir antes de re-cotizar ("🎙 Escuché: …", "🔤
   * Corregí…"). Va arriba de la primera respuesta del cotizador a este mensaje, en el mismo envío. Sin esto, nada cambia.
   */
  replyLead?: string;
  /**
   * Ubicación compartida (type "location"; corrida P): coordenadas y, si WhatsApp los manda, el nombre y la dirección del
   * lugar elegido. Solo la usa el portal (un lugar de la empresa); el cotizador no la mira.
   */
  location?: { latitude: number; longitude: number; name?: string; address?: string };
}

interface WebhookPayload {
  object?: string;
  entry?: {
    changes?: {
      field?: string;
      value?: {
        messaging_product?: string;
        metadata?: { phone_number_id?: string };
        contacts?: { wa_id?: string; profile?: { name?: string } }[];
        messages?: Record<string, unknown>[];
        statuses?: unknown[];
      };
    }[];
  }[];
}

/** Extract the inbound messages from a Cloud API webhook payload (status updates are ignored). */
export function parseWebhook(payload: unknown): { messages: InboundMessage[]; phoneNumberId?: string } {
  const out: InboundMessage[] = [];
  let phoneNumberId: string | undefined;
  const p = payload as WebhookPayload;
  for (const entry of p?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value;
      if (!v || change.field !== "messages") continue;
      phoneNumberId = v.metadata?.phone_number_id ?? phoneNumberId;
      const names = new Map<string, string>();
      for (const c of v.contacts ?? []) if (c.wa_id && c.profile?.name) names.set(c.wa_id, c.profile.name);
      for (const m of v.messages ?? []) {
        const type = String(m.type ?? "");
        const ctx = (m.context ?? {}) as { forwarded?: boolean; frequently_forwarded?: boolean; id?: string };
        const msg: InboundMessage = {
          id: String(m.id ?? ""),
          from: String(m.from ?? ""),
          timestamp: String(m.timestamp ?? ""),
          type,
          forwarded: !!(ctx.forwarded || ctx.frequently_forwarded),
          replyTo: ctx.id,
          profileName: names.get(String(m.from ?? "")),
        };
        if (type === "text") msg.text = String((m.text as { body?: string })?.body ?? "");
        else if (type === "document" || type === "image" || type === "audio" || type === "video") {
          const med = m[type] as { id?: string; mime_type?: string; filename?: string; caption?: string; sha256?: string };
          msg.media = { id: String(med?.id ?? ""), mimeType: med?.mime_type ?? "", fileName: med?.filename, caption: med?.caption, sha256: med?.sha256 };
          msg.text = med?.caption;
        } else if (type === "location") {
          // { latitude, longitude, name?, address?, url? } (Cloud API); sin texto: el cotizador la trata como antes
          const loc = m.location as { latitude?: unknown; longitude?: unknown; name?: unknown; address?: unknown } | undefined;
          const lat = Number(loc?.latitude);
          const lng = Number(loc?.longitude);
          if (Number.isFinite(lat) && Number.isFinite(lng)) {
            msg.location = { latitude: lat, longitude: lng, ...(typeof loc?.name === "string" && loc.name.trim() ? { name: loc.name.trim() } : {}), ...(typeof loc?.address === "string" && loc.address.trim() ? { address: loc.address.trim() } : {}) };
          }
        } else if (type === "button") {
          // botón de respuesta rápida de una plantilla: con payload del portal (`pt:continuar 2`, corrida T) es un botón del
          // portal como los de un mensaje interactivo; si no, el texto del botón, como siempre
          const b = m.button as { text?: string; payload?: string } | undefined;
          if (isPortalId(b?.payload)) {
            msg.type = "interactive";
            msg.interactiveType = "button_reply";
            msg.interactiveId = b!.payload;
            msg.interactiveTitle = b?.text;
            msg.text = stripPortalPrefix(b!.payload!);
          } else msg.text = String(b?.text ?? "");
        }
        else if (type === "interactive") {
          const i = m.interactive as { type?: string; button_reply?: { id?: string; title?: string }; list_reply?: { id?: string; title?: string } };
          const reply = i?.button_reply ?? i?.list_reply;
          msg.interactiveType = i?.type ?? (i?.button_reply ? "button_reply" : i?.list_reply ? "list_reply" : undefined);
          msg.interactiveId = reply?.id;
          msg.interactiveTitle = reply?.title;
          // id del portal (`pt:<texto equivalente>`): el bot procesa ese texto, igual que si se hubiera escrito; si no, el título
          msg.text = isPortalId(reply?.id) ? stripPortalPrefix(reply!.id!) : reply?.title;
        }
        out.push(msg);
      }
    }
  }
  return { messages: out, phoneNumberId };
}

/**
 * Advertencia al arrancar (src/instrumentation.ts) si falta WHATSAPP_APP_SECRET: sin él el webhook acepta cualquier POST
 * sin verificar la firma de Meta (piloto). null si está definido.
 */
export function appSecretWarning(env: Record<string, string | undefined>): string | null {
  if (env.WHATSAPP_APP_SECRET?.trim()) return null;
  return [
    "⚠️  WHATSAPP_APP_SECRET no está definida: el webhook de WhatsApp acepta mensajes SIN verificar la firma de Meta (X-Hub-Signature-256).",
    "    Cualquiera que conozca la URL podría inyectar mensajes. Valor: el «Secreto de la app» en Meta for Developers → tu app →",
    "    Configuración de la app → Básica (App Secret). Ponlo en las variables de entorno (Vercel y .env) y vuelve a desplegar.",
  ].join("\n");
}

/** Validate X-Hub-Signature-256 (sha256=<hex>) against the raw body using the app secret. */
export function verifySignature(rawBody: string, header: string | null | undefined, appSecret: string | undefined): boolean {
  if (!appSecret) return true; // not configured: accept (pilot); set WHATSAPP_APP_SECRET in production
  if (!header || !header.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
  const given = header.slice("sha256=".length);
  if (given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(expected, "hex"));
}

/** Handle the GET verification handshake. Returns the challenge to echo, or null. */
export function verifyChallenge(params: URLSearchParams, verifyToken: string | undefined): string | null {
  if (params.get("hub.mode") !== "subscribe") return null;
  if (!verifyToken || params.get("hub.verify_token") !== verifyToken) return null;
  return params.get("hub.challenge");
}
