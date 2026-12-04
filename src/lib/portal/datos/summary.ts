/**
 * Corrida O — el inventario de datos en pocas líneas para el bot (`datos`): primero lo que falta o está desactualizado,
 * siempre el stock propio y las ventas, y lo demás que está al día en una sola línea. Al final, el enlace a /portal/datos.
 */
import { countByEstado, fmtIsoShort, type EstadoDatos, type FuenteDatos } from "./inventory";
import { limaDateKey } from "../ui/time";

const ICON: Record<EstadoDatos, string> = { al_dia: "🟢", desactualizado: "🟡", falta: "🔴", uso: "⚪" };

/** Siempre con su línea (aunque estén al día): lo que más pregunta el equipo. */
const ALWAYS = new Set(["stock", "ventas"]);

function line(f: FuenteDatos): string {
  const date = f.fecha ? `, ${f.fechaEtiqueta === "corte" ? "corte" : "del"} ${fmtIsoShort(f.fecha)}` : "";
  const what = f.registros > 0 ? `${f.detalle}${date}` : f.detalle;
  const state = f.estado === "al_dia" ? "" : ` — ${f.estadoTexto.charAt(0).toLowerCase()}${f.estadoTexto.slice(1)}`;
  return `${ICON[f.estado]} *${f.nombre}*: ${what}${state}`;
}

export function inventoryBotText(list: FuenteDatos[], now: Date, url: string | null): string {
  const c = countByEstado(list);
  const day = limaDateKey(now);
  const head = [`🗂️ *Datos del sistema* (${fmtIsoShort(day)})`];
  const counts = [`🟢 ${c.al_dia} al día`];
  if (c.desactualizado) counts.push(`🟡 ${c.desactualizado} desactualizada${c.desactualizado === 1 ? "" : "s"}`);
  if (c.falta) counts.push(`🔴 ${c.falta} por cargar`);
  head.push(counts.join(" · "));
  const shown = list.filter((f) => f.estado === "desactualizado" || f.estado === "falta" || ALWAYS.has(f.id));
  // primero lo que falta, luego lo desactualizado, luego lo que va siempre
  const rank: Record<EstadoDatos, number> = { falta: 0, desactualizado: 1, al_dia: 2, uso: 3 };
  shown.sort((a, b) => rank[a.estado] - rank[b.estado]);
  const rest = list.filter((f) => f.estado === "al_dia" && !ALWAYS.has(f.id));
  const lines = [...head, "", ...shown.map(line)];
  if (rest.length) lines.push(`🟢 Al día: ${rest.map((f) => f.nombre).join(", ")}.`);
  if (url) lines.push("", `Detalle y subir archivos: ${url}`);
  return lines.join("\n");
}
