"use client";
/**
 * Corrida U (agendar) — los campos del formulario único de agendar y reprogramar (hoja "Agendar" de la Agenda, la ficha
 * y Prospectos; "Otra fecha", "Reprogramar", "No fui → nueva fecha" y "¿Cómo te fue? → Cambiar" en la tarjeta):
 *   Cuándo (Hoy, Mañana, En 3 días, Próxima semana, Otra fecha) → Hora siempre visible (En 1 hora, 9:00, 11:00, 15:00,
 *   17:00, Sin hora, Otra hora; hora de Lima con la equivalencia local) → Nota (si el formulario la lleva).
 * Lo elegido se marca en su propio chip (una fecha del calendario que es mañana marca "Mañana": nunca dos "Mañana").
 * Los campos nativos de fecha y hora van a ancho completo, 48 px y 16 px (sin zoom en iPhone): agenda-ui.css (.pt-agf).
 * El estado es puro (agenda/hoja.ts: cuandoHoraReducer); quien lo usa pone los botones al final.
 */
import { useId } from "react";
import { CUANDO_CHIPS, HORA_CHIPS, cuandoMarcado, diaElegido, etiquetaOtraFecha, horaChipPasada, type CuandoHora, type CuandoHoraEvento } from "@/lib/portal/agenda/hoja";
import { limaDateKey } from "@/lib/portal/ui/time";
import { HoraLimaNota } from "./HoraLima";

export const NOTA_EJEMPLO = "p. ej. preguntar por el jefe de flota";

export function AgendarCampos({
  s,
  onEvent,
  now,
  nota,
  sinFecha,
  zona,
  disabled = false,
}: {
  s: CuandoHora;
  onEvent: (e: CuandoHoraEvento) => void;
  now: Date;
  /** La nota (siempre visible, con ejemplo) si el formulario la lleva. */
  nota?: { value: string; onChange: (v: string) => void; placeholder?: string };
  /** Un chip más al final de Cuándo: "Sin nueva fecha" / "No agendar nada". */
  sinFecha?: string;
  /** Zona del dispositivo fija (pruebas). */
  zona?: string | null;
  disabled?: boolean;
}) {
  const id = useId();
  const today = limaDateKey(now);
  const marcado = cuandoMarcado(s, now);
  const dia = diaElegido(s, now);
  return (
    <div className="pt-agf">
      <p className="pt-agf-q" id={`${id}-c`}>
        Cuándo
      </p>
      <div className="pt-chips" role="group" aria-labelledby={`${id}-c`}>
        {CUANDO_CHIPS.map((c) => (
          <button key={c.id} type="button" className="pt-chip" aria-pressed={marcado === c.id} disabled={disabled} onClick={() => onEvent({ type: "cuando", cuando: c.id })}>
            {c.id === "fecha" ? etiquetaOtraFecha(s, now) : c.etiqueta}
          </button>
        ))}
        {sinFecha && (
          <button type="button" className="pt-chip" aria-pressed={s.ninguna} disabled={disabled} onClick={() => onEvent({ type: "ninguna" })}>
            {sinFecha}
          </button>
        )}
      </div>
      {s.cuando === "fecha" && !s.ninguna && (
        <input type="date" className="pt-agf-input" aria-label="Fecha" min={today} value={s.fecha} disabled={disabled} onChange={(e) => e.target.value && onEvent({ type: "fecha", value: e.target.value })} />
      )}

      {!s.ninguna && (
        <>
          <p className="pt-agf-q" id={`${id}-h`}>
            Hora <HoraLimaNota fecha={dia} hora={s.hora} zona={zona} />
          </p>
          <div className="pt-chips" role="group" aria-labelledby={`${id}-h`}>
            {HORA_CHIPS.map((h) => (
              <button key={h.id} type="button" className="pt-chip" aria-pressed={s.horaChip === h.id} disabled={disabled || horaChipPasada(h.id, s, now)} onClick={() => onEvent({ type: "horaChip", chip: h.id, now: new Date() })}>
                {h.etiqueta}
              </button>
            ))}
          </div>
          {s.horaChip === "otra" && <input type="time" className="pt-agf-input" aria-label="Hora (de Lima)" step={300} value={s.hora} disabled={disabled} onChange={(e) => onEvent({ type: "hora", value: e.target.value })} />}
        </>
      )}

      {nota && (
        <label className="pt-agf-q pt-agf-nota">
          Nota
          <input type="text" className="pt-agf-input" maxLength={300} value={nota.value} placeholder={nota.placeholder ?? NOTA_EJEMPLO} disabled={disabled} onChange={(e) => nota.onChange(e.target.value)} />
        </label>
      )}
    </div>
  );
}
