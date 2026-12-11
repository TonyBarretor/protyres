/**
 * Corrida N, punto 3 — pestaña "Invitaciones" de /portal/encuestas (servidor): filtros (formulario GET que queda en la
 * dirección), avance y cobertura de contactos, la lista "Invitados sin responder" (?lista=recordatorio), los clientes con
 * ventas que no están en el portal (supervisor y admin) e "Importar contactos" (supervisor y admin). Lo interactivo está
 * en InvitacionesClient.
 */
import Link from "next/link";
import { PortalAuthConfigError } from "@/lib/portal/auth/tokens";
import { getPortalStore } from "@/lib/portal/store";
import type { PortalUser } from "@/lib/portal/store/types";
import { fmtFecha } from "@/lib/portal/sales/history";
import { loadValorConfig } from "@/lib/portal/survey/valor/config";
import { formatMobile, inviteTemplate } from "@/lib/portal/survey/valor/invite-texts";
import {
  CANAL_LABEL,
  canImportContacts,
  COMPRA_TRAMOS,
  contactCoverage,
  directSendEnabled,
  ESTADO_LABEL,
  filterInviteRows,
  FLOTA_TRAMOS,
  INVITE_ESTADOS,
  inviteProgress,
  loadInviteData,
  parseInviteFilter,
  type InviteRow,
} from "@/lib/portal/survey/valor/invites";
import { generalSurveyUrl } from "@/lib/portal/survey/valor/tokens";
import { firmaSubject, loadSurveyFirma } from "@/lib/portal/survey/encuestas-config";
import { firmaSigner } from "@/lib/portal/survey/valor/invite-texts";
import { formatLimaShort } from "@/lib/portal/ui/time";
import { canSeeAll } from "@/lib/portal/auth/permissions";
import { TIPO_CLIENTE_LABEL } from "@/lib/portal/centro/tipo-cliente";
import { TIPOS_CLIENTE } from "@/lib/portal/store/types";
import { ImportContacts } from "./ImportContacts";
import { InvitacionesClient, type ClientRow } from "./InvitacionesClient";

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function toClient(r: InviteRow): ClientRow {
  const detalle = r.recordatorioAt
    ? `recordatorio el ${formatLimaShort(r.recordatorioAt)}`
    : r.invitadoAt
      ? `invitado el ${formatLimaShort(r.invitadoAt)}${r.invitadoCanal ? ` por ${CANAL_LABEL[r.invitadoCanal]}` : ""}`
      : null;
  return {
    companyId: r.companyId,
    ruc: r.ruc,
    razonSocial: r.razonSocial,
    departamento: r.departamento,
    unidades: r.unidades,
    ownerName: r.ownerName,
    ultimaCompra: fmtFecha(r.ultimaCompra),
    estado: r.estado,
    estadoLabel: ESTADO_LABEL[r.estado] + (r.completas > 1 ? ` (${r.completas})` : ""),
    detalle,
    url: r.url ?? "",
    contacts: r.contacts.map((c) => ({ id: c.id, nombre: c.nombre, cargo: c.cargo, email: c.email, celular: c.celular, telefonoTexto: formatMobile(c.celular) ?? c.telefono })),
  };
}

function hrefWith(sp: SP, patch: Record<string, string | null>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    const s = one(v);
    if (s) q.set(k, s);
  }
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) q.delete(k);
    else q.set(k, v);
  }
  return `/portal/encuestas?${q.toString()}`;
}

export async function InvitacionesTab({ user, searchParams }: { user: PortalUser; searchParams: SP }) {
  const cfg = loadValorConfig();
  const store = await getPortalStore();
  let data;
  try {
    data = await loadInviteData(store, user, { withLinks: true, cfg });
  } catch (err) {
    if (err instanceof PortalAuthConfigError) return <p className="pt-notice pt-error">No se pueden armar los enlaces de la encuesta: {err.message}</p>;
    throw err;
  }
  const now = new Date();
  const recordatorio = one(searchParams.lista) === "recordatorio";
  const f = parseInviteFilter(searchParams);
  const base = recordatorio ? data.rows.filter((r) => r.recordatorioPendiente) : data.rows;
  const rows = filterInviteRows(base, f, now);
  const prog = inviteProgress(data.rows);
  const cov = contactCoverage(data.rows);
  const all = canSeeAll(user);
  const vendedores = [...new Map(data.rows.filter((r) => r.ownerUserId !== null).map((r) => [r.ownerUserId!, r.ownerName ?? `usuario ${r.ownerUserId}`])).entries()].sort((a, b) =>
    a[1].localeCompare(b[1], "es"),
  );
  const deps = [...new Set(data.rows.map((r) => r.departamento).filter((d): d is string => !!d))].sort((a, b) => a.localeCompare(b, "es"));
  // corrida M: firma de postventa (nunca el vendedor), también en el asunto
  const firma = await loadSurveyFirma(store);
  const signer = firmaSigner(firma);
  const tipo = recordatorio ? "recordatorio" : "invitacion";
  const subject = firmaSubject(firma, recordatorio ? cfg.invitaciones.asuntoRecordatorio : cfg.invitaciones.asunto);
  const hasFilter = !!(f.vendedor || f.flota || f.compra || f.departamento || f.estado || f.q || f.tipo);

  return (
    <div className="pt-stack">
      <div className="pt-kpis">
        <div className="pt-kpi">
          <div className="pt-kpi-label">Clientes reales</div>
          <div className="pt-kpi-value">{prog.clientes}</div>
          <div className="pt-kpi-sub">
            {cov.conContacto} con correo o celular · {cov.sinContacto} sin ninguno
          </div>
        </div>
        <div className="pt-kpi">
          <div className="pt-kpi-label">Invitados</div>
          <div className="pt-kpi-value">{prog.invitados}</div>
          <div className="pt-kpi-sub">{prog.clientes - prog.invitados} sin invitar</div>
        </div>
        <div className="pt-kpi">
          <div className="pt-kpi-label">Abrieron · parciales</div>
          <div className="pt-kpi-value">
            {prog.abrieron} · {prog.parciales}
          </div>
        </div>
        <div className="pt-kpi">
          <div className="pt-kpi-label">Respondieron</div>
          <div className="pt-kpi-value">{prog.respondieron}</div>
          <div className="pt-kpi-sub">{prog.tasa === null ? "—" : `${prog.tasa} % de los invitados`}</div>
        </div>
      </div>
      <p className="pt-small pt-muted">
        {cov.conCorreo} con correo · {cov.conCelular} con celular. {all ? "Todos los clientes con ventas reales." : "Sus clientes con ventas reales."} El estado abrió / parcial / respondió se
        actualiza solo con el enlace personal; las respuestas de prueba no cuentan.
      </p>

      <nav className="inv-lists" aria-label="Listas">
        <Link href={hrefWith(searchParams, { lista: null })} aria-current={!recordatorio ? "page" : undefined}>
          Todos los clientes ({data.rows.length})
        </Link>
        <Link href={hrefWith(searchParams, { lista: "recordatorio" })} aria-current={recordatorio ? "page" : undefined}>
          Invitados sin responder ({prog.recordatoriosPendientes})
        </Link>
      </nav>
      {recordatorio && (
        <p className="pt-small pt-muted">
          Invitados hace {cfg.invitaciones.recordatorioDias} días o más que no respondieron. Un solo recordatorio por cliente: después de registrarlo ya no aparecen aquí.
        </p>
      )}

      <form method="get" action="/portal/encuestas" className="inv-filters" aria-label="Filtros">
        <input type="hidden" name="tab" value="invitaciones" />
        {recordatorio && <input type="hidden" name="lista" value="recordatorio" />}
        {all && (
          <label className="pt-field">
            Vendedor
            <select name="vendedor" defaultValue={f.vendedor ?? ""}>
              <option value="">Todos</option>
              {vendedores.map(([id, n]) => (
                <option key={id} value={String(id)}>
                  {n}
                </option>
              ))}
              <option value="sin">Sin vendedor</option>
            </select>
          </label>
        )}
        <label className="pt-field">
          Flota
          <select name="flota" defaultValue={f.flota ?? ""}>
            <option value="">Todas</option>
            {FLOTA_TRAMOS.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <label className="pt-field">
          Última compra
          <select name="compra" defaultValue={f.compra ?? ""}>
            <option value="">Cualquiera</option>
            {COMPRA_TRAMOS.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <label className="pt-field">
          Departamento
          <select name="dep" defaultValue={f.departamento ?? ""}>
            <option value="">Todos</option>
            {deps.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <label className="pt-field">
          Estado
          <select name="estado" defaultValue={f.estado ?? ""}>
            <option value="">Todos</option>
            {INVITE_ESTADOS.map((e) => (
              <option key={e} value={e}>
                {ESTADO_LABEL[e]}
              </option>
            ))}
          </select>
        </label>
        <label className="pt-field">
          Tipo de cliente
          <select name="tipo" defaultValue={f.tipo ?? ""}>
            <option value="">Todos</option>
            {TIPOS_CLIENTE.map((t) => (
              <option key={t} value={t}>
                {TIPO_CLIENTE_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="pt-field">
          Empresa o RUC
          <input name="q" defaultValue={f.q ?? ""} maxLength={80} />
        </label>
        <div className="inv-actions">
          <button className="pt-btn pt-btn-sm pt-btn-primary">Filtrar</button>
          {hasFilter && (
            <Link className="pt-btn pt-btn-sm" href={hrefWith({ tab: "invitaciones", ...(recordatorio ? { lista: "recordatorio" } : {}) }, {})}>
              Quitar filtros
            </Link>
          )}
        </div>
      </form>

      <InvitacionesClient
        key={`${tipo}:${rows.map((r) => r.companyId).join(",")}`}
        rows={rows.map(toClient)}
        tipo={tipo}
        generalUrl={generalSurveyUrl()}
        subject={subject}
        generalTemplate={inviteTemplate(tipo, signer, { general: true })}
        personalTemplate={inviteTemplate(tipo, signer)}
        grupoCco={cfg.invitaciones.grupoCco}
        avisoCco={cfg.invitaciones.avisoCco}
        maxMailto={cfg.invitaciones.maxMailto}
        directSend={directSendEnabled(cfg)}
      />

      {data.sinEmpresa.length > 0 && (
        <details className="pt-card inv-card">
          <summary>
            <b>Clientes con ventas que no están en el portal ({data.sinEmpresa.length})</b>
          </summary>
          <p className="pt-small pt-muted">
            No tienen enlace personal (es por empresa). Invítelos con el correo único (enlace general: la encuesta les pide el RUC o la razón social) o créelos con «nueva
            empresa» en el bot y aparecerán en la lista.
          </p>
          <ul className="pt-small inv-sin">
            {data.sinEmpresa.slice(0, 200).map((r) => (
              <li key={r.ruc}>
                {r.razonSocial ?? "—"} · RUC {r.ruc} · última compra {fmtFecha(r.ultimaFecha)}
              </li>
            ))}
          </ul>
        </details>
      )}
      {data.otrosDocumentos > 0 && all && (
        <p className="pt-small pt-muted">{data.otrosDocumentos} cliente(s) con DNI u otro documento (sin RUC) no se invitan desde aquí.</p>
      )}

      {canImportContacts(user) && <ImportContacts />}
    </div>
  );
}
