/**
 * Corrida S, parte 2 — /r/<token>: el enlace de un toque de los correos de recordatorio (fuera de /portal: sin sesión y sin
 * cookies). GET muestra la tarea y el botón (no cambia nada: los escáneres de correo y las vistas previas abren los
 * enlaces); POST vuelve a verificar el token y registra una sola vez (avisos/resolver.ts). El límite de intentos (429 de
 * verdad) y las cabeceras van en src/proxy.ts (avisos/resolver-gate.ts); aquí se repiten las cabeceras por si acaso.
 * Corrida T (parte D): el mismo camino sirve el enlace del correo de un proceso en pausa por vencer (bot/pausa-vence.ts,
 * con su propia clave): si el token es de ese tipo lo atiende pausaResponse; si no, sigue como enlace de la Agenda.
 */
import { getPortalStore } from "@/lib/portal/store";
import { abrirEnlace, confirmarEnlace, type EnlaceForm } from "@/lib/portal/avisos/resolver";
import { abrirEnlacePausa, confirmarEnlacePausa } from "@/lib/portal/bot/pausa-vence";
import { pausaResponse } from "./pausa";
import { enlaceResponse } from "./vista";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

export async function GET(_req: Request, { params }: Ctx): Promise<Response> {
  const { token } = await params;
  const store = await getPortalStore();
  const now = new Date();
  const pausa = await abrirEnlacePausa(store, token, { now });
  if (pausa) return pausaResponse(pausa);
  return enlaceResponse(await abrirEnlace(store, token, { now }), now);
}

const FIELDS = ["motivo", "cuando", "fecha", "hora", "opcion"] as const;

async function readForm(req: Request): Promise<EnlaceForm> {
  const out: EnlaceForm = {};
  try {
    const fd = await req.formData();
    for (const k of FIELDS) {
      const v = fd.get(k);
      if (typeof v === "string") out[k] = v.trim().slice(0, 40);
    }
  } catch {
    // sin cuerpo o con otro formato: el botón de "Confirmar" no manda campos
  }
  return out;
}

export async function POST(req: Request, { params }: Ctx): Promise<Response> {
  const { token } = await params;
  const form = await readForm(req);
  const store = await getPortalStore();
  const now = new Date();
  const pausa = await confirmarEnlacePausa(store, token, form.opcion ?? undefined, { now });
  if (pausa) return pausaResponse(pausa);
  return enlaceResponse(await confirmarEnlace(store, token, form, { now }), now);
}
