/**
 * Corrida P — /portal/sondeo/preguntas: el supervisor y el administrador editan las preguntas del sondeo sin tocar código
 * (agregar, editar, subir/bajar, desactivar/activar, marcar clave) para los tres juegos: el sondeo principal (flotas), el
 * de revendedores y el guion para la oficina. Vendedor y técnico: 404 (y cada acción lo vuelve a verificar).
 * Desactivar no borra respuestas: la ficha las muestra aparte.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/portal/auth/session";
import { canEditPreguntas } from "@/lib/portal/centro/permisos";
import { ensureSondeoPreguntas } from "@/lib/portal/sondeo/estado";
import { getPortalStore } from "@/lib/portal/store";
import { JUEGOS_SONDEO, TIPOS_PREGUNTA, type SondeoJuego, type SondeoPregunta } from "@/lib/portal/store/types";
import { JUEGO_LABEL, TIPO_PREGUNTA_LABEL } from "@/lib/portal/ui/centro";
import { Flash } from "../../_components/bits";
import { activarPreguntaAction, clavePreguntaAction, crearPreguntaAction, editarPreguntaAction, moverPreguntaAction } from "./actions";
import "../../empresas/[id]/centro.css";

export const metadata = { title: "Preguntas del sondeo · Portal 360 Tyres" };

const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const AYUDA_JUEGO: Record<SondeoJuego, string> = {
  principal: "Lo que el vendedor pregunta a las flotas (y sin clasificar). Las clave definen la oportunidad sugerida.",
  revendedor: "Juego corto para revendedores de llantas: qué marcas mueven, cuánto y dónde.",
  oficina: "Lo que se pregunta en recepción cuando aún no se sabe dónde están las unidades ni quién decide.",
};

function PreguntaFields({ p, juego }: { p?: SondeoPregunta; juego: SondeoJuego }) {
  return (
    <div className="pt-stack" style={{ gap: "0.5rem" }}>
      <input type="hidden" name="juego" value={p?.juego ?? juego} />
      <label className="pt-field">
        Pregunta *
        <input type="text" name="texto" required maxLength={200} defaultValue={p?.texto ?? ""} />
      </label>
      <label className="pt-field">
        Ayuda para el vendedor (opcional)
        <input type="text" name="ayuda" maxLength={300} defaultValue={p?.ayuda ?? ""} />
      </label>
      <div className="pt-form-grid">
        <label className="pt-field">
          Tipo de respuesta
          <select name="tipo" defaultValue={p?.tipo ?? "texto"}>
            {TIPOS_PREGUNTA.map((t) => (
              <option key={t} value={t}>
                {TIPO_PREGUNTA_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="pt-field">
          Unidad (si es número)
          <input type="text" name="unidad" maxLength={40} defaultValue={p?.unidad ?? ""} placeholder="llantas al año" />
        </label>
      </div>
      <label className="pt-field">
        Opciones (si es una o varias opciones; una por línea)
        <textarea name="opciones" rows={3} maxLength={1600} defaultValue={p?.opciones.join("\n") ?? ""} />
      </label>
      <label className="pt-field">
        Pregunta de seguimiento (opcional, p. ej. «¿Cada cuánto?»)
        <input type="text" name="detalle" maxLength={200} defaultValue={p?.detalle ?? ""} />
      </label>
      <label className="pc-check">
        <input type="checkbox" name="esClave" value="1" defaultChecked={p?.esClave ?? false} /> Es clave (sin ella no hay oportunidad sugerida)
      </label>
    </div>
  );
}

export default async function PreguntasPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  if (!canEditPreguntas(user)) notFound();
  const sp = await searchParams;
  const juegoRaw = str(sp.juego);
  const juego: SondeoJuego = (JUEGOS_SONDEO as readonly string[]).includes(juegoRaw ?? "") ? (juegoRaw as SondeoJuego) : "principal";
  const store = await getPortalStore();
  const [todas, respuestas] = await Promise.all([ensureSondeoPreguntas(store), store.listSondeoRespuestasFor()]);
  const preguntas = todas.filter((p) => p.juego === juego);
  const nResp = new Map<number, number>();
  for (const r of respuestas) nResp.set(r.preguntaId, (nResp.get(r.preguntaId) ?? 0) + 1);

  return (
    <div className="pt-stack pc-preguntas">
      <div>
        <h1>Preguntas del sondeo</h1>
        <p className="pt-muted pt-small" style={{ margin: 0 }}>
          Cambia lo que los vendedores preguntan. Desactivar una pregunta no borra las respuestas que ya se dieron.
        </p>
      </div>
      <Flash aviso={str(sp.aviso)} error={str(sp.error)} />
      <nav className="pc-tabs" aria-label="Juegos de preguntas">
        {JUEGOS_SONDEO.map((j) => (
          <Link key={j} href={`?juego=${j}`} aria-current={j === juego ? "page" : undefined} className="pt-btn pt-btn-sm">
            {JUEGO_LABEL[j]}
          </Link>
        ))}
      </nav>
      <section className="pt-card" aria-labelledby="juego-title">
        <div className="pt-section-head">
          <h2 id="juego-title" style={{ margin: 0 }}>
            {JUEGO_LABEL[juego]}
          </h2>
          <span className="pt-muted pt-small">
            {preguntas.filter((p) => p.activa).length} activas · {preguntas.filter((p) => p.activa && p.esClave).length} clave
          </span>
        </div>
        <p className="pt-small pt-muted" style={{ marginTop: 0 }}>
          {AYUDA_JUEGO[juego]}
        </p>
        {preguntas.length === 0 ? (
          <p className="pt-muted">Aún no hay preguntas en este juego.</p>
        ) : (
          <ol className="pc-qlist">
            {preguntas.map((p, i) => (
              <li key={p.id} id={`q-${p.id}`} className={p.activa ? undefined : "pc-inactiva"}>
                <div className="pc-qhead">
                  <strong>{p.texto}</strong>
                  <span className="pc-tags">
                    <span className="pt-tag pt-tag-mtc">{TIPO_PREGUNTA_LABEL[p.tipo]}</span>
                    {p.esClave && <span className="pt-tag pc-tag-clave">clave</span>}
                    {!p.activa && <span className="pt-tag pc-tag-off">desactivada</span>}
                  </span>
                </div>
                <div className="pt-small pt-muted">
                  {[p.ayuda, p.opciones.length ? `Opciones: ${p.opciones.join(", ")}` : null, p.unidad ? `Unidad: ${p.unidad}` : null, p.detalle ? `Seguimiento: ${p.detalle}` : null]
                    .filter(Boolean)
                    .join(" · ")}
                  {(nResp.get(p.id) ?? 0) > 0 && ` · ${nResp.get(p.id)} ${nResp.get(p.id) === 1 ? "empresa respondió" : "empresas respondieron"}`}
                </div>
                <div className="pc-acts">
                  <form action={moverPreguntaAction}>
                    <input type="hidden" name="preguntaId" value={p.id} />
                    <input type="hidden" name="dir" value="arriba" />
                    <button type="submit" className="pt-btn pt-btn-sm" disabled={i === 0} aria-label={`Subir «${p.texto}»`}>
                      ↑ Subir
                    </button>
                  </form>
                  <form action={moverPreguntaAction}>
                    <input type="hidden" name="preguntaId" value={p.id} />
                    <input type="hidden" name="dir" value="abajo" />
                    <button type="submit" className="pt-btn pt-btn-sm" disabled={i === preguntas.length - 1} aria-label={`Bajar «${p.texto}»`}>
                      ↓ Bajar
                    </button>
                  </form>
                  <form action={clavePreguntaAction}>
                    <input type="hidden" name="preguntaId" value={p.id} />
                    <input type="hidden" name="on" value={p.esClave ? "0" : "1"} />
                    <button type="submit" className="pt-btn pt-btn-sm">
                      {p.esClave ? "Quitar clave" : "Marcar clave"}
                    </button>
                  </form>
                  <form action={activarPreguntaAction}>
                    <input type="hidden" name="preguntaId" value={p.id} />
                    <input type="hidden" name="on" value={p.activa ? "0" : "1"} />
                    <button type="submit" className={`pt-btn pt-btn-sm${p.activa ? " pt-btn-danger" : ""}`}>
                      {p.activa ? "Desactivar" : "Activar"}
                    </button>
                  </form>
                </div>
                <details className="pc-edit">
                  <summary className="pt-small">Editar</summary>
                  <form action={editarPreguntaAction} className="pt-stack" style={{ gap: "0.5rem", marginTop: "0.5rem" }}>
                    <input type="hidden" name="preguntaId" value={p.id} />
                    <PreguntaFields p={p} juego={juego} />
                    <div className="pt-row">
                      <button type="submit" className="pt-btn pt-btn-sm pt-btn-dark">
                        Guardar
                      </button>
                    </div>
                  </form>
                </details>
              </li>
            ))}
          </ol>
        )}
      </section>
      <section className="pt-card" id="nueva" aria-labelledby="nueva-title">
        <h2 id="nueva-title">Agregar pregunta a «{JUEGO_LABEL[juego]}»</h2>
        <form action={crearPreguntaAction} className="pt-stack" style={{ gap: "0.5rem" }}>
          <PreguntaFields juego={juego} />
          <div className="pt-row">
            <button type="submit" className="pt-btn pt-btn-primary">
              Agregar pregunta
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
