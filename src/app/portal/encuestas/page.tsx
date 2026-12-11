/**
 * Corrida N — /portal/encuestas: encuestas a clientes, con pestañas (quedan en la dirección: ?tab=…):
 *   - "Invitaciones" (por defecto): invitar a toda la cartera a la encuesta de valor (InvitacionesTab).
 *   - "Resultados": resultados de la encuesta de valor (ResultadosTab, del bloque de resultados).
 *   - "Después de cada entrega": la encuesta de satisfacción existente, sus resultados y el estado del envío automático.
 * Vendedor (sus clientes), supervisor y admin (todos); el técnico recibe "no encontrada".
 * Corrida M: arriba de las pestañas, las respuestas nuevas (sin ver) del usuario, de las dos encuestas; "Ver" abre la
 * ficha (y la marca vista), "Marcar como vistas" las limpia todas.
 */
import Link from "next/link";
import { Suspense } from "react";
import type { PortalUser } from "@/lib/portal/store/types";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { SURVEY_KINDS } from "@/lib/portal/survey/kinds";
import { canUseValueInvites } from "@/lib/portal/survey/valor/invites";
import { getPortalStore } from "@/lib/portal/store";
import { unseenSurveyResponses } from "@/lib/portal/survey/seen";
import { markAllSeenAction } from "./entrega-actions";
import { NuevasList } from "./EntregaBlocks";
import { EntregaTab } from "./EntregaTab";
import { InvitacionesTab } from "./InvitacionesTab";
import { ResultadosTab } from "./resultados/ResultadosTab";
import "./encuestas.css";

export const metadata = { title: "Encuestas · Portal 360 Tyres" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
type Tab = "invitaciones" | "resultados" | "entrega";

const TABS: { id: Tab; label: string }[] = [
  { id: "invitaciones", label: "Invitaciones" },
  { id: "resultados", label: "Resultados" },
  { id: "entrega", label: SURVEY_KINDS.entrega.label },
];

async function Nuevas({ user }: { user: PortalUser }) {
  const nuevas = await unseenSurveyResponses(await getPortalStore(), user);
  if (!nuevas.count) return null;
  return (
    <section className="pt-card" aria-labelledby="enc-nuevas">
      <div className="pt-section-head">
        <h2 id="enc-nuevas">Respuestas nuevas ({nuevas.count})</h2>
        <form action={markAllSeenAction}>
          <button className="pt-btn pt-btn-sm" type="submit">
            Marcar como vistas
          </button>
        </form>
      </div>
      <NuevasList items={nuevas.items} max={4} />
    </section>
  );
}

export default async function EncuestasPage({ searchParams }: Props) {
  const user = await requireUser();
  if (!canUseValueInvites(user)) notFound();
  const sp = await searchParams;
  const raw = Array.isArray(sp.tab) ? sp.tab[0] : sp.tab;
  const tab: Tab = TABS.some((t) => t.id === raw) ? (raw as Tab) : "invitaciones";
  return (
    <div className="pt-stack">
      <div className="pt-page-head">
        <h1>Encuestas</h1>
        <p className="pt-small pt-muted">{tab === "entrega" ? SURVEY_KINDS.entrega.descripcion : `${SURVEY_KINDS.valor.label}: ${SURVEY_KINDS.valor.descripcion}`}</p>
      </div>
      {/* corrida M: llega aparte (Suspense): no retrasa ni suma consultas en serie al contenido de la pestaña. En la de
          entrega no va (esa pestaña ya es "¿cómo vamos?"; el globo lleva a la de inicio, donde están las nuevas). */}
      {tab !== "entrega" && (
        <Suspense fallback={null}>
          <Nuevas user={user} />
        </Suspense>
      )}
      <nav className="enc-tabs" aria-label="Pestañas de encuestas">
        {TABS.map((t) => (
          <Link key={t.id} href={`/portal/encuestas?tab=${t.id}`} aria-current={t.id === tab ? "page" : undefined}>
            {t.label}
          </Link>
        ))}
      </nav>
      {tab === "invitaciones" && <InvitacionesTab user={user} searchParams={sp} />}
      {tab === "resultados" && <ResultadosTab user={user} searchParams={sp} />}
      {tab === "entrega" && <EntregaTab user={user} searchParams={sp} />}
    </div>
  );
}
