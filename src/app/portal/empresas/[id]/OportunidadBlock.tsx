/**
 * Corrida P — "Oportunidad sugerida" (sale del sondeo con las preguntas clave respondidas): qué ofrecer del stock (los
 * prioritarios de Match Venta primero; las migraciones marcadas), cuánto vale la cuenta al año (estimación, con de dónde
 * sale el precio), el argumento según las respuestas, y los botones Cotizar (texto listo para el bot, como en Match Venta;
 * con el aviso de una línea si falta el decisor o las claves) y Agendar (corrida M: la hoja con Visita ya marcada; la
 * visita queda ligada al primer producto que se ofrece, como antes).
 */
import { botWhatsapp } from "@/lib/portal/auth/access";
import { canSeeAll } from "@/lib/portal/auth/permissions";
import type { Company, PortalUser } from "@/lib/portal/store/types";
import { botTextUrl } from "@/lib/portal/ui/match";
import { fmtInt } from "@/lib/portal/ui/labels";
import { AgendarBoton } from "../../_components/Agendar";
import { CopyButton } from "../../match/client";
import type { CentroFicha } from "./centro-data";
import "./centro.css";

/** Productos a la vista; el resto al tocar. */
const SHOWN = 4;

export function AvisoCotizar({ texto }: { texto: string | null }) {
  if (!texto) return null;
  return (
    <p className="pc-aviso" role="note">
      {texto}
    </p>
  );
}

export function OportunidadBlock({ data, user, company, now = new Date() }: { data: CentroFicha; user: PortalUser; company: Company; now?: Date }) {
  const s = data.sondeo;
  if (!data.visible || !s || s.juego === "oficina") return null;
  const o = data.oportunidad;
  const head = (
    <div className="pt-section-head">
      <h2 id="oportunidad-title" style={{ margin: 0 }}>
        Oportunidad sugerida
      </h2>
      <span className="pt-tag pt-tag-inf">estimación</span>
    </div>
  );
  if (!o) {
    return (
      <section className="pt-card" id="oportunidad" aria-labelledby="oportunidad-title">
        {head}
        <p className="pt-muted" style={{ margin: 0 }}>
          Responde las preguntas clave del sondeo ({s.estado.faltanClave.map((p) => `«${p.texto}»`).join(", ")}) para ver qué ofrecerle y cuánto vale la cuenta.
        </p>
      </section>
    );
  }
  const bot = botWhatsapp();
  const url = o.cotizarTexto ? botTextUrl(bot, o.cotizarTexto) : null;
  const canSchedule = user.rol !== "tecnico" && (company.ownerUserId === null || company.ownerUserId === user.id || canSeeAll(user));
  const refs = o.oferta.map((x) => ({ code: x.code, nombre: x.nombre, medida: x.medida, disponible: x.disponible, etiqueta: x.etiqueta }));
  const item = (x: (typeof o.oferta)[number]) => (
    <li key={x.code}>
      <strong>{x.etiqueta}</strong> <span className="pt-small pt-muted">· {fmtInt(x.disponible)} disponibles</span>
      <div className="pc-chips">
        {x.prioritario && <span className="pt-tag pc-tag-centro">prioritario</span>}
        {x.migracionDesde && <span className="pt-tag pc-tag-sug">migración desde {x.migracionDesde}</span>}
      </div>
    </li>
  );
  return (
    <section className="pt-card" id="oportunidad" aria-labelledby="oportunidad-title">
      {head}
      <h3 className="pc-h3">Qué ofrecer</h3>
      {o.oferta.length === 0 ? (
        <p className="pt-small pt-muted">No hay stock con disponible para {o.medidas.join(", ") || "sus medidas"} (ni migraciones posibles).</p>
      ) : (
        <>
          <ul className="pc-oferta">{o.oferta.slice(0, SHOWN).map(item)}</ul>
          {o.oferta.length > SHOWN && (
            <details className="pc-edit">
              <summary className="pt-small">Ver {o.oferta.length - SHOWN === 1 ? "el otro producto" : `los otros ${o.oferta.length - SHOWN} productos`}</summary>
              <ul className="pc-oferta">{o.oferta.slice(SHOWN).map(item)}</ul>
            </details>
          )}
        </>
      )}
      <h3 className="pc-h3">Cuánto vale la cuenta</h3>
      {o.valor ? (
        <>
          <p className="pc-valor">
            {o.valor.texto} <span className="pt-tag pt-tag-inf">estimado</span>
          </p>
          <p className="pt-small pt-muted" style={{ margin: 0 }}>
            {o.valor.explicacion}
            {o.valor.sinPrecio.length > 0 && ` Sin precio de referencia: ${o.valor.sinPrecio.join(", ")}.`}
          </p>
        </>
      ) : (
        <p className="pt-small pt-muted">Sin estimación: falta cuántas llantas compran al año o no tenemos ventas de esas medidas para tomar un precio de referencia.</p>
      )}
      {o.argumentos.length > 0 && (
        <>
          <h3 className="pc-h3">Argumento sugerido</h3>
          <ul className="pc-args">
            {o.argumentos.map((a) => (
              <li key={a.id} data-arg={a.id}>
                {a.texto.replace(/\*/g, "")}
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="pc-acts" style={{ marginTop: "0.7rem" }}>
        {o.cotizarTexto && (
          <details className="pc-inline">
            <summary className="pt-btn pt-btn-sm pt-btn-primary">Cotizar</summary>
            <div className="pc-panel">
              <AvisoCotizar texto={data.aviso} />
              <p className="pt-small pt-muted" style={{ margin: 0 }}>
                Escríbele esto al bot para cotizar (el precio lo pone el cotizador):
              </p>
              <p className="pc-quote">{o.cotizarTexto}</p>
              <div className="pt-row" style={{ gap: "0.4rem" }}>
                <CopyButton text={o.cotizarTexto} label="Copiar texto" />
                {url && (
                  <a className="pt-btn pt-btn-sm pt-btn-primary" href={url} target="_blank" rel="noopener noreferrer">
                    Abrir el bot
                  </a>
                )}
              </div>
            </div>
          </details>
        )}
        {canSchedule && refs.length > 0 && (
          <AgendarBoton destino={{ companyId: company.id, razonSocial: company.razonSocial, origen: "ficha", productCode: refs[0].code, tipo: "visita" }} className="pt-btn pt-btn-sm" />
        )}
      </div>
    </section>
  );
}
