/**
 * Corrida P — validar y normalizar el valor de una respuesta según el tipo de su pregunta (portal, bot y voz pasan por
 * aquí antes de guardar). Devuelve el valor limpio o el motivo en lenguaje del vendedor.
 */
import { canonicalMedida } from "../sales/history";
import { knownBrand } from "../../tyre/brands";
import type { SondeoPregunta, SondeoValor } from "../store/types";

export type ValorResult = { ok: true; valor: SondeoValor } | { ok: false; error: string };

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const det = (d: string | null | undefined) => clean(d).slice(0, 300) || null;

/** Marca conocida con su nombre canónico ("aeolus" -> "Aeolus"); si no se conoce, tal cual en tipo título. */
export function normMarca(m: string): string {
  const k = knownBrand(m);
  if (k) return k;
  return clean(m).toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_x, a: string, b: string) => a + b.toUpperCase());
}

export function validarValor(p: Pick<SondeoPregunta, "tipo" | "opciones" | "texto">, v: SondeoValor): ValorResult {
  if (v.tipo !== p.tipo) return { ok: false, error: `«${p.texto}» espera otro tipo de respuesta.` };
  switch (v.tipo) {
    case "texto": {
      const t = clean(v.texto).slice(0, 500);
      return t ? { ok: true, valor: { tipo: "texto", texto: t } } : { ok: false, error: `Falta la respuesta de «${p.texto}».` };
    }
    case "numero": {
      if (!Number.isFinite(v.numero) || v.numero < 0 || v.numero > 10_000_000) return { ok: false, error: `«${p.texto}»: escribe un número.` };
      return { ok: true, valor: { tipo: "numero", numero: Math.round(v.numero * 100) / 100, periodo: v.periodo ?? null, detalle: det(v.detalle) } };
    }
    case "si_no":
      return { ok: true, valor: { tipo: "si_no", si: !!v.si, detalle: det(v.detalle) } };
    case "opcion": {
      const o = p.opciones.find((x) => x.toLowerCase() === clean(v.opcion).toLowerCase());
      return o ? { ok: true, valor: { tipo: "opcion", opcion: o, detalle: det(v.detalle) } } : { ok: false, error: `«${p.texto}»: elige una de las opciones.` };
    }
    case "opciones": {
      const set = new Set(v.opciones.map((x) => clean(x).toLowerCase()));
      const ops = p.opciones.filter((x) => set.has(x.toLowerCase()));
      return ops.length ? { ok: true, valor: { tipo: "opciones", opciones: ops, detalle: det(v.detalle) } } : { ok: false, error: `«${p.texto}»: elige al menos una opción.` };
    }
    case "medida": {
      const out: { medida: string; unidades: number | null }[] = [];
      for (const m of v.medidas) {
        const medida = canonicalMedida(m.medida);
        if (!medida) return { ok: false, error: `No reconozco la medida «${clean(m.medida)}».` };
        const unidades = m.unidades !== null && m.unidades !== undefined && Number.isFinite(m.unidades) && m.unidades > 0 ? Math.round(m.unidades) : null;
        const prev = out.find((x) => x.medida === medida);
        if (prev) prev.unidades = prev.unidades ?? unidades;
        else out.push({ medida, unidades });
      }
      return out.length ? { ok: true, valor: { tipo: "medida", medidas: out } } : { ok: false, error: `«${p.texto}»: escribe al menos una medida.` };
    }
    case "marca": {
      const marcas = [...new Set(v.marcas.map(clean).filter(Boolean).map(normMarca))];
      return marcas.length ? { ok: true, valor: { tipo: "marca", marcas } } : { ok: false, error: `«${p.texto}»: escribe al menos una marca.` };
    }
  }
}
