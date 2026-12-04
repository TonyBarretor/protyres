"use client";
/**
 * Corrida N — la parte con JavaScript de la pestaña Invitaciones: casillas y "seleccionar todos", textos editables antes de
 * copiar, copiar al portapapeles (con respuesta visible), CCO en grupos, mailto: con la lista corta, Excel/CSV de
 * combinación, WhatsApp uno por uno con el enlace personal y "Marcar como invitados". Mismo componente para la lista
 * "Invitados sin responder" (modo recordatorio: textos cortos, se registra como recordatorio).
 */
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ValueInviteCanal } from "@/lib/portal/store/types";
import { ccoGroups, ccoWarning, fillTemplate, greeting, mailtoHref, MERGE_STEPS, whatsappUrl, type InviteTipo } from "@/lib/portal/survey/valor/invite-texts";
import { markInvitedAction, sendDirectAction, type ActionResult } from "./actions";

export interface ClientContact {
  id: number;
  nombre: string;
  cargo: string | null;
  email: string | null;
  celular: string | null;
  /** "987 654 321" o el teléfono tal cual. */
  telefonoTexto: string | null;
}

export interface ClientRow {
  companyId: number;
  ruc: string;
  razonSocial: string;
  departamento: string | null;
  unidades: number;
  ownerName: string | null;
  ultimaCompra: string;
  estado: string;
  estadoLabel: string;
  /** "invitado el 01/12 por WhatsApp" (o null). */
  detalle: string | null;
  url: string;
  contacts: ClientContact[];
}

export interface InvitacionesClientProps {
  rows: ClientRow[];
  tipo: InviteTipo;
  generalUrl: string;
  subject: string;
  generalTemplate: string;
  personalTemplate: string;
  grupoCco: number;
  avisoCco: number;
  maxMailto: number;
  directSend: boolean;
}

/** Copia al portapapeles; sin API (http en el teléfono), con un textarea temporal. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

function Copy({ text, label, disabled }: { text: string; label: string; disabled?: boolean }) {
  const [state, setState] = useState<"" | "ok" | "error">("");
  return (
    <button
      type="button"
      className="pt-btn pt-btn-sm"
      disabled={disabled}
      onClick={async () => {
        setState((await copyText(text)) ? "ok" : "error");
        setTimeout(() => setState(""), 2200);
      }}
    >
      <span aria-live="polite">{state === "ok" ? "✓ Copiado" : state === "error" ? "No se pudo copiar" : label}</span>
    </button>
  );
}

const ESTADO_CLASS: Record<string, string> = { sin_invitar: "inv-st-none", invitado: "inv-st-inv", abrio: "inv-st-open", parcial: "inv-st-part", respondio: "inv-st-done" };

export function InvitacionesClient(p: InvitacionesClientProps) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [subject, setSubject] = useState(p.subject);
  const [general, setGeneral] = useState(p.generalTemplate);
  const [personal, setPersonal] = useState(p.personalTemplate);
  const [msg, setMsg] = useState<ActionResult | null>(null);
  const [waOpened, setWaOpened] = useState<Set<number>>(() => new Set());
  const [pending, start] = useTransition();
  const rec = p.tipo === "recordatorio";

  const chosen = useMemo(() => p.rows.filter((r) => selected.has(r.companyId)), [p.rows, selected]);
  const emails = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const r of chosen)
      for (const c of r.contacts)
        if (c.email && !seen.has(c.email.toLowerCase())) {
          seen.add(c.email.toLowerCase());
          out.push(c.email);
        }
    return out;
  }, [chosen]);
  const groups = ccoGroups(emails, p.grupoCco);
  const warning = ccoWarning(emails.length, p.avisoCco, p.grupoCco);
  const generalBody = fillTemplate(general, { enlace: p.generalUrl });
  const mailto = mailtoHref(emails, subject, generalBody, p.maxMailto);
  const allOn = p.rows.length > 0 && selected.size === p.rows.length;
  const sinCorreo = chosen.filter((r) => !r.contacts.some((c) => c.email)).length;

  const toggle = (id: number) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const mark = (ids: number[], canal: ValueInviteCanal) =>
    start(async () => {
      const r = await markInvitedAction(ids, canal, p.tipo);
      setMsg(r);
      if (r.ok) router.refresh();
    });

  const direct = () =>
    start(async () => {
      const r = await sendDirectAction([...selected], p.tipo, subject, personal);
      setMsg(r);
      if (r.ok) router.refresh();
    });

  const personalFor = (r: ClientRow, c: ClientContact | null) => fillTemplate(personal, { saludo: greeting(c?.nombre, r.razonSocial), empresa: r.razonSocial, enlace: r.url });
  const markLabel = rec ? "Registrar recordatorio" : "Marcar como invitados";

  return (
    <div className="inv-wrap">
      <div className="inv-bar" role="region" aria-label="Selección">
        <label className="inv-check">
          <input type="checkbox" checked={allOn} onChange={() => setSelected(allOn ? new Set() : new Set(p.rows.map((r) => r.companyId)))} />
          <span>Seleccionar todos ({p.rows.length})</span>
        </label>
        <span className="pt-small" aria-live="polite">
          <strong>{selected.size}</strong> seleccionado{selected.size === 1 ? "" : "s"} · {emails.length} correo{emails.length === 1 ? "" : "s"}
          {sinCorreo ? ` · ${sinCorreo} sin correo` : ""}
        </span>
      </div>
      {msg && (
        <p className={`pt-notice ${msg.ok ? "pt-success" : "pt-error"}`} role={msg.ok ? "status" : "alert"}>
          {msg.ok ? msg.mensaje : msg.error}
        </p>
      )}

      <section className="pt-card inv-card" aria-labelledby="inv-cco">
        <h3 id="inv-cco">1. Un solo correo para todos</h3>
        <p className="pt-small pt-muted">
          Desde su correo: pegue la lista en <b>CCO</b> (así nadie ve los demás correos), y el asunto y el texto con el enlace general (la encuesta le pide el RUC o la razón social).
        </p>
        <label className="pt-field">
          Asunto
          <input className="inv-input" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
        </label>
        <div className="inv-actions">
          <Copy text={subject} label="Copiar asunto" />
        </div>
        {warning && <p className="pt-notice inv-warn">{warning}</p>}
        {groups.length === 0 ? (
          <p className="pt-small pt-muted">Marque clientes con correo para armar la lista.</p>
        ) : (
          <div className="inv-actions">
            {groups.map((g, i) => (
              <Copy key={i} text={g.join(", ")} label={groups.length === 1 ? `Copiar ${g.length} correos para CCO` : `Copiar grupo ${i + 1} (${g.length})`} />
            ))}
          </div>
        )}
        <label className="pt-field">
          Texto (con el enlace general; puede editarlo)
          <textarea className="inv-text" rows={10} value={general} onChange={(e) => setGeneral(e.target.value)} />
        </label>
        <div className="inv-actions">
          <Copy text={generalBody} label="Copiar texto" />
          {mailto ? (
            <a className="pt-btn pt-btn-sm" href={mailto}>
              Abrir en mi correo ({emails.length})
            </a>
          ) : emails.length > p.maxMailto ? (
            <span className="pt-small pt-muted">Abrir en el correo: solo hasta {p.maxMailto} correos; copie la lista.</span>
          ) : null}
          <button type="button" className="pt-btn pt-btn-sm pt-btn-dark" disabled={pending || !selected.size} onClick={() => mark([...selected], "correo_cco")}>
            {markLabel} (correo CCO)
          </button>
        </div>
      </section>

      <section className="pt-card inv-card" aria-labelledby="inv-merge">
        <h3 id="inv-merge">2. Correos personalizados</h3>
        <p className="pt-small pt-muted">Un correo por contacto con su nombre y el enlace personal de su empresa (combinar correspondencia de Word y Outlook).</p>
        <form method="post" action="/portal/encuestas/invitaciones/exportar" className="inv-actions">
          <input type="hidden" name="ids" value={[...selected].join(",")} />
          <button className="pt-btn pt-btn-sm pt-btn-primary" name="formato" value="xlsx" disabled={!selected.size}>
            Descargar Excel
          </button>
          <button className="pt-btn pt-btn-sm" name="formato" value="csv" disabled={!selected.size}>
            Descargar CSV
          </button>
        </form>
        <ol className="inv-steps pt-small">
          {MERGE_STEPS.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <label className="pt-field">
          Texto para la combinación y para WhatsApp ({"{saludo}"}, {"{empresa}"} y {"{enlace}"} se cambian por los de cada cliente)
          <textarea className="inv-text" rows={12} value={personal} onChange={(e) => setPersonal(e.target.value)} />
        </label>
        <div className="inv-actions">
          <Copy text={personal} label="Copiar texto" />
          <button type="button" className="pt-btn pt-btn-sm pt-btn-dark" disabled={pending || !selected.size} onClick={() => mark([...selected], "correo_personal")}>
            {markLabel} (correo personalizado)
          </button>
          {p.directSend && (
            <button type="button" className="pt-btn pt-btn-sm pt-btn-primary" disabled={pending || !selected.size} onClick={direct}>
              Enviar desde el portal ({emails.length})
            </button>
          )}
        </div>
      </section>

      <section aria-labelledby="inv-list">
        <h3 id="inv-list">3. Clientes {rec ? "invitados sin responder" : ""} · WhatsApp uno por uno</h3>
        {p.rows.length === 0 ? (
          <p className="pt-muted">{rec ? "Nadie espera recordatorio todavía." : "No hay clientes con estos filtros."}</p>
        ) : (
          <ul className="inv-list">
            {p.rows.map((r) => {
              const wa = r.contacts.filter((c) => c.celular);
              return (
                <li key={r.companyId} className={`inv-row${selected.has(r.companyId) ? " inv-row-on" : ""}`}>
                  <label className="inv-check inv-row-head">
                    <input type="checkbox" checked={selected.has(r.companyId)} onChange={() => toggle(r.companyId)} aria-label={`Seleccionar ${r.razonSocial}`} />
                    <span className="inv-name">{r.razonSocial}</span>
                  </label>
                  <span className={`inv-st ${ESTADO_CLASS[r.estado] ?? ""}`}>{r.estadoLabel}</span>
                  <div className="inv-meta pt-small pt-muted">
                    RUC {r.ruc} · {r.unidades} unid. · {r.departamento ?? "—"} · última compra {r.ultimaCompra}
                    {r.ownerName ? ` · ${r.ownerName}` : " · sin vendedor"}
                    {r.detalle ? ` · ${r.detalle}` : ""}
                  </div>
                  <div className="inv-contacts pt-small">
                    {r.contacts.length === 0 && <span className="pt-muted">Sin contactos cargados.</span>}
                    {r.contacts.map((c) => (
                      <div key={c.id} className="inv-contact">
                        <span>
                          <b>{c.nombre}</b>
                          {c.cargo ? ` · ${c.cargo}` : ""}
                        </span>
                        {c.email && <span className="inv-mail">{c.email}</span>}
                        {c.telefonoTexto && <span>{c.telefonoTexto}</span>}
                      </div>
                    ))}
                  </div>
                  <div className="inv-actions">
                    {wa.map((c) => (
                      <a
                        key={c.id}
                        className="pt-btn pt-btn-sm inv-wa"
                        href={whatsappUrl(c.celular, personalFor(r, c)) ?? undefined}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setWaOpened((s) => new Set(s).add(r.companyId))}
                      >
                        WhatsApp {wa.length > 1 ? c.nombre.split(" ")[0] : ""}
                      </a>
                    ))}
                    <Copy text={personalFor(r, wa[0] ?? r.contacts[0] ?? null)} label="Copiar mensaje" />
                    {(waOpened.has(r.companyId) || wa.length > 0) && (
                      <button type="button" className={`pt-btn pt-btn-sm${waOpened.has(r.companyId) ? " pt-btn-dark" : ""}`} disabled={pending} onClick={() => mark([r.companyId], "whatsapp")}>
                        {rec ? "Recordatorio enviado" : "Marcar invitado"} por WhatsApp
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
