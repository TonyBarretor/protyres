/**
 * Corrida O — "Datos del sistema" (supervisor y administrador): una tarjeta por fuente (stock propio, listas de precios,
 * proveedores, ventas, padrones, contactos, perfiles de pedido, clientes con contrato, Match Venta, puntajes, usuarios) con
 * qué es, cuántos registros, fecha de los datos, cuándo y quién la cargó, y un semáforo con texto. Desde aquí se suben el
 * stock en PDF, los proveedores y los contactos (con vista previa); las ventas, en "Subir ventas". Lo que solo se carga en
 * el servidor (padrón del MTC, SUNAT) dice "contacta al administrador".
 */
import Link from "next/link";
import { requireUser } from "@/lib/portal/auth/session";
import { loadPortalConfig } from "@/lib/portal/config";
import { countByEstado, fmtIso, GRUPOS, loadInventory, type FuenteDatos } from "@/lib/portal/datos/inventory";
import { getPortalStore } from "@/lib/portal/store";
import { requestStore } from "@/lib/portal/store/request-memo";
import { fmtInt } from "@/lib/portal/ui/labels";
import { canSeeData } from "@/lib/portal/ui/permissions";
import { formatLimaShort, formatLimaTime } from "@/lib/portal/ui/time";
import { loadSettings } from "@/lib/settings";
import { getStore } from "@/lib/store";
import { correoStatus, type CorreoStatus } from "@/lib/portal/survey/correo-status";
import { loadEncuestasConfig, loadSurveyFirma } from "@/lib/portal/survey/encuestas-config";
import { Flash } from "../_components/bits";
import { sendTestNoticeAction } from "./correo-actions";
import { usuariosSinCorreo } from "@/lib/portal/avisos/correos/comun";
import type { PortalUser } from "@/lib/portal/store/types";
import { UploadData } from "./UploadData";
import { cargarNoEntendidos } from "@/lib/portal/bot/interprete/aprender";
import { NoEntendidosCard } from "./NoEntendidos";
import "./datos.css";

export const metadata = { title: "Datos del sistema · Portal 360 Tyres" };
export const dynamic = "force-dynamic";

const SERVER_NOTE = "Se carga en el servidor: si hace falta actualizarlo, contacta al administrador.";

function cargado(f: FuenteDatos): string {
  if (!f.cargadoAt) return f.cargadoPor ? f.cargadoPor : "desconocido";
  const when = `${formatLimaShort(f.cargadoAt)} ${formatLimaTime(f.cargadoAt)}`;
  return `${when} · ${f.cargadoPor ?? "quién: desconocido"}`;
}

function Accion({ f }: { f: FuenteDatos }) {
  if (f.subida === "ventas")
    return (
      <Link className="dt-link" href="/portal/ventas">
        Subir el reporte de ventas →
      </Link>
    );
  if (f.subida === "stock")
    return (
      <a className="dt-link" href="#subir-stock">
        Subir el PDF de stock ↓
      </a>
    );
  if (f.subida === "proveedores")
    return (
      <a className="dt-link" href="#subir-proveedores">
        Subir la lista de proveedores ↓
      </a>
    );
  if (f.subida === "contactos")
    return (
      <a className="dt-link" href="#subir-contactos">
        Subir contactos ↓
      </a>
    );
  return null;
}

function Card({ f }: { f: FuenteDatos }) {
  return (
    <article className="pt-card dt-card" data-estado={f.estado} aria-labelledby={`dt-${f.id}`}>
      <div className="dt-head">
        <h3 id={`dt-${f.id}`}>{f.nombre}</h3>
        <span className="dt-badge" data-estado={f.estado}>
          {f.estadoTexto}
        </span>
      </div>
      <p className="dt-que">{f.que}</p>
      <p className="dt-detalle">{f.detalle}</p>
      <dl className="dt-meta">
        {f.fecha && (
          <>
            <dt>Fecha</dt>
            <dd>
              {fmtIso(f.fecha)} ({f.fechaEtiqueta}){f.dias !== null && f.dias > 0 ? ` · hace ${fmtInt(f.dias)} ${f.dias === 1 ? "día" : "días"}` : ""}
            </dd>
          </>
        )}
        <dt>Cargado</dt>
        <dd>{cargado(f)}</dd>
        {f.archivo && (
          <>
            <dt>Archivo</dt>
            <dd>{f.archivo}</dd>
          </>
        )}
        {f.umbral !== null && (
          <>
            <dt>Al día</dt>
            <dd>hasta {fmtInt(f.umbral)} días</dd>
          </>
        )}
      </dl>
      {f.nota && <p className={`dt-nota${/siguen contando|más viejo/.test(f.nota) ? " dt-nota-warn" : ""}`}>{f.nota}</p>}
      {f.soloAdministrador && !f.nota && <p className="dt-nota">{SERVER_NOTE}</p>}
      <Accion f={f} />
    </article>
  );
}

/**
 * Corrida M: tarjeta "Correo" en lenguaje llano (envío activo, desde qué dirección, si está desviado a una dirección de
 * prueba, quién recibe los avisos de encuesta y a dónde responde el cliente) y, para el administrador, "Enviar aviso de
 * prueba".
 */
function CorreoCard({ c, admin }: { c: CorreoStatus; admin: boolean }) {
  return (
    <article className="pt-card dt-card" id="correo" data-estado={c.estado} aria-labelledby="dt-correo">
      <div className="dt-head">
        <h3 id="dt-correo">Correo</h3>
        <span className="dt-badge" data-estado={c.estado}>
          {c.estadoTexto}
        </span>
      </div>
      <p className="dt-que">Cotizaciones, invitaciones de calendario, encuestas y avisos de encuesta.</p>
      <ul className="dt-detalle" style={{ paddingLeft: "1.1rem", margin: "0.3rem 0" }}>
        {c.lineas.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      {admin && (
        <form action={sendTestNoticeAction}>
          <button className="pt-btn" style={{ minHeight: 44 }} type="submit">
            Enviar aviso de prueba
          </button>
          <p className="dt-nota">Manda un correo y un WhatsApp de ejemplo (empresa de prueba) a los destinatarios de los avisos.</p>
        </form>
      )}
    </article>
  );
}

/**
 * Corrida S: los recordatorios de la Agenda salen a users.email. Quién (activo) no tiene correo: no recibe "Tu día", el
 * cierre ni el semanal; le sigue llegando el resumen por WhatsApp.
 */
function SinCorreoCard({ users }: { users: Pick<PortalUser, "id" | "nombre" | "rol">[] }) {
  const estado = users.length ? "desactualizado" : "al_dia";
  return (
    <article className="pt-card dt-card" id="sin-correo" data-estado={estado} aria-labelledby="dt-sin-correo">
      <div className="dt-head">
        <h3 id="dt-sin-correo">Recordatorios por correo</h3>
        <span className="dt-badge" data-estado={estado}>
          {users.length ? `${users.length} sin correo` : "Todos con correo"}
        </span>
      </div>
      <p className="dt-que">«Tu día», «¿Cómo te fue hoy?» y el semanal llegan al correo de cada usuario. Cada uno los ajusta en Avisos.</p>
      {users.length > 0 ? (
        <>
          <ul className="dt-detalle" style={{ paddingLeft: "1.1rem", margin: "0.3rem 0" }}>
            {users.map((u) => (
              <li key={u.id}>
                {u.nombre} <span className="pt-muted">({u.rol})</span>
              </li>
            ))}
          </ul>
          <p className="dt-nota">Sin correo no les llegan los recordatorios; les sigue llegando el resumen por WhatsApp.</p>
        </>
      ) : (
        <p className="dt-nota">Todos los usuarios activos tienen correo.</p>
      )}
    </article>
  );
}

export default async function DatosPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  const user = await requireUser();
  if (!canSeeData(user)) {
    return (
      <div className="pt-stack">
        <div className="pt-page-head">
          <h1>Datos del sistema</h1>
        </div>
        <p className="pt-notice" role="alert">
          Esta página es para el supervisor y el administrador. Si ves algo raro en el stock o en los precios, avísales.
        </p>
      </div>
    );
  }
  const cfg = loadPortalConfig();
  const now = new Date();
  // corrida S: a la vez, quién no tiene correo (no recibe los correos de la Agenda)
  // corrida T: store con lecturas compartidas en la petición (los usuarios se leían dos veces: inventario y sin correo) y
  // lo que el bot no entendió (solo el administrador) a la vez, no después
  const ps = await requestStore();
  const admin = user.activo && user.rol === "admin";
  const [list, sinCorreo, noEntendidos] = await Promise.all([
    loadInventory(await getStore(), ps, { customers: loadSettings().customers, umbrales: cfg.datos.umbralesDias, mtcCut: cfg.import.currentCut, now }),
    usuariosSinCorreo(ps).catch(() => null),
    admin ? cargarNoEntendidos(ps, { now }).catch(() => null) : Promise.resolve(null),
  ]);
  const c = countByEstado(list);
  const sp = (await searchParams) ?? {};
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const correo = correoStatus(process.env, loadEncuestasConfig(), await loadSurveyFirma(await getPortalStore()));

  return (
    <div className="pt-stack">
      <div className="pt-page-head" style={{ marginBottom: 0 }}>
        <h1>Datos del sistema</h1>
        <span className="pt-muted pt-small">Al {formatLimaShort(now)}</span>
      </div>
      <Flash aviso={one(sp.aviso)} error={one(sp.error)} />
      <div className="dt-summary" aria-label="Resumen">
        <span className="dt-badge" data-estado="al_dia">
          {c.al_dia} al día
        </span>
        {c.desactualizado > 0 && (
          <span className="dt-badge" data-estado="desactualizado">
            {c.desactualizado} desactualizada{c.desactualizado === 1 ? "" : "s"}
          </span>
        )}
        {c.falta > 0 && (
          <span className="dt-badge" data-estado="falta">
            {c.falta} por cargar
          </span>
        )}
        {c.uso > 0 && (
          <span className="dt-badge" data-estado="uso">
            {c.uso} se llenan con el uso
          </span>
        )}
      </div>

      <section className="dt-group" aria-label="Correo">
        <h2>Correo y avisos</h2>
        <div className="dt-grid">
          <CorreoCard c={correo} admin={admin} />
          {sinCorreo && <SinCorreoCard users={sinCorreo} />}
        </div>
      </section>

      {noEntendidos && (
        <section className="dt-group" aria-label="Bot">
          <h2>Bot</h2>
          <NoEntendidosCard data={noEntendidos} />
        </section>
      )}

      {GRUPOS.map((g) => {
        const items = list.filter((f) => f.grupo === g);
        if (!items.length) return null;
        return (
          <section key={g} className="dt-group" aria-label={g}>
            <h2>{g}</h2>
            <div className="dt-grid">
              {items.map((f) => (
                <Card key={f.id} f={f} />
              ))}
            </div>
          </section>
        );
      })}

      <UploadData
        kind="stock"
        id="subir-stock"
        title="Subir stock propio (PDF)"
        help="El reporte de stock de Odoo en PDF, el mismo que se le envía al bot. Se guarda igual que por WhatsApp: reemplaza lo cargado de ese mismo archivo y recalcula Match Venta."
      />
      <UploadData
        kind="proveedores"
        id="subir-proveedores"
        title="Subir lista de proveedores (Excel)"
        help="Excel de contactos de proveedores (empresa, contacto, teléfono, correo y marcas). Actualiza por nombre y conserva las condiciones de pago y entrega recordadas."
      />
      <UploadData
        kind="contactos"
        id="subir-contactos"
        title="Subir contactos de clientes (Excel o CSV)"
        help="Columnas de RUC (o razón social), nombre, cargo, correo y celular; los nombres de las columnas pueden variar. No borra contactos: completa los que ya están."
      />
      <section className="pt-card">
        <h2 style={{ marginTop: 0 }}>Ventas</h2>
        <p className="pt-small" style={{ margin: 0 }}>
          El reporte de ventas de Odoo se sube en <Link href="/portal/ventas">Subir ventas</Link>, con su vista previa.
        </p>
      </section>
    </div>
  );
}
