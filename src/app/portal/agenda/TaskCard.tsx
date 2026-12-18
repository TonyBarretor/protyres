"use client";
/**
 * Corrida M, puntos 3, 7 y 8 — la tarjeta de una tarea de la Agenda (y del bloque "Próximo paso" de la ficha).
 *
 *  - UNA acción principal grande (abajo, al alcance del pulgar): ejecutar (tel:, wa.me, mailto:), "Agregar contacto" si
 *    falta el dato, "Registrar visita" / "¿Fuiste?", "Completar" o "Hecho". Lo demás va en "Más": registrar resultado,
 *    posponer a la próxima semana, reprogramar a una fecha, ver la ficha. A la vista, la casilla (completar) y "Mañana".
 *  - "¿Cómo te fue?": se abre solo al volver al portal después de ejecutar (la tarjeta recuerda que se tocó, también si
 *    el navegador recargó la página). Resultados de un toque; el siguiente paso queda elegido y se cambia con un toque;
 *    "Guardar" registra todo (dos toques). Contador de intentos, sugerencia tras N sin respuesta (soltar: solo si el
 *    vendedor lo elige) y, tras un contacto efectivo, la oferta de completar el sondeo con las preguntas clave que faltan.
 *  - Visita: Realizada (→ ¿Qué sigue?) · No fui (motivo de un toque y nueva fecha) · Reprogramar (fecha y hora).
 *  - Deslizar a la derecha completa y a la izquierda pospone a mañana (en pantallas táctiles), con los botones
 *    equivalentes siempre visibles.
 * El estado de "¿Cómo te fue?" es puro (agenda/hoja.ts: comoReducer, comoPayload).
 * Corrida U: la hora en negrita junto al día (con la equivalencia si el teléfono está en otra zona) y la nota en la línea
 * siguiente; "Otra fecha", "Reprogramar", "No fui → ¿Nueva fecha?" y "Cambiar" usan el mismo formulario que la hoja
 * "Agendar" (AgendarCampos: Cuándo, Hora y, al mover, la Nota). Antes, con una fecha elegida que era mañana, el chip
 * "Elegir fecha" pasaba a decir "Mañana" junto al atajo "Mañana": dos botones iguales.
 */
import Link from "next/link";
import { useEffect, useReducer, useRef, useState, useTransition, type PointerEvent as RPointerEvent } from "react";
import { ATAJOS, comoInicial, comoPayload, comoReducer, cuandoHoraInicial, cuandoHoraPayload, cuandoHoraReducer, diaCorto, type AgendaRespuesta, type ComoTeFue, type CuandoHora, type CuandoHoraEvento, type CuandoInput, type Opcion, type ResultadoUi } from "@/lib/portal/agenda/hoja";
import type { AvisoView } from "@/lib/portal/agenda/avisos";
import { AgendarCampos } from "../_components/AgendarCampos";
import { HoraLima } from "../_components/HoraLima";
import { completarAction, noFuiAction, posponerAction, reprogramarAction, soltarAction } from "./actions";

/** Lo que el servidor le pasa a la tarjeta (serializable). */
export interface TaskView {
  key: string;
  tipo: string;
  /** "Llamar", "Enviar cotización"… */
  titulo: string;
  icono: string;
  razonSocial: string | null;
  companyId: number | null;
  href: string | null;
  nota: string | null;
  /** "10:30" o null (sin hora). */
  hora: string | null;
  /** Corrida U: el día (AAAA-MM-DD de Lima) de la hora, para la equivalencia en la zona del teléfono. */
  fecha?: string | null;
  /** "Hoy", "Mañana", "lun 15 dic" */
  dia: string;
  estado: { clase: "atrasada" | "hoy" | "proxima" | "hecha" | "no"; texto: string };
  intento: string | null;
  accion:
    | { kind: "ejecutar"; href: string; label: string; destino: string | null; externo: boolean }
    | { kind: "agregar_contacto"; href: string; label: string; falta: string }
    | { kind: "visita"; label: string }
    | { kind: "abrir"; href: string; label: string }
    | { kind: "hecho"; label: string };
  /** Tiene resultados de un toque (llamar, WhatsApp, correo, otro). */
  pideResultado: boolean;
  /** Visita con la hora pasada sin registro. */
  fuiste: boolean;
  /** Cerrada (pestaña Hechas): solo se muestra. */
  cerrada: boolean;
  /** Resultado de una cerrada ("No contestó"). */
  resultado: string | null;
  /** Guion de oficina u otra línea de ayuda. */
  ayuda?: string[] | null;
}

type Panel = null | "como" | "visita" | "nofui" | "reprogramar" | "mas" | "fecha";

const EJECUTADA = "pt-agenda-ejecutada";
const TIPOS_SIGUIENTE = [
  { id: "llamar", etiqueta: "Llamar" },
  { id: "whatsapp", etiqueta: "WhatsApp" },
  { id: "correo", etiqueta: "Correo" },
  { id: "visita", etiqueta: "Visita" },
];

function leer(): string | null {
  try {
    return sessionStorage.getItem(EJECUTADA);
  } catch {
    return null;
  }
}
function guardar(key: string | null) {
  try {
    if (key) sessionStorage.setItem(EJECUTADA, key);
    else sessionStorage.removeItem(EJECUTADA);
  } catch {
    /* sin almacenamiento: se abre igual en esta misma vista */
  }
}

function siguienteTexto(s: { tipo: string } & CuandoInput, now: Date): string {
  const t = TIPOS_SIGUIENTE.find((x) => x.id === s.tipo)?.etiqueta ?? s.tipo.replace(/_/g, " ");
  const d = s.cuando === "fecha" ? (s.fecha ? diaCorto(s.fecha, now) : "") : (ATAJOS.find((a) => a.id === s.cuando)?.etiqueta ?? "");
  return `${t} · ${d}`;
}

export function TaskCard({ t, como, motivosNoFui, today, nowIso, abierto = null }: { t: TaskView; como: ComoTeFue | null; motivosNoFui: Opcion[]; today: string; nowIso: string; abierto?: Panel }) {
  const now = new Date(nowIso);
  const [panel, setPanel] = useState<Panel>(abierto);
  const [c, dispatch] = useReducer(comoReducer, comoInicial());
  const [cambiar, setCambiar] = useState(false);
  const [respuesta, setRespuesta] = useState<AgendaRespuesta | null>(null);
  const [hecha, setHecha] = useState(false);
  const [pending, start] = useTransition();
  const [motivo, setMotivo] = useState<string | null>(null);
  // corrida U: el formulario único (Cuándo, Hora, Nota) de "Otra fecha", "Reprogramar", "No fui" y "Cambiar"
  const [ch, setCh] = useState<CuandoHora>(() => cuandoHoraInicial(null, { ninguna: abierto === "nofui" }));
  const [nota, setNota] = useState(t.nota ?? "");
  const [chError, setChError] = useState<string | null>(null);
  const onCh = (e: CuandoHoraEvento) => {
    setChError(null);
    setCh((x) => cuandoHoraReducer(x, e));
  };
  const abrir = (p: Panel) => {
    setCh(cuandoHoraInicial(null, { ninguna: p === "nofui" }));
    setNota(t.nota ?? "");
    setChError(null);
    setPanel(p);
  };
  // "¿Cómo te fue? → Cambiar": el mismo Cuándo y Hora, que mueve el siguiente paso propuesto
  const onSiguiente = (e: CuandoHoraEvento) => {
    const n = cuandoHoraReducer(ch, e);
    setCh(n);
    const p = cuandoHoraPayload(n);
    if (p === null) dispatch({ type: "sinSiguiente" });
    else if (!("error" in p)) dispatch({ type: "cuando", cuando: p.cuando, fecha: p.fecha ?? undefined, hora: p.hora ?? null });
  };
  /** Cuándo listo para mandar (con la nota si cambió) o el error a la vista. */
  const nuevaFecha = (): (CuandoInput & { nota?: string }) | null | false => {
    const p = cuandoHoraPayload(ch);
    if (p && "error" in p) {
      setChError(p.error);
      return false;
    }
    if (!p) return null;
    const n = nota.trim();
    return n && n !== (t.nota ?? "").trim() ? { ...p, nota: n } : p;
  };
  const [dx, setDx] = useState(0);
  const drag = useRef<{ x: number; y: number; id: number } | null>(null);

  // "¿Cómo te fue?" al volver al portal después de ejecutar (misma vista o la página recargada)
  useEffect(() => {
    if (t.cerrada || !t.pideResultado) return;
    const check = () => {
      if (document.visibilityState === "visible" && leer() === t.key) setPanel("como");
    };
    check();
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  }, [t.key, t.cerrada, t.pideResultado]);

  const run = (fn: () => Promise<AgendaRespuesta>, cerrar = true) =>
    start(async () => {
      const r = await fn();
      setRespuesta(r);
      if (r.ok) {
        guardar(null);
        if (cerrar) setHecha(true);
        setPanel(null);
      }
    });

  const completar = () => {
    if (t.accion.kind === "visita") return setPanel("visita");
    if (t.pideResultado) return setPanel("como");
    run(() => completarAction({ key: t.key }));
  };
  const manana = () => run(() => posponerAction({ key: t.key, cuando: "manana" }));

  const onDown = (e: RPointerEvent<HTMLElement>) => {
    if (e.pointerType !== "touch" || t.cerrada || panel) return;
    drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
  };
  const onMove = (e: RPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const x = e.clientX - d.x;
    if (Math.abs(e.clientY - d.y) > 30 && Math.abs(x) < 30) {
      drag.current = null;
      setDx(0);
      return;
    }
    setDx(Math.max(-120, Math.min(120, x)));
  };
  const onUp = () => {
    const x = dx;
    drag.current = null;
    setDx(0);
    if (x > 90) completar();
    else if (x < -90 && (t.estado.clase === "hoy" || t.estado.clase === "atrasada")) manana();
  };

  const elegido: ResultadoUi | null = como?.resultados.find((r) => r.id === c.resultado) ?? null;
  const payload = comoPayload(t.key, c);

  if (hecha && respuesta?.ok) {
    return (
      <li className="pt-task pt-task-done" aria-live="polite">
        <p className="pt-task-ok">✓ {respuesta.text.split("\n")[0]}</p>
        {respuesta.text.split("\n").slice(1).map((l, i) => (
          <p key={i} className="pt-small pt-muted">
            {l}
          </p>
        ))}
        {respuesta.sondeo && (
          <div className="pt-task-offer">
            <p className="pt-small">
              ¿Completas el sondeo ahora? Faltan: {respuesta.sondeo.faltan.map((f) => `«${f}»`).join(", ")}.
            </p>
            <Link className="pt-btn pt-btn-sm" href={respuesta.sondeo.href}>
              Completar sondeo
            </Link>
          </div>
        )}
        {respuesta.soltar && (
          <div className="pt-task-offer">
            <p className="pt-small">{respuesta.soltar.texto}</p>
            <button type="button" className="pt-btn pt-btn-sm" disabled={pending} onClick={() => run(() => soltarAction(respuesta.soltar!.companyId))}>
              Soltar empresa
            </button>
          </div>
        )}
      </li>
    );
  }

  const main = t.accion;
  const mainEl =
    main.kind === "ejecutar" ? (
      <a
        className="pt-btn pt-btn-primary pt-task-main"
        href={main.href}
        target={main.externo ? "_blank" : undefined}
        rel={main.externo ? "noopener noreferrer" : undefined}
        onClick={() => {
          guardar(t.key);
          // en la misma vista (tel:, mailto:) la pregunta queda lista para cuando vuelva
          setTimeout(() => setPanel("como"), 600);
        }}
      >
        {main.label}
        {main.destino && <span className="pt-task-dest">{main.destino}</span>}
      </a>
    ) : main.kind === "agregar_contacto" || main.kind === "abrir" ? (
      <Link className="pt-btn pt-btn-primary pt-task-main" href={main.href}>
        {main.label}
        {main.kind === "agregar_contacto" && <span className="pt-task-dest">falta {main.falta}</span>}
      </Link>
    ) : (
      <button type="button" className="pt-btn pt-btn-primary pt-task-main" disabled={pending} onClick={completar}>
        {main.label}
      </button>
    );

  return (
    <li
      className={`pt-task pt-task-${t.estado.clase}`}
      data-key={t.key}
      style={dx ? { transform: `translateX(${dx}px)` } : undefined}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={() => {
        drag.current = null;
        setDx(0);
      }}
    >
      {dx !== 0 && (
        <span className={`pt-task-swipe ${dx > 0 ? "is-done" : "is-later"}`} aria-hidden="true">
          {dx > 0 ? "Completar" : "Mañana"}
        </span>
      )}
      <div className="pt-task-top">
        {!t.cerrada && (
          <button type="button" className="pt-task-check" aria-label={`Completar: ${t.titulo}${t.razonSocial ? ` a ${t.razonSocial}` : ""}`} disabled={pending} onClick={completar}>
            <span aria-hidden="true" />
          </button>
        )}
        <div className="pt-task-body">
          <div className="pt-task-title">
            <span aria-hidden="true">{t.icono}</span> <b>{t.titulo}</b>
            {t.razonSocial && (
              <>
                {" · "}
                {t.href ? (
                  <Link className="pt-task-emp" href={t.href}>
                    {t.razonSocial}
                  </Link>
                ) : (
                  <span className="pt-task-emp">{t.razonSocial}</span>
                )}
              </>
            )}
          </div>
          <div className="pt-task-meta">
            <span className={`pt-estado pt-estado-${t.estado.clase}`}>{t.estado.texto}</span>
            {/* el día solo si no lo dice ya el estado ("Hoy" · "Hoy"); corrida U: la hora en negrita junto al día */}
            {(t.dia !== t.estado.texto || t.hora) && (
              <span className="pt-task-cuando">
                {t.dia !== t.estado.texto ? t.dia : null}
                {t.dia !== t.estado.texto && t.hora ? " " : null}
                {t.hora && <HoraLima fecha={t.fecha} hora={t.hora} />}
              </span>
            )}
            {t.intento && <span className="pt-task-int">{t.intento}</span>}
            {t.resultado && <span>{t.resultado}</span>}
          </div>
          {t.nota && <p className="pt-task-nota">{t.nota}</p>}
          {t.ayuda && t.ayuda.length > 0 && (
            <div className="pv-guion">
              <strong>Aún no sabes dónde están sus unidades.</strong> Pregunta en recepción:
              <ol>
                {t.ayuda.map((q, i) => (
                  <li key={i}>{q}</li>
                ))}
              </ol>
            </div>
          )}
        </div>
      </div>

      {!t.cerrada && panel === "como" && como && (
        <div className="pt-como" role="group" aria-label="¿Cómo te fue?">
          <p className="pt-como-q">¿Cómo te fue?</p>
          <div className="pt-chips">
            {como.resultados
              .filter((r) => t.tipo !== "visita" || r.id === "realizada")
              .map((r) => (
                <button key={r.id} type="button" className="pt-chip pt-chip-lg" aria-pressed={c.resultado === r.id} onClick={() => dispatch({ type: "resultado", r })}>
                  {r.etiqueta}
                </button>
              ))}
          </div>
          {elegido?.intentoTexto && <p className="pt-small pt-task-int">{elegido.intentoTexto}</p>}
          {elegido?.sugerencia && (
            <div className="pt-task-offer">
              <p className="pt-small">{elegido.sugerencia}</p>
              {t.companyId !== null && (
                <button type="button" className="pt-btn pt-btn-sm" disabled={pending} onClick={() => run(() => soltarAction(t.companyId!))}>
                  Soltar empresa
                </button>
              )}
            </div>
          )}
          {elegido?.propuesta.kind === "elegir" && (
            <>
              <p className="pt-como-q">{elegido.propuesta.texto}</p>
              <div className="pt-chips">
                {elegido.propuesta.opciones.map((o) => (
                  <button key={o.id} type="button" className="pt-chip" aria-pressed={c.opcion === o.id} onClick={() => dispatch({ type: "opcion", r: elegido, id: o.id })}>
                    {o.etiqueta}
                  </button>
                ))}
              </div>
            </>
          )}
          {c.sinInteres && (
            <>
              <p className="pt-como-q">¿Por qué no le interesa?</p>
              <div className="pt-chips">
                {como.motivosPerdida.map((m) => (
                  <button key={m.id} type="button" className="pt-chip" aria-pressed={c.motivo === m.id} onClick={() => dispatch({ type: "motivo", id: m.id })}>
                    {m.etiqueta}
                  </button>
                ))}
              </div>
            </>
          )}
          {elegido && !c.sinInteres && (
            <div className="pt-como-sig">
              <p>
                Siguiente: <b>{c.siguiente ? siguienteTexto(c.siguiente, now) : "nada agendado"}</b>{" "}
                <button
                  type="button"
                  className="pt-linkbtn"
                  aria-expanded={cambiar}
                  onClick={() => {
                    if (!cambiar) setCh(cuandoHoraInicial(c.siguiente, { ninguna: !c.siguiente }));
                    setCambiar((v) => !v);
                  }}
                >
                  {cambiar ? "Listo" : "Cambiar"}
                </button>
              </p>
              {cambiar && (
                <>
                  <div className="pt-chips" role="group" aria-label="Tipo del siguiente paso">
                    {TIPOS_SIGUIENTE.map((x) => (
                      <button key={x.id} type="button" className="pt-chip" aria-pressed={c.siguiente?.tipo === x.id} onClick={() => dispatch({ type: "tipo", tipo: x.id })}>
                        {x.etiqueta}
                      </button>
                    ))}
                  </div>
                  <AgendarCampos s={ch} onEvent={onSiguiente} now={now} sinFecha="No agendar nada" />
                </>
              )}
            </div>
          )}
          <div className="pt-task-acts">
            <button type="button" className="pt-btn pt-btn-primary pt-task-main" disabled={!payload || pending} onClick={() => payload && run(() => completarAction(payload))}>
              {pending ? "Guardando…" : "Guardar"}
            </button>
            <button
              type="button"
              className="pt-btn"
              onClick={() => {
                guardar(null);
                setPanel(null);
              }}
            >
              Ahora no
            </button>
          </div>
        </div>
      )}

      {!t.cerrada && panel === "visita" && (
        <div className="pt-como" role="group" aria-label={t.fuiste ? "¿Fuiste?" : "Registrar visita"}>
          <p className="pt-como-q">{t.fuiste ? "¿Fuiste?" : "¿Cómo salió la visita?"}</p>
          <div className="pt-chips">
            <button type="button" className="pt-chip pt-chip-lg" onClick={() => setPanel("como")}>
              Realizada
            </button>
            <button type="button" className="pt-chip pt-chip-lg" onClick={() => abrir("nofui")}>
              No fui
            </button>
            <button type="button" className="pt-chip pt-chip-lg" onClick={() => abrir("reprogramar")}>
              Reprogramar
            </button>
          </div>
        </div>
      )}

      {!t.cerrada && panel === "nofui" && (
        <div className="pt-como" role="group" aria-label="No fui">
          <p className="pt-como-q">¿Qué pasó?</p>
          <div className="pt-chips">
            {motivosNoFui.map((m) => (
              <button key={m.id} type="button" className="pt-chip" aria-pressed={motivo === m.id} onClick={() => setMotivo(m.id)}>
                {m.etiqueta}
              </button>
            ))}
          </div>
          <p className="pt-como-q">¿Nueva fecha?</p>
          <AgendarCampos s={ch} onEvent={onCh} now={now} sinFecha="Sin nueva fecha" disabled={pending} />
          {chError && (
            <p className="pt-small pt-task-err" role="alert">
              {chError}
            </p>
          )}
          <div className="pt-task-acts pt-agf-acts">
            <button
              type="button"
              className="pt-btn pt-btn-primary pt-task-main"
              disabled={!motivo || pending}
              onClick={() => {
                const n = nuevaFecha();
                if (motivo && n !== false) run(() => noFuiAction({ key: t.key, motivo, nueva: n ? { cuando: n.cuando, fecha: n.fecha, hora: n.hora } : null }));
              }}
            >
              {pending ? "Guardando…" : "Guardar"}
            </button>
            <button type="button" className="pt-btn" onClick={() => setPanel("visita")}>
              Volver
            </button>
          </div>
        </div>
      )}

      {!t.cerrada && (panel === "reprogramar" || panel === "fecha") && (
        <div className="pt-como" role="group" aria-label={panel === "reprogramar" ? "Reprogramar" : "Mover a otra fecha"}>
          <p className="pt-como-q">{panel === "reprogramar" ? "Nueva fecha de la visita" : "¿Para cuándo?"}</p>
          <AgendarCampos s={ch} onEvent={onCh} now={now} nota={{ value: nota, onChange: setNota }} disabled={pending} />
          {chError && (
            <p className="pt-small pt-task-err" role="alert">
              {chError}
            </p>
          )}
          <div className="pt-task-acts pt-agf-acts">
            <button
              type="button"
              className="pt-btn pt-btn-primary pt-task-main"
              disabled={pending}
              onClick={() => {
                const n = nuevaFecha();
                if (n) run(() => (panel === "reprogramar" ? reprogramarAction({ key: t.key, ...n }) : posponerAction({ key: t.key, ...n })));
              }}
            >
              {pending ? "Guardando…" : panel === "reprogramar" ? "Reprogramar" : "Mover"}
            </button>
            <button type="button" className="pt-btn" onClick={() => setPanel(null)}>
              Cancelar
            </button>
          </div>
        </div>
      )}

      {!t.cerrada && panel === "mas" && (
        <div className="pt-task-more" role="menu">
          {t.pideResultado && (
            <button type="button" role="menuitem" className="pt-btn" onClick={() => setPanel("como")}>
              Registrar resultado
            </button>
          )}
          {t.tipo === "visita" && (
            <button type="button" role="menuitem" className="pt-btn" onClick={() => abrir("reprogramar")}>
              Reprogramar
            </button>
          )}
          <button type="button" role="menuitem" className="pt-btn" disabled={pending} onClick={() => run(() => posponerAction({ key: t.key, cuando: "proxima_semana" }))}>
            Próxima semana
          </button>
          {t.tipo !== "visita" && (
            <button type="button" role="menuitem" className="pt-btn" onClick={() => abrir("fecha")}>
              Otra fecha…
            </button>
          )}
          {t.href && (
            <Link role="menuitem" className="pt-btn" href={t.href}>
              Ver ficha
            </Link>
          )}
        </div>
      )}

      {respuesta && !respuesta.ok && (
        <p className="pt-small pt-task-err" role="alert">
          {respuesta.text}
        </p>
      )}

      {!t.cerrada && panel !== "como" && panel !== "nofui" && panel !== "reprogramar" && panel !== "fecha" && (
        <div className="pt-task-acts">
          {mainEl}
          {/* posponer a mañana: solo lo de hoy o atrasado (lo de mañana en adelante se mueve desde "Más") */}
          {(t.estado.clase === "hoy" || t.estado.clase === "atrasada") && (
            <button type="button" className="pt-btn" disabled={pending} onClick={manana} aria-label={`Posponer a mañana: ${t.titulo}`}>
              Mañana
            </button>
          )}
          <button type="button" className="pt-btn" aria-expanded={panel === "mas"} onClick={() => setPanel(panel === "mas" ? null : "mas")}>
            Más
          </button>
        </div>
      )}
    </li>
  );
}

export function AvisoCard({ a }: { a: AvisoView }) {
  return (
    <li className={`pt-task pt-task-aviso pt-task-${a.tono}`} data-key={a.key}>
      <div className="pt-task-top">
        <div className="pt-task-body">
          <div className="pt-task-title">
            <span aria-hidden="true">{a.icono}</span> <b>{a.titulo}</b>
          </div>
          <div className="pt-task-meta">
            <span className={`pt-estado pt-estado-${a.tono === "urgente" ? "atrasada" : "hoy"}`}>{a.estado}</span>
          </div>
          {a.detalle && <p className="pt-task-nota">{a.detalle}</p>}
        </div>
      </div>
      {a.accion && (
        <div className="pt-task-acts">
          <Link className="pt-btn pt-btn-primary pt-task-main" href={a.accion.href}>
            {a.accion.label}
          </Link>
        </div>
      )}
    </li>
  );
}
