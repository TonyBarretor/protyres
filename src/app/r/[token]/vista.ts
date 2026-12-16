/**
 * Corrida S, parte 2 — HTML de la página pública del enlace de un toque (/r/<token>): mínima, para el teléfono (botones de
 * 52 px, se ve a 390 px y en modo oscuro), sin JavaScript (formularios normales) y con la identidad del portal
 * (portalPage). Sin sesión ni cookies. Cabeceras: no-store, noindex y no-referrer (ENLACE_HEADERS, ver resolver-gate.ts).
 */
import { portalPage } from "@/lib/portal/auth/pages";
import { ACCION_LABEL, ENLACE_PATH } from "@/lib/portal/avisos/enlaces";
import type { EnlaceVista, SiguienteVista, TareaVista } from "@/lib/portal/avisos/resolver";
import { ENLACE_HEADERS } from "@/lib/portal/avisos/resolver-gate";
import { addDays, formatLimaDateTime, formatLimaDay, limaDateKey } from "@/lib/portal/ui/time";


const AGENDA = "/portal/agenda";

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

const CSS = [
  ".btn.sec{background:transparent;color:var(--ink);border:1px solid var(--line);font-weight:600;font-size:1rem;margin:.5rem 0}",
  ".btns{display:grid;gap:.5rem;margin:.75rem 0}.btns .btn{margin:0}",
  ".tarea{border-left:4px solid var(--accent);padding:.25rem 0 .25rem .75rem;margin:0 0 1rem}",
  ".tarea p{margin:0}.eyebrow{font-size:.8rem;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin:0 0 .25rem}",
  ".err{color:#b42318;font-weight:600}@media (prefers-color-scheme:dark){.err{color:#ff8a80}}",
  ".ok{font-size:2rem;line-height:1;margin:0 0 .5rem;color:#067647}",
  "fieldset{border:0;padding:0;margin:0 0 .75rem}legend{font-weight:600;margin:0 0 .5rem;padding:0}",
  ".chips{display:flex;flex-wrap:wrap;gap:.5rem}",
  ".chip{display:inline-flex;align-items:center;gap:.4rem;min-height:44px;padding:0 .85rem;border:1px solid var(--line);border-radius:999px;cursor:pointer}",
  ".chip:has(input:checked){border-color:var(--accent);background:color-mix(in srgb,var(--accent) 18%,transparent)}",
  "label.campo{display:block;margin:.5rem 0}label.campo span{display:block;font-size:.9rem;color:var(--muted)}",
  "input[type=date],input[type=time]{min-height:44px;font:inherit;padding:0 .5rem;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--ink);width:100%;max-width:14rem}",
  ".texto{white-space:pre-line;color:var(--ink)}",
  "a.link{display:inline-flex;align-items:center;min-height:44px;color:var(--ink)}",
].join("");

function tareaHtml(t: TareaVista): string {
  const cuando = t.conHora ? formatLimaDateTime(t.dueAt) : formatLimaDay(t.dueAt);
  return `<div class="tarea"><p class="eyebrow">${esc(t.titulo)}</p><p><b>${esc(t.empresa ?? t.nota ?? t.titulo)}</b></p>${t.empresa && t.nota ? `<p>${esc(t.nota)}</p>` : ""}<p class="small">${esc(cuando)}</p></div>`;
}

const agendaLink = (texto = "Abrir mi Agenda") => `<p><a class="link" href="${AGENDA}">${texto}</a></p>`;
const action = (token: string) => `${ENLACE_PATH}/${token}`;

function fechaCampos(o: { sinFecha: boolean; hora: string | null; now: Date }): string {
  const min = limaDateKey(o.now);
  const max = limaDateKey(addDays(o.now, 366));
  const opts: [string, string][] = [...(o.sinFecha ? ([["no", "Sin nueva fecha"]] as [string, string][]) : []), ["manana", "Mañana"], ["en3", "En 3 días"], ["proxima_semana", "Próxima semana"], ["fecha", "Otra fecha"]];
  const chips = opts.map(([v, l], i) => `<label class="chip"><input type="radio" name="cuando" value="${v}"${i === 0 ? " checked" : ""}> ${l}</label>`).join("");
  return `<div class="chips">${chips}</div>
<label class="campo"><span>Otra fecha</span><input type="date" name="fecha" min="${min}" max="${max}"></label>
<label class="campo"><span>Hora (opcional)</span><input type="time" name="hora" value="${esc(o.hora ?? "")}"></label>`;
}

function siguienteHtml(s: SiguienteVista, error: string | null = null): string {
  const normales = s.opciones.filter((o) => !o.sinInteres);
  const sinInteres = s.opciones.find((o) => o.sinInteres);
  const botones = normales.map((o) => `<button class="btn${o.id === "paso" ? "" : " sec"}" name="opcion" value="${esc(o.id)}">${esc(o.id === "paso" ? `Agendar: ${o.etiqueta}` : o.etiqueta)}</button>`).join("");
  const perdida = sinInteres
    ? `<form method="post" action="${action(s.token)}"><input type="hidden" name="opcion" value="${esc(sinInteres.id)}"><fieldset><legend>${esc(sinInteres.etiqueta)}: ¿por qué?</legend><div class="btns">${s.motivosPerdida
        .map((m) => `<button class="btn sec" name="motivo" value="${esc(m.id)}">${esc(m.etiqueta)}</button>`)
        .join("")}</div></fieldset></form>`
    : "";
  return `<h2 style="font-size:1.1rem;margin:1.25rem 0 .25rem">${esc(s.texto)}</h2>${error ? `<p class="err" role="alert">${esc(error)}</p>` : ""}
<form method="post" action="${action(s.token)}"><div class="btns">${botones}</div></form>${perdida}
<p class="small">Solo agenda el siguiente paso de esta tarea.</p>`;
}

/** La página para cada estado. invalido → 404, vencido → 410; el resto 200. */
export function enlaceResponse(v: EnlaceVista, now: Date = new Date()): Response {
  const page = (title: string, body: string, status = 200) => portalPage(title, body, status, { extraHeaders: { ...ENLACE_HEADERS }, css: CSS });
  switch (v.kind) {
    case "invalido":
      return page("Enlace no válido", `<h1>Este enlace no es válido</h1><p>Revisa que esté completo, o abre tu Agenda para registrar la tarea.</p>${agendaLink()}`, 404);
    case "vencido":
      return page("Enlace vencido", `<h1>Este enlace venció</h1><p>Abre tu Agenda para registrar la tarea.</p><a class="btn" href="${AGENDA}">Abrir mi Agenda</a>`, 410);
    case "resuelta":
      return page("Ya se resolvió", `<h1>Esta tarea ya se resolvió</h1>${v.tarea ? tareaHtml(v.tarea) : ""}<p>Ya estaba registrada o ya no está pendiente: no cambié nada.</p>${agendaLink()}`);
    case "registrado":
      return page("Ya registrado", `<h1>Ya lo registraste</h1>${v.resultado ? `<p class="texto">${esc(v.resultado)}</p>` : ""}<p class="small">El ${esc(formatLimaDateTime(v.at))}. No se registra dos veces.</p>${agendaLink()}`);
    case "agendado":
      return page("Listo", `<p class="ok" aria-hidden="true">✓</p><h1>Listo</h1><p class="texto">${esc(v.texto)}</p>${agendaLink()}`);
    case "listo":
      return page("Listo", `<p class="ok" aria-hidden="true">✓</p><h1>Listo</h1>${tareaHtml(v.tarea)}<p class="texto">${esc(v.texto)}</p>${v.siguiente ? siguienteHtml(v.siguiente) : ""}${agendaLink()}`);
    case "siguiente":
      return page("Siguiente paso", `<h1>Siguiente paso</h1>${tareaHtml(v.tarea)}<p>Registrado: <b>${esc(v.resultado)}</b></p>${siguienteHtml(v.siguiente, v.error)}${agendaLink("No por ahora: abrir mi Agenda")}`);
    case "confirmar": {
      const err = v.error ? `<p class="err" role="alert">${esc(v.error)}</p>` : "";
      const head = `<h1>${esc(ACCION_LABEL[v.accion])}</h1>${tareaHtml(v.tarea)}${err}`;
      let form: string;
      if (v.accion === "no_fui") {
        form = `<form method="post" action="${action(v.token)}"><fieldset><legend>¿Nueva fecha?</legend>${fechaCampos({ sinFecha: true, hora: v.hora, now })}</fieldset>
<fieldset><legend>¿Qué pasó? (un toque registra)</legend><div class="btns">${v.motivosNoFui.map((m) => `<button class="btn sec" name="motivo" value="${esc(m.id)}">${esc(m.etiqueta)}</button>`).join("")}</div></fieldset></form>`;
      } else if (v.accion === "reprogramar") {
        form = `<form method="post" action="${action(v.token)}"><fieldset><legend>Nueva fecha de la visita</legend>${fechaCampos({ sinFecha: false, hora: v.hora, now })}</fieldset><button class="btn">Reprogramar</button></form>`;
      } else {
        form = `<p>Se registrará: <b>${esc(v.registrara)}</b></p><form method="post" action="${action(v.token)}"><button class="btn">Confirmar</button></form>`;
      }
      return page(ACCION_LABEL[v.accion], `${head}${form}<p class="small">Abrir este enlace no cambia nada: solo se registra al tocar el botón.</p>${agendaLink()}`);
    }
  }
}
