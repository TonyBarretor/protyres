"use client";
/**
 * Corrida M, punto 2 — la hoja inferior "Agendar" (reemplaza a "Agendar visita" en Match Venta, la ficha, Pipeline,
 * Prospectos y la Agenda). Una sola hoja montada en el layout (AgendarHoja); cada botón (AgendarBoton) solo le pasa la
 * empresa con un evento del navegador, así una lista de 50 empresas no carga 50 formularios.
 *
 * Corrida U: un solo formulario, en este orden: el tipo (Llamar, WhatsApp, Correo, Visita: botones grandes), Cuándo
 * (chips), Hora siempre a la vista (chips, hora de Lima), Nota con ejemplo (en la visita, lugar y técnico) y los botones
 * "Agendar" / "Cancelar" al final (AgendarCampos, el mismo que usan las tarjetas para reprogramar). Antes la hora y la nota
 * estaban escondidas en "Hora y nota (opcional)" y el toque en el día enviaba: costaba encontrarlas en el teléfono.
 * Si la empresa ya tiene un paso pendiente lo dice ("Reemplaza: …"): el nuevo lo reemplaza (decisión del núcleo). El
 * estado y el envío son puros (agenda/hoja.ts); la server action es agendarAction.
 * Sin JavaScript, el botón lleva a la ficha.
 */
import { useEffect, useId, useReducer, useRef, useState, useTransition, type RefObject } from "react";
import { AGENDAR_TIPO_ICONO, AGENDAR_TIPO_LABEL, AGENDAR_TIPOS, hojaEnviar, hojaInicial, hojaReducer, type AgendaRespuesta, type AgendarDestino, type HojaEvento, type HojaState } from "@/lib/portal/agenda/hoja";
import { agendarAction } from "../agenda/actions";
import { AgendarCampos } from "./AgendarCampos";

const EVENTO = "pt:agendar";

/** Abre la hoja para esa empresa (también la usan las tarjetas de la Agenda). */
export function abrirAgendar(d: AgendarDestino) {
  window.dispatchEvent(new CustomEvent<AgendarDestino>(EVENTO, { detail: d }));
}

export function AgendarBoton({ destino, label = "Agendar", className = "pt-btn pt-btn-primary" }: { destino: AgendarDestino; label?: string; className?: string }) {
  return (
    <a
      className={className}
      href={`/portal/empresas/${destino.companyId}#agendar`}
      role="button"
      onClick={(e) => {
        e.preventDefault();
        abrirAgendar(destino);
      }}
    >
      {label}
    </a>
  );
}

/** Aviso breve al pie (lo que respondió el servidor). */
export function Toast({ r, onDone }: { r: AgendaRespuesta | null; onDone: () => void }) {
  useEffect(() => {
    if (!r) return;
    const t = setTimeout(onDone, r.ok ? 4000 : 7000);
    return () => clearTimeout(t);
  }, [r, onDone]);
  if (!r) return null;
  return (
    <div className={`pt-toast${r.ok ? "" : " pt-toast-error"}`} role={r.ok ? "status" : "alert"}>
      <span style={{ whiteSpace: "pre-line" }}>{r.text}</span>
      <button type="button" className="pt-toast-x" aria-label="Cerrar aviso" onClick={onDone}>
        ×
      </button>
    </div>
  );
}

/** El contenido de la hoja (puro de props: también lo pintan las pruebas). */
export function AgendarFormulario({
  destino,
  s,
  dispatch,
  now,
  pending,
  error,
  onEnviar,
  onCerrar,
  titleId,
  first,
  zona,
}: {
  destino: AgendarDestino;
  s: HojaState;
  dispatch: (e: HojaEvento) => void;
  now: Date;
  pending: boolean;
  error: string | null;
  onEnviar: () => void;
  onCerrar: () => void;
  titleId?: string;
  first?: RefObject<HTMLButtonElement | null>;
  zona?: string | null;
}) {
  return (
    <>
      <div className="pt-sheet-head">
        <h2 id={titleId}>
          Agendar <span className="pt-sheet-emp">{destino.razonSocial}</span>
        </h2>
        <button type="button" className="pt-sheet-x" aria-label="Cerrar" onClick={onCerrar} disabled={pending}>
          ×
        </button>
      </div>
      {destino.reemplaza && (
        <p className="pt-sheet-reemplaza">
          Reemplaza: <b>{destino.reemplaza}</b>
        </p>
      )}
      <p className="pt-sheet-q">¿Qué vas a hacer?</p>
      <div className="pt-sheet-tipos" role="group" aria-label="Tipo">
        {AGENDAR_TIPOS.map((t, i) => (
          <button key={t} ref={i === 0 ? first : undefined} type="button" className="pt-sheet-tipo" aria-pressed={s.tipo === t} onClick={() => dispatch({ type: "tipo", tipo: t })}>
            <span aria-hidden="true">{AGENDAR_TIPO_ICONO[t]}</span>
            {AGENDAR_TIPO_LABEL[t]}
          </button>
        ))}
      </div>
      <AgendarCampos s={s} onEvent={dispatch} now={now} zona={zona} disabled={pending} nota={{ value: s.nota, onChange: (v) => dispatch({ type: "nota", value: v }) }} />
      {s.tipo === "visita" && (
        <div className="pt-agf">
          <label className="pt-agf-q">
            Lugar
            <input type="text" className="pt-agf-input" maxLength={200} value={s.lugar} placeholder="Base, oficina…" onChange={(e) => dispatch({ type: "lugar", value: e.target.value })} />
          </label>
          <label className="pt-check">
            <input type="checkbox" checked={s.conTecnico} onChange={(e) => dispatch({ type: "tecnico", value: e.target.checked })} /> Con el técnico
          </label>
        </div>
      )}
      <p className="pt-sheet-status" role={error ? "alert" : "status"}>
        {pending ? "Agendando…" : error}
      </p>
      <div className="pt-agf-acts">
        <button type="button" className="pt-btn pt-btn-primary" disabled={pending} onClick={onEnviar}>
          {pending ? "Agendando…" : "Agendar"}
        </button>
        <button type="button" className="pt-btn" disabled={pending} onClick={onCerrar}>
          Cancelar
        </button>
      </div>
    </>
  );
}

export function AgendarHoja({ today }: { today: string }) {
  const [destino, setDestino] = useState<AgendarDestino | null>(null);
  const [s, dispatch] = useReducer(hojaReducer, hojaInicial());
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<AgendaRespuesta | null>(null);
  const [now, setNow] = useState(() => new Date(`${today}T12:00:00-05:00`));
  const [pending, start] = useTransition();
  const titleId = useId();
  const first = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<AgendarDestino>).detail;
      setDestino(d);
      setError(null);
      setNow(new Date());
      // hoja limpia, con el tipo que pidió quien abrió (si no, ninguno marcado: el primer toque es el tipo)
      dispatch({ type: "reset", tipo: d.tipo ?? null });
      setTimeout(() => first.current?.focus(), 30);
    };
    window.addEventListener(EVENTO, on);
    return () => window.removeEventListener(EVENTO, on);
  }, []);

  useEffect(() => {
    if (!destino) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setDestino(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [destino]);

  const enviar = () => {
    if (!destino) return;
    const p = hojaEnviar(s, destino);
    if ("error" in p) {
      setError(p.error);
      return;
    }
    setError(null);
    start(async () => {
      const r = await agendarAction(p);
      if (r.ok) {
        setDestino(null);
        setToast(r);
      } else setError(r.text);
    });
  };

  return (
    <>
      <Toast r={toast} onDone={() => setToast(null)} />
      {destino && (
        <div className="pt-sheet-wrap">
          <div className="pt-sheet-backdrop" onClick={() => !pending && setDestino(null)} aria-hidden="true" />
          <div className="pt-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId}>
            <AgendarFormulario destino={destino} s={s} dispatch={dispatch} now={now} pending={pending} error={error} onEnviar={enviar} onCerrar={() => setDestino(null)} titleId={titleId} first={first} />
          </div>
        </div>
      )}
    </>
  );
}
