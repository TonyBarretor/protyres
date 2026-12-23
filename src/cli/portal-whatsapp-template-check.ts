/**
 * Corrida T (parte D) — ¿está aprobada la plantilla de WhatsApp del aviso "un proceso en pausa se descarta pronto"
 * (bot/pausa-plantilla.ts)? Solo lee: consulta en la Graph API (GET /<WHATSAPP_BUSINESS_ACCOUNT_ID>/message_templates?name=…)
 * la plantilla de WHATSAPP_TEMPLATE_RECORDATORIO en el idioma WHATSAPP_TEMPLATE_LANG. No la registra ni toca la base. Sin
 * las variables, imprime el texto que hay que registrar en Meta (categoría "utilidad").
 *
 *   npm run portal:whatsapp-template-check
 *
 * Sale con código 0 si está aprobada, 2 si falta algo (sin configurar, pendiente, rechazada…) y 1 si la consulta falló.
 */
import { graphBase, PLANTILLA_TEXTO, plantillaConfig } from "../lib/portal/bot/pausa-plantilla";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

export interface PlantillaEstado {
  /** "listo": aprobada en el idioma configurado; el resto dice qué falta. */
  estado: "sin_configurar" | "sin_credenciales" | "no_existe" | "otro_idioma" | "pendiente" | "rechazada" | "aprobada" | "error";
  lineas: string[];
}

interface GraphTemplate {
  name?: string;
  status?: string;
  language?: string;
  category?: string;
  components?: { type?: string; text?: string; buttons?: { type?: string; text?: string }[] }[];
  rejected_reason?: string;
}

/** ¿El cuerpo registrado tiene las 2 variables? (las palabras pueden cambiar; las variables no). */
function cuerpoDe(t: GraphTemplate): string {
  return t.components?.find((c) => (c.type ?? "").toUpperCase() === "BODY")?.text ?? "";
}

/**
 * Consulta en la Graph API (GET /<WABA>/message_templates?name=…) si la plantilla configurada existe y está aprobada en
 * su idioma. No escribe nada. `fetch` inyectado en las pruebas.
 */
export async function revisarPlantilla(env: Env, deps: { fetch?: Fetch } = {}): Promise<PlantillaEstado> {
  const cfg = plantillaConfig(env);
  const guia = [
    `Registra en Meta una plantilla de categoría "utilidad" (UTILITY), idioma ${PLANTILLA_TEXTO.idioma}, nombre sugerido ${PLANTILLA_TEXTO.nombreSugerido}:`,
    `  Cuerpo: ${PLANTILLA_TEXTO.cuerpo}`,
    `  Ejemplos: {{1}} = ${PLANTILLA_TEXTO.ejemplos[0]} · {{2}} = ${PLANTILLA_TEXTO.ejemplos[1]}`,
    `  Pie: ${PLANTILLA_TEXTO.pie}`,
    `  Botones de respuesta rápida: ${PLANTILLA_TEXTO.botones.join(" · ")}`,
  ];
  if (!cfg) {
    return { estado: "sin_configurar", lineas: ["WHATSAPP_TEMPLATE_RECORDATORIO o WHATSAPP_TEMPLATE_LANG no están definidas: el aviso se salta este canal (sin error).", ...guia, "Luego define las dos variables (Vercel y .env) y vuelve a correr este comando."] };
  }
  const token = env.WHATSAPP_TOKEN;
  const waba = env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  if (!token || !waba) return { estado: "sin_credenciales", lineas: ["Faltan WHATSAPP_TOKEN o WHATSAPP_BUSINESS_ACCOUNT_ID: no puedo consultar las plantillas."] };
  let list: GraphTemplate[];
  try {
    const url = `${graphBase(env)}/${waba}/message_templates?name=${encodeURIComponent(cfg.nombre)}&fields=name,status,language,category,components,rejected_reason&limit=50`;
    const res = await (deps.fetch ?? fetch)(url, { headers: { Authorization: `Bearer ${token}` } });
    const json = (await res.json().catch(() => ({}))) as { data?: GraphTemplate[]; error?: { message?: string } };
    if (!res.ok) return { estado: "error", lineas: [`La Graph API respondió ${res.status}: ${json.error?.message ?? "sin detalle"}`] };
    list = (json.data ?? []).filter((t) => t.name === cfg.nombre);
  } catch (err) {
    return { estado: "error", lineas: [`No pude consultar la Graph API: ${(err as Error).message}`] };
  }
  if (!list.length) return { estado: "no_existe", lineas: [`No hay ninguna plantilla llamada «${cfg.nombre}» en la cuenta ${waba}.`, ...guia] };
  const t = list.find((x) => x.language === cfg.idioma);
  if (!t) return { estado: "otro_idioma", lineas: [`«${cfg.nombre}» existe en ${list.map((x) => x.language).join(", ")}, pero WHATSAPP_TEMPLATE_LANG es ${cfg.idioma}.`] };
  const status = (t.status ?? "").toUpperCase();
  const cuerpo = cuerpoDe(t);
  const vars = new Set(cuerpo.match(/\{\{\d+\}\}/g) ?? []).size;
  const botones = t.components?.find((c) => (c.type ?? "").toUpperCase() === "BUTTONS")?.buttons?.length ?? 0;
  const lineas = [`«${cfg.nombre}» (${cfg.idioma}) · categoría ${t.category ?? "?"} · estado ${status || "?"}`, `  Cuerpo: ${cuerpo || "(sin cuerpo)"}`];
  if (vars !== 2) lineas.push(`  ⚠️ El cuerpo tiene ${vars} variables; el aviso manda 2 (qué quedó pendiente y cuándo vence).`);
  if (botones !== 3) lineas.push(`  ⚠️ Tiene ${botones} botones; el aviso manda los payloads de 3 (${PLANTILLA_TEXTO.botones.join(" · ")}).`);
  if ((t.category ?? "").toUpperCase() !== "UTILITY") lineas.push("  ⚠️ No es de categoría utilidad: cada envío cuesta como marketing.");
  if (status === "APPROVED") return { estado: "aprobada", lineas: [...lineas, "Aprobada: el aviso la usa cuando el vendedor no tiene dispositivo y la ventana de 24 h está cerrada."] };
  if (status === "REJECTED") return { estado: "rechazada", lineas: [...lineas, `Rechazada${t.rejected_reason ? ` (${t.rejected_reason})` : ""}: corrígela en Meta. Mientras tanto el aviso va por correo.`] };
  return { estado: "pendiente", lineas: [...lineas, "Todavía no está aprobada: mientras tanto el aviso va por correo."] };
}

async function main(): Promise<void> {
  await import("./env"); // .env solo al ejecutarlo (las pruebas importan revisarPlantilla sin cargarlo)
  const r = await revisarPlantilla(process.env);
  console.log(r.lineas.join("\n"));
  process.exitCode = r.estado === "aprobada" ? 0 : r.estado === "error" ? 1 : 2;
}

// solo al ejecutarlo (npm run portal:whatsapp-template-check), no al importarlo desde las pruebas
if (/portal-whatsapp-template-check\.ts$/.test(process.argv[1] ?? "")) {
  main().catch((e) => {
    console.error((e as Error).message ?? e);
    process.exit(1);
  });
}
