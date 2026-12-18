/**
 * Corrida S — "Avisos": cómo y cuándo el portal le recuerda la Agenda a cada usuario. Tres tarjetas, cada una en su
 * archivo: correos (Tu día, cierre, días sin avisos; y los valores generales para el administrador), calendario
 * (suscripción o invitaciones) y "Recibir avisos en este teléfono" (Web Push).
 * Corrida U: "Mi correo" (arriba si falta) y "Últimos avisos" (diagnóstico).
 */
import { requireUser } from "@/lib/portal/auth/session";
import { requestStore } from "@/lib/portal/store/request-memo";
import { avisosGenerales, prefsDe } from "@/lib/portal/avisos/prefs";
import { CorreosCard } from "./CorreosCard";
import { CalendarioCard } from "./CalendarioCard";
import { TelefonoCard } from "./TelefonoCard";
import { MiCorreoCard } from "./MiCorreoCard";
import { UltimosAvisosCard } from "./UltimosAvisosCard";
import { SinContactarCard } from "./SinContactarCard";

export const metadata = { title: "Avisos · Portal 360 Tyres" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function AvisosPage({ searchParams }: Props) {
  const user = await requireUser();
  const store = await requestStore();
  const sp = await searchParams;
  const generales = await avisosGenerales(store);
  const prefs = await prefsDe(store, user.id, generales);
  return (
    <div className="pt-page">
      <h1>Avisos</h1>
      <p className="pt-muted">Qué te recuerda el portal, por dónde y cuándo.</p>
      {/* corrida U: sin correo, se pide arriba de todo (es el respaldo del teléfono) */}
      {!(user.email ?? "").trim() && <MiCorreoCard user={user} searchParams={sp} />}
      <TelefonoCard user={user} prefs={prefs} generales={generales} searchParams={sp} />
      <CorreosCard user={user} prefs={prefs} generales={generales} searchParams={sp} />
      <CalendarioCard user={user} prefs={prefs} generales={generales} searchParams={sp} />
      {(user.email ?? "").trim() && <MiCorreoCard user={user} searchParams={sp} />}
      <UltimosAvisosCard user={user} generales={generales} searchParams={sp} />
      <SinContactarCard user={user} prefs={prefs} searchParams={sp} />
    </div>
  );
}
