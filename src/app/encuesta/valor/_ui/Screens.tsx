/**
 * Corrida N — pantallas de la encuesta de valor (enlace personal y general): una pregunta por pantalla, barra de avance,
 * opciones como botones grandes, "Atrás" y "Siguiente"/"Saltar". Server component: todo funciona sin JavaScript
 * (formulario + server action + redirect; los campos "¿cuál?" se muestran con CSS :has). CheckLimit (cliente) solo
 * desactiva las casillas al llegar al máximo y cuenta las elegidas; el límite real lo valida el servidor.
 */
import type { ReactNode } from "react";
import type { ValueSurveyAnswers } from "@/lib/portal/store/types";
import { loadValorConfig, type ValorConfig } from "@/lib/portal/survey/valor/config";
import { isOptionalStep, orderedAttributes, PASO_CIERRE, stepProgress, VALOR_ERROR_TEXT, type ValorFieldError } from "@/lib/portal/survey/valor/questions";
import type { ValorLinkRef, ValorView } from "@/lib/portal/survey/valor/service";
import { valorAction } from "./actions";
import { CheckLimit } from "./CheckLimit";
import { AtencionQuestion } from "../../AtencionQuestion";
import { DEFAULT_FIRMA, firmaLine } from "@/lib/portal/survey/firma";

const DEFAULT_FIRMA_LINE = firmaLine(DEFAULT_FIRMA);

export interface ScreenProps {
  view: ValorView;
  errors: ValorFieldError[];
  /** ?prueba=1 en la URL (se arrastra a los formularios). */
  pruebaParam: boolean;
  /** Corrida M: línea de la firma ("Dpto. de Postventa · 360 Tyres"). */
  firma?: string;
}

function linkValue(ref: ValorLinkRef): string {
  return ref.kind === "general" ? "general" : ref.token;
}

function Hidden({ lk, paso, prueba, op }: { lk: ValorLinkRef; paso: number; prueba: boolean; op: string }) {
  return (
    <>
      <input type="hidden" name="link" value={linkValue(lk)} />
      <input type="hidden" name="paso" value={paso} />
      <input type="hidden" name="op" value={op} />
      {prueba && <input type="hidden" name="prueba" value="1" />}
    </>
  );
}

function Foot({ cfg, firma }: { cfg: ValorConfig; firma?: string }) {
  return (
    <>
      <p className="vl-datos">{cfg.pieDatos}</p>
      <p className="sv-foot sv-firma">{firma ?? DEFAULT_FIRMA_LINE}</p>
    </>
  );
}

function PruebaBanner({ on }: { on: boolean }) {
  if (!on) return null;
  return <div className="sv-notice vl-prueba">Respuesta de prueba: no se cuenta en los resultados.</div>;
}

function Errors({ errors }: { errors: ValorFieldError[] }) {
  if (!errors.length) return null;
  return (
    <div className="vl-error" role="alert">
      {errors.map((e) => (
        <p key={e}>{VALOR_ERROR_TEXT[e]}</p>
      ))}
    </div>
  );
}

function OtraPersona({ r, prueba }: { r: ValorLinkRef; prueba: boolean }) {
  return (
    <form action={valorAction} className="vl-otra">
      <Hidden lk={r} paso={0} prueba={prueba} op="nueva" />
      <span>{r.kind === "general" ? "¿Responde otra persona?" : "¿Responde otra persona de su empresa?"}</span>
      <button type="submit" className="vl-link">
        Empezar una respuesta nueva
      </button>
    </form>
  );
}

function Radio({ name, value, label, checked, required }: { name: string; value: string; label: string; checked: boolean; required?: boolean }) {
  return (
    <label className="vl-opt">
      <input type="radio" name={name} value={value} defaultChecked={checked} required={required} />
      <span>{label}</span>
    </label>
  );
}

function Check({ name, value, label, checked }: { name: string; value: string; label: string; checked: boolean }) {
  return (
    <label className="vl-opt vl-opt-check">
      <input type="checkbox" name={name} value={value} defaultChecked={checked} />
      <span>{label}</span>
    </label>
  );
}

function TextLine({ name, label, value, max, placeholder, autoComplete, inputMode }: { name: string; label: string; value?: string; max: number; placeholder?: string; autoComplete?: string; inputMode?: "text" | "tel" | "numeric" }) {
  return (
    <label className="vl-field">
      <span>{label}</span>
      <input className="vl-input" type="text" name={name} defaultValue={value ?? ""} maxLength={max} placeholder={placeholder} autoComplete={autoComplete ?? "off"} inputMode={inputMode} />
    </label>
  );
}

function Question({ title, hint, children, max }: { title: string; hint?: string; children: ReactNode; max?: number }) {
  return (
    <fieldset className="sv-q vl-q" data-max={max}>
      <legend className="vl-title">{title}</legend>
      {hint && <p className="vl-hint">{hint}</p>}
      {/* cuántas lleva marcadas ("2 de 3"): lo llena CheckLimit; el máximo ya lo dice la pregunta */}
      {max ? <p className="vl-hint vl-count" data-count aria-live="polite" /> : null}
      {children}
    </fieldset>
  );
}

function StepBody({ step, a, cfg }: { step: number; a: ValueSurveyAnswers; cfg: ValorConfig }) {
  const P = cfg.preguntas;
  const max = cfg.limites.maxTextoCorto;
  const attrs = orderedAttributes(a, cfg);
  switch (step) {
    case 1:
      return (
        <Question title={P.cargo.texto}>
          <div className="vl-opts">
            {P.cargo.opciones.map((o) => (
              <Radio key={o.id} name="cargo" value={o.id} label={o.label} checked={a.cargo === o.id} />
            ))}
          </div>
          <div className="vl-otro">
            <TextLine name="cargoOtro" label="¿Cuál es su cargo? (opcional)" value={a.cargoOtro} max={max} />
          </div>
        </Question>
      );
    case 2:
      return (
        <Question title={P.mas.texto} max={P.mas.elegir}>
          <div className="vl-opts">
            {attrs.map((o) => (
              <Check key={o.id} name="mas" value={o.id} label={o.label} checked={(a.mas ?? []).includes(o.id)} />
            ))}
          </div>
        </Question>
      );
    case 3: {
      const mas = new Set(a.mas ?? []);
      return (
        <Question title={P.menos.texto} max={P.menos.elegir}>
          <div className="vl-opts">
            {attrs
              .filter((o) => !mas.has(o.id))
              .map((o) => (
                <Check key={o.id} name="menos" value={o.id} label={o.label} checked={(a.menos ?? []).includes(o.id)} />
              ))}
          </div>
        </Question>
      );
    }
    case 4: {
      const escala = P.notas.escala;
      return (
        <Question title={P.notas.texto} hint={`De 1 (${escala["1"] ?? "muy mal"}) a 5 (${escala["5"] ?? "muy bien"}).`}>
          {(a.mas ?? []).map((id) => {
            const label = cfg.atributos.find((x) => x.id === id)?.label ?? id;
            return (
              <div className="vl-nota" key={id} role="radiogroup" aria-label={label}>
                <p className="vl-nota-label">{label}</p>
                <div className="vl-scale vl-scale-5">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <label className="vl-opt vl-num" key={n}>
                      <input type="radio" name={`nota_${id}`} value={n} defaultChecked={a.notas?.[id] === n} aria-label={`${n} · ${escala[String(n)] ?? ""}`} />
                      <span>{n}</span>
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
          <div className="vl-ends">
            <span>1 · {escala["1"]}</span>
            <span>5 · {escala["5"]}</span>
          </div>
        </Question>
      );
    }
    case 5:
      return (
        <Question title={P.primeraVez.texto} hint="Elija una.">
          <div className="vl-opts">
            {P.primeraVez.opciones.map((o) => (
              <Radio key={o.id} name="primeraVez" value={o.id} label={o.label} checked={a.primeraVez === o.id} />
            ))}
          </div>
          <div className="vl-otro">
            <TextLine name="primeraVezOtro" label="¿Por qué otro motivo? (opcional)" value={a.primeraVezOtro} max={max} />
          </div>
        </Question>
      );
    case 6:
      return (
        <Question title={P.competencia.texto}>
          <TextLine name="competidores" label="Proveedores y marcas (opcional)" value={a.competidores} max={max} placeholder="Ej.: proveedor, marcas que usa" />
          <p className="vl-sub">{P.competencia.comparacionTexto}</p>
          {P.competencia.filas.map((f) => (
            <div className="vl-nota" key={f.id} role="radiogroup" aria-label={f.label}>
              <p className="vl-nota-label">{f.label}</p>
              <div className="vl-scale vl-scale-3">
                {P.competencia.valores.map((v) => (
                  <label className="vl-opt" key={v.id}>
                    <input type="radio" name={`comp_${f.id}`} value={v.id} defaultChecked={a.comparacion?.[f.id] === v.id} />
                    <span>{v.label}</span>
                  </label>
                ))}
              </div>
            </div>
          ))}
        </Question>
      );
    case 7:
      return (
        <Question title={P.participacion.texto}>
          <div className="vl-opts">
            {P.participacion.opciones.map((o) => (
              <Radio key={o.id} name="participacion" value={o.id} label={o.label} checked={a.participacion === o.id} />
            ))}
          </div>
        </Question>
      );
    case 8:
      return (
        <Question title={P.masCompra.texto} max={P.masCompra.elegir}>
          <div className="vl-opts">
            {P.masCompra.opciones.map((o) => (
              <Check key={o.id} name="masCompra" value={o.id} label={o.label} checked={(a.masCompra ?? []).includes(o.id)} />
            ))}
          </div>
          <div className="vl-otro">
            <TextLine name="masCompraOtro" label="¿Qué otra cosa? (opcional)" value={a.masCompraOtro} max={max} />
          </div>
        </Question>
      );
    case 9:
      return (
        <Question title={P.nps.texto}>
          <div className="vl-scale vl-scale-11">
            {Array.from({ length: 11 }, (_, n) => (
              <label className="vl-opt vl-num" key={n}>
                <input type="radio" name="nps" value={n} defaultChecked={a.nps === n} required aria-label={`${n}`} />
                <span>{n}</span>
              </label>
            ))}
          </div>
          <div className="vl-ends">
            <span>0 · {P.nps.extremos[0]}</span>
            <span>10 · {P.nps.extremos[1]}</span>
          </div>
          <TextLine name="npsPorque" label={`${P.nps.porque} (opcional)`} value={a.npsPorque} max={max} />
        </Question>
      );
    case 10:
      return (
        <Question title={P.extranaria.texto}>
          <TextLine name="extranaria" label="Su respuesta (opcional)" value={a.extranaria} max={max} />
        </Question>
      );
    default:
      return (
        <>
          <Question title={P.mide.texto}>
            <div className="vl-opts">
              {P.mide.opciones.map((o) => (
                <Radio key={o.id} name="mide" value={o.id} label={o.label} checked={a.mide === o.id} />
              ))}
            </div>
          </Question>
          <Question title={P.inspeccion.texto}>
            <div className="vl-opts vl-opts-2">
              {P.inspeccion.opciones.map((o) => (
                <Radio key={o.id} name="inspeccion" value={o.id} label={o.label} checked={a.inspeccion === o.id} />
              ))}
            </div>
            <div className="vl-si">
              <TextLine name="inspeccionNombre" label="Nombre" value={a.inspeccionNombre} max={max} autoComplete="name" />
              <TextLine name="inspeccionCelular" label="Celular" value={a.inspeccionCelular} max={20} autoComplete="tel" inputMode="tel" placeholder="9XX XXX XXX" />
              <TextLine name="inspeccionHorario" label="Mejor horario para llamarle" value={a.inspeccionHorario} max={max} placeholder="Ej.: mañanas" />
            </div>
          </Question>
          {/* corrida M: atención del asesor comercial (opcional, sin su nombre) */}
          <div className="vl-q">
            <AtencionQuestion legendClass="vl-title" defaults={{ atencion: a.atencion ?? null, destaca: a.atencionDestaca, mejorar: a.atencionMejorar, comentario: a.atencionComentario ?? null }} />
          </div>
        </>
      );
  }
}

function Progress({ step }: { step: number }) {
  const p = stepProgress(step);
  return (
    <div className="vl-progress">
      <div className="vl-progress-label">{p.label}</div>
      <div className="vl-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.pct} aria-label="Avance de la encuesta">
        <div className="vl-bar-fill" style={{ width: `${p.pct}%` }} />
      </div>
    </div>
  );
}

function Head({ cfg, razonSocial }: { cfg: ValorConfig; razonSocial: string | null }) {
  return (
    <div className="vl-head">
      <p className="vl-encabezado">{cfg.encabezado}</p>
      {razonSocial && <p className="sv-company vl-empresa">{razonSocial}</p>}
    </div>
  );
}

export function ValorScreens({ view, errors, pruebaParam, firma }: ScreenProps) {
  const cfg = loadValorConfig();
  if (view.status === "invalido") {
    return (
      <div className="sv-card">
        <h1>Enlace no válido</h1>
        <p className="sv-muted">Revise que el enlace esté completo. Si el problema sigue, pida uno nuevo a su ejecutivo de 360 Tyres.</p>
      </div>
    );
  }

  if (view.status === "inicio") {
    const prueba = pruebaParam || view.prueba !== null;
    const general = view.ref.kind === "general";
    return (
      <>
        <PruebaBanner on={prueba} />
        <div className="sv-card vl-card">
          <h1>{cfg.encabezado.split("·")[0]!.trim()}</h1>
          <p className="vl-encabezado">{cfg.encabezado.split("·").slice(1).join("·").trim()}</p>
          {view.razonSocial && <p className="sv-company vl-empresa">{view.razonSocial}</p>}
          <p className="sv-muted">Queremos saber qué valora usted al comprar llantas y en qué podemos mejorar. Se responde desde el celular, una pregunta por pantalla.</p>
          <form action={valorAction}>
            <Hidden lk={view.ref} paso={0} prueba={pruebaParam} op="empezar" />
            {general && (
              <fieldset className="sv-q vl-q">
                <legend className="vl-title">¿De qué empresa nos responde?</legend>
                <label className="vl-field">
                  <span>RUC o razón social</span>
                  <input className="vl-input" type="text" name="empresa" required minLength={2} maxLength={cfg.limites.maxEmpresaTexto} autoComplete="organization" placeholder="Ej.: 20123456789" />
                </label>
                <Errors errors={errors} />
              </fieldset>
            )}
            {!general && <Errors errors={errors} />}
            <div className="vl-nav vl-nav-solo">
              <button type="submit" className="sv-submit vl-next">
                Empezar
              </button>
            </div>
          </form>
        </div>
        <Foot cfg={cfg} firma={firma} />
      </>
    );
  }

  if (view.status === "fin") {
    return (
      <>
        <PruebaBanner on={view.prueba} />
        <div className="sv-card sv-done">
          <div className="sv-done-mark" aria-hidden="true">
            ✓
          </div>
          <h1>Recibimos sus respuestas</h1>
          <p className="sv-muted">{cfg.mensajeFinal}</p>
        </div>
        <OtraPersona r={view.ref} prueba={pruebaParam} />
        <Foot cfg={cfg} firma={firma} />
      </>
    );
  }

  const { step, response } = view;
  const optional = isOptionalStep(step);
  const last = step === PASO_CIERRE;
  const prueba = pruebaParam || response.pruebaMotivo === "parametro";
  return (
    <>
      <PruebaBanner on={view.prueba} />
      <Head cfg={cfg} razonSocial={view.razonSocial} />
      <Progress step={step} />
      <form action={valorAction} className="sv-card vl-card" key={step}>
        <Hidden lk={view.ref} paso={step} prueba={prueba} op="paso" />
        <StepBody step={step} a={response.answers} cfg={cfg} />
        <Errors errors={errors} />
        <div className="vl-nav">
          {/* Siguiente va primero: Enter envía el primer botón del formulario */}
          <button type="submit" name="dir" value="siguiente" className="sv-submit vl-next">
            {last ? "Enviar respuestas" : "Siguiente"}
          </button>
          {optional && !last && (
            <button type="submit" name="dir" value="saltar" className="vl-btn vl-skip" formNoValidate>
              Saltar
            </button>
          )}
          {step > 1 && (
            <button type="submit" name="dir" value="atras" className="vl-btn vl-back" formNoValidate>
              Atrás
            </button>
          )}
        </div>
      </form>
      <CheckLimit key={`limite-${step}`} />
      <OtraPersona r={view.ref} prueba={prueba} />
      <Foot cfg={cfg} firma={firma} />
    </>
  );
}
