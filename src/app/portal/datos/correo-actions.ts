"use server";
/**
 * Corrida M — "Enviar aviso de prueba" (/portal/datos, solo el administrador): manda un correo y un WhatsApp de ejemplo
 * a los destinatarios configurados de los avisos de encuesta (SURVEY_NOTIFY_TO / encuestas.avisarA; supervisor y
 * administrador con WhatsApp), con una empresa de prueba. No toca ninguna respuesta ni encuesta.
 */
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { getPortalStore } from "@/lib/portal/store";
import { envWhatsapp, onSurveyCompleted, sampleSurveyEvent } from "@/lib/portal/survey/notify";

const back = (kind: "aviso" | "error", msg: string): never => redirect(`/portal/datos?${kind}=${encodeURIComponent(msg)}#correo`);

const LABEL: Record<string, string> = {
  enviado: "enviado",
  aviso_pendiente: "pendiente (ventana de 24 h)",
  sin_destinatarios: "sin destinatarios",
  apagado: "apagado",
  no_configurado: "no configurado",
  error: "error",
};

export async function sendTestNoticeAction(): Promise<void> {
  const user = await requireUser();
  if (!(user.activo && user.rol === "admin")) back("error", "Solo el administrador envía el aviso de prueba.");
  const store = await getPortalStore();
  const report = await onSurveyCompleted({ store, whatsapp: await envWhatsapp() }, sampleSurveyEvent(new Date()));
  await store.flush();
  const by = (canal: "correo" | "whatsapp") => {
    const rows = report.canales.filter((c) => c.canal === canal);
    return rows.length ? rows.map((c) => `${c.to ? `${c.to}: ` : ""}${LABEL[c.status] ?? c.status}${c.detalle ? ` (${c.detalle})` : ""}`).join(", ") : "—";
  };
  const ok = report.canales.some((c) => c.canal !== "portal" && (c.status === "enviado" || c.status === "aviso_pendiente"));
  back(ok ? "aviso" : "error", `Aviso de prueba. Correo: ${by("correo")}. WhatsApp: ${by("whatsapp")}.`);
}
