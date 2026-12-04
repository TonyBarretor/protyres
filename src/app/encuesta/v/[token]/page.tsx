/**
 * Corrida N — enlace personal de la encuesta de valor (/encuesta/v/<token>): uno por empresa, para varias personas
 * (cada una con su respuesta), no vence y se puede revocar. Muestra la razón social y no pide datos que ya tenemos.
 * Sin sesión; límites contra abuso y noindex en src/proxy.ts (src/lib/portal/survey/valor/gate.ts).
 */
import { ValorScreens } from "../../valor/_ui/Screens";
import { loadValorScreen, VALOR_METADATA, type SearchParams } from "../../valor/_ui/load";

export const dynamic = "force-dynamic";
export const metadata = VALOR_METADATA;

export default async function EncuestaValorEmpresaPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<SearchParams> }) {
  const { token } = await params;
  const s = await loadValorScreen({ kind: "empresa", token }, await searchParams);
  return <ValorScreens {...s} />;
}
