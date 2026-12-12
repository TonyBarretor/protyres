/**
 * Corrida M, punto 7: "Hoy" pasó a ser la Agenda. /portal/hoy sigue funcionando (enlaces guardados, avisos del bot) y
 * lleva a /portal/agenda con lo que traía (?aviso=, ?error=, ?tab=).
 */
import { redirect } from "next/navigation";

export default async function HoyPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const q = new URLSearchParams();
  for (const k of ["tab", "aviso", "error"]) {
    const v = sp[k];
    if (typeof v === "string" && v) q.set(k, v.slice(0, 500));
  }
  redirect(`/portal/agenda${q.size ? `?${q.toString()}` : ""}`);
}
