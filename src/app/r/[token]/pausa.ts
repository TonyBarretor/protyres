/**
 * Corrida T (parte D) — la página del enlace del correo "un proceso en pausa se descarta pronto" (/r/<token>, la misma
 * ruta pública que los enlaces de la Agenda: route.ts prueba primero este tipo de enlace). Abrirla no cambia nada;
 * *Guardar 48 h más* y *Descartar* son formularios (POST). *Continuar* abre el chat del bot con `continuar <ref>` escrito.
 */
import { portalPage } from "@/lib/portal/auth/pages";
import { ENLACE_PATH } from "@/lib/portal/avisos/enlaces";
import { ENLACE_HEADERS } from "@/lib/portal/avisos/resolver-gate";
import type { PausaVista } from "@/lib/portal/bot/pausa-vence";

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

const CSS = [
  ".btn.sec{background:transparent;color:var(--ink);border:1px solid var(--line);font-weight:600;font-size:1rem;margin:0}",
  ".btns{display:grid;gap:.5rem;margin:.75rem 0}.btns .btn{margin:0;text-align:center;text-decoration:none}",
  ".tarea{border-left:4px solid var(--accent);padding:.25rem 0 .25rem .75rem;margin:0 0 1rem}.tarea p{margin:0}",
  ".ok{font-size:2rem;line-height:1;margin:0 0 .5rem;color:#067647}",
  "a.link{display:inline-flex;align-items:center;min-height:44px;color:var(--ink)}",
].join("");

const AGENDA = `<p><a class="link" href="/portal/agenda">Abrir mi Agenda</a></p>`;

function proceso(v: { label: string; missing: string; cuando: string }): string {
  return `<div class="tarea"><p><b>${esc(v.label)}</b></p><p>${esc(v.missing)}</p><p class="small">Se descarta ${esc(v.cuando)} (hora de Lima).</p></div>`;
}

function continuar(v: { chat: string | null; ref: string }): string {
  return v.chat
    ? `<a class="btn" href="${esc(v.chat)}">Continuar en WhatsApp</a>`
    : `<p>Para continuar, escríbele al bot <b>continuar ${esc(v.ref)}</b>.</p>`;
}

export function pausaResponse(v: PausaVista): Response {
  const page = (title: string, body: string, status = 200) => portalPage(title, body, status, { extraHeaders: { ...ENLACE_HEADERS }, css: CSS });
  switch (v.kind) {
    case "vencido":
      return page("Enlace vencido", `<h1>Este enlace venció</h1><p>Lo que estaba en pausa ya se descartó. Escríbele al bot para empezar de nuevo.</p>${AGENDA}`, 410);
    case "no_esta":
      return page("Ya no está en pausa", `<h1>Ya no está en pausa</h1><p>Se retomó, se descartó o venció. No cambié nada.</p>${AGENDA}`);
    case "descartado":
      return page("Descartado", `<p class="ok" aria-hidden="true">✓</p><h1>Descartado</h1><p>${esc(v.texto.replace(/^🗑\s*/, ""))}</p>${AGENDA}`);
    case "prorrogado":
      return page(
        "Guardado 48 h más",
        `<p class="ok" aria-hidden="true">✓</p><h1>${v.yaUsada ? "Ya lo habías guardado" : "Guardado 48 h más"}</h1>${proceso(v)}<p>${v.yaUsada ? "La prórroga se usa una sola vez." : "Es la única prórroga."}</p>
<div class="btns">${continuar(v)}<form method="post" action="${ENLACE_PATH}/${esc(v.token)}"><button class="btn sec" name="opcion" value="descartar">Descartar</button></form></div>${AGENDA}`,
      );
    case "abierto": {
      const guardar = v.prorrogaUsada ? "" : `<button class="btn sec" name="opcion" value="prorrogar">Guardar 48 h más</button>`;
      return page(
        "Quedó a medias",
        `<h1>Quedó a medias en el bot</h1>${proceso(v)}<div class="btns">${continuar(v)}<form method="post" action="${ENLACE_PATH}/${esc(v.token)}"><div class="btns">${guardar}<button class="btn sec" name="opcion" value="descartar">Descartar</button></div></form></div>
<p class="small">${v.prorrogaUsada ? "Ya usaste la prórroga de 48 h. " : ""}Abrir este enlace no cambia nada: solo cuenta al tocar un botón.</p>${AGENDA}`,
      );
    }
  }
}
