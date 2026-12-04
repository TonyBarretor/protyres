/**
 * Corrida N — enlace general de la encuesta de valor (/encuesta/valor): uno solo para envíos masivos. Pide RUC o razón
 * social al empezar y nunca muestra qué empresa reconoció. Sin sesión; límites contra abuso y noindex en src/proxy.ts.
 */
import { ValorScreens } from "./_ui/Screens";
import { loadValorScreen, VALOR_METADATA, type SearchParams } from "./_ui/load";

export const dynamic = "force-dynamic";
export const metadata = VALOR_METADATA;

export default async function EncuestaValorGeneralPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const s = await loadValorScreen({ kind: "general" }, await searchParams);
  return <ValorScreens {...s} />;
}
