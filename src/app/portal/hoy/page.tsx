/**
 * Hoy: próximas acciones del usuario (vencidas, de hoy, de los próximos 7 días y sin fecha), sus citas de hoy y los
 * próximos 7 días, en hora de Lima, y lo que dejó en pausa en el bot de WhatsApp (corrida D: se retoma desde el bot).
 * Corrida G: "Tus 20 mejores flotas para trabajar" (bestFleets) para quien puede asignarse empresas (no el técnico).
 * Corrida K: la línea "Tienes 636 llantas prioritarias: N empresas sin contactar hacen match" lleva a Match Venta; las
 * visitas agendadas desde Match Venta salen en Citas con su motivo (notas de la cita).
 * Corrida P: "Te falta para avanzar" (empresas del vendedor ordenadas por lo que les falta: centro de compra, decisor,
 * claves del sondeo; cada una con su siguiente acción), el avance del paso 1 en acciones y citas, y el guion para la
 * oficina en la cita de una empresa "Sin ubicar". Una consulta del resumen del paso 1 para toda la página.
 * Corrida R: lo del vendedor (acciones, citas, pausas, sus empresas en una consulta) es el contenido principal, en 3
 * consultas en serie después de la sesión; la línea de Match, "Te falta para avanzar" y las mejores flotas llegan después
 * (Suspense), cada una por su lado.
 */
import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/lib/portal/auth/session";
import { loadPortalConfig } from "@/lib/portal/config";
import { bestFleets, groupForToday } from "@/lib/portal/scoring/best";
import { stageLabel } from "@/lib/portal/stages";
import { requestStore } from "@/lib/portal/store/request-memo";
import type { Company, PortalStore, PortalUser } from "@/lib/portal/store/types";
import { pausedOf } from "@/lib/portal/bot/state";
import { todayMatchLine } from "@/lib/portal/match";
import { canUseMatch } from "@/lib/portal/ui/match";
import { canAssignSelf } from "@/lib/portal/ui/permissions";
import { appointmentWindow, pausedForToday, selectToday } from "@/lib/portal/ui/today";
import { formatLimaDateTime, formatLimaDay, formatLimaTime } from "@/lib/portal/ui/time";
import { Flash } from "../_components/bits";
import { BestFleets } from "./BestFleets";
import { SkCard } from "../_components/EsqueletoVendedor";
import { avancesPorEmpresa } from "@/lib/portal/centro/avance";
import { faltaTexto, guionOficina, teFaltaParaAvanzar, type TeFalta } from "@/lib/portal/ui/avanzar";
import { AvanceTag } from "../match/tags";
import "../match/match.css";

export const metadata = { title: "Hoy · Portal 360 Tyres" };

const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Corrida R: la línea de Match Venta llega después (lee los resultados de Match). */
async function MatchLine({ store, user }: { store: PortalStore; user: PortalUser }) {
  const matchLine = canUseMatch(user) ? await todayMatchLine(store, user).catch(() => null) : null;
  if (!matchLine) return null;
  return (
    <Link className="pt-card mv-today" href="/portal/match">
      <span>{matchLine.text}</span>
      <b>Ver Match Venta →</b>
    </Link>
  );
}

/** Corrida R: "Te falta para avanzar" llega después (recorre la cartera entera del vendedor). */
async function TeFaltaBlock({ store, user }: { store: PortalStore; user: PortalUser }) {
  const falta = await teFaltaParaAvanzar(store, user).catch((): TeFalta | null => null);
  if (!falta || falta.total === 0) return null;
  return (
    <section className="pt-card" aria-labelledby="falta-title">
      <h2 id="falta-title">Te falta para avanzar</h2>
      <p className="pt-small pt-muted" style={{ marginTop: 0 }}>
        Tus empresas que aún no tienen el centro de compra, el decisor o las preguntas clave del sondeo
        {falta.total > falta.items.length ? ` (las primeras ${falta.items.length} de ${falta.total})` : ""}.
      </p>
      <ul className="pt-list">
        {falta.items.map((it) => (
          <li key={it.companyId}>
            <Link className="pt-company-link" href={`/portal/empresas/${it.companyId}`}>
              {it.razonSocial}
            </Link>{" "}
            <AvanceTag avance={it.avance} />
            <div className="pt-small pt-muted">{faltaTexto(it)}</div>
            <div className="pt-small">
              →{" "}
              <Link className="mv-link" href={it.siguiente.href}>
                {it.siguiente.texto}
              </Link>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Corrida R: "Tus 20 mejores flotas" llega después (ordena las 5 mil empresas por puntaje). */
async function BestBlock({ store, user, now }: { store: PortalStore; user: PortalUser; now: Date }) {
  const scoring = loadPortalConfig().scoring;
  const best = await bestFleets(store, user, scoring, { now, limit: scoring.mejores.hoy });
  return <BestFleets size={scoring.mejores.hoy} dias={scoring.mejores.sinActividadDias} {...groupForToday(best.rows)} />;
}

export default async function HoyPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  // corrida R: una lectura repetida (empresas, resumen del paso 1, preguntas) sale una sola vez en la petición
  const store = await requestStore();
  const sp = await searchParams;
  const now = new Date();
  const { from, to } = appointmentWindow(now);
  // el técnico no se asigna empresas: sin bloque de mejores flotas
  const showBest = canAssignSelf(user, { ownerUserId: null });
  // corrida R: lo del vendedor (acciones, citas, pausas del bot) en una ronda; Match, "te falta" y mejores flotas llegan
  // después, cada uno en su Suspense
  const [opps, appointments, conv] = await Promise.all([
    store.listOpportunities({ ownerId: user.id, open: true }),
    store.listAppointments({ userId: user.id, from, to }),
    user.whatsapp ? store.getPortalConversation(user.whatsapp).catch(() => null) : null,
  ]);
  const today = selectToday(opps, appointments, now);
  const paused = user.whatsapp ? pausedForToday(pausedOf(conv), now) : [];
  const ids = [
    ...new Set([
      ...today.acciones.map((a) => a.opportunity.companyId),
      ...today.proximas.map((o) => o.companyId),
      ...today.sinFecha.map((o) => o.companyId),
      ...today.citas.flatMap((d) => d.citas.map((c) => c.companyId)),
      ...paused.flatMap((p) => (p.companyId !== null ? [p.companyId] : [])),
    ]),
  ];
  const companies = new Map<number, Company>();
  // corrida R: las empresas en una consulta (antes una por empresa)
  const [list, resumen] = await Promise.all([ids.length ? store.getCompaniesByIds(ids) : Promise.resolve([] as Company[]), ids.length ? store.centroResumen(ids).catch(() => []) : Promise.resolve([])]);
  for (const c of list) companies.set(c.id, c);
  const avance = avancesPorEmpresa(ids, resumen);
  const guion = await guionOficina(store, today.citas.flatMap((d) => d.citas), avance).catch(() => ({ porEmpresa: new Set<number>(), preguntas: [] }));
  const name = (id: number) => companies.get(id)?.razonSocial ?? `Empresa #${id}`;

  return (
    <div className="pt-stack">
      <div className="pt-page-head" style={{ marginBottom: 0 }}>
        <h1>Hoy</h1>
        <span className="pt-muted pt-small" style={{ textTransform: "capitalize" }}>
          {formatLimaDay(now)}
        </span>
      </div>
      <Flash aviso={str(sp.aviso)} error={str(sp.error)} />
      <Suspense fallback={null}>
        <MatchLine store={store} user={user} />
      </Suspense>

      <div className="pt-today">
        <section className="pt-card" aria-labelledby="acciones-title">
          <h2 id="acciones-title">Próximas acciones</h2>
          {today.acciones.length === 0 ? (
            <p className="pt-muted">Nada pendiente para hoy. Las próximas acciones se fijan en la ficha de cada empresa (o desde el bot).</p>
          ) : (
            <ul className="pt-list">
              {today.acciones.map(({ opportunity: o, vencida }) => (
                <li key={o.id}>
                  <Link className="pt-company-link" href={`/portal/empresas/${o.companyId}`}>
                    {name(o.companyId)}
                  </Link>{" "}
                  <AvanceTag avance={avance.get(o.companyId)} />
                  <div>{o.proximaAccion || "(sin descripción)"}</div>
                  <div className="pt-small">
                    <span className={vencida ? "pt-overdue" : "pt-muted"}>
                      {vencida ? "Vencida · " : ""}
                      {formatLimaDateTime(o.proximaAccionAt!)}
                    </span>
                    <span className="pt-muted"> · {stageLabel(o.etapa)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <h3 id="proximas-title" style={{ marginTop: "1rem" }}>
            Próximos 7 días
          </h3>
          {today.proximas.length === 0 ? (
            <p className="pt-muted pt-small">Nada agendado para los próximos días.</p>
          ) : (
            <ul className="pt-list" aria-labelledby="proximas-title">
              {today.proximas.map((o) => (
                <li key={o.id}>
                  <Link className="pt-company-link" href={`/portal/empresas/${o.companyId}`}>
                    {name(o.companyId)}
                  </Link>
                  <div>{o.proximaAccion || "(sin descripción)"}</div>
                  <div className="pt-small pt-muted">
                    {formatLimaDateTime(o.proximaAccionAt!)} · {stageLabel(o.etapa)}
                  </div>
                </li>
              ))}
            </ul>
          )}

          {today.sinFecha.length > 0 && (
            <>
              <h3 id="sinfecha-title" style={{ marginTop: "1rem" }}>
                Sin fecha
              </h3>
              <p className="pt-muted pt-small">Ponles fecha en la ficha para que aparezcan a tiempo.</p>
              <ul className="pt-list" aria-labelledby="sinfecha-title">
                {today.sinFecha.map((o) => (
                  <li key={o.id}>
                    <Link className="pt-company-link" href={`/portal/empresas/${o.companyId}`}>
                      {name(o.companyId)}
                    </Link>
                    <div>{o.proximaAccion}</div>
                    <div className="pt-small pt-muted">{stageLabel(o.etapa)}</div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        {paused.length > 0 && (
          <section className="pt-card" aria-labelledby="pausa-title">
            <h2 id="pausa-title">En pausa en el bot</h2>
            <p className="pt-muted pt-small">Lo dejaste a medias en WhatsApp. Retómalo con <strong>continuar</strong> o descártalo con <strong>descartar</strong> en el bot; vence a las 48 horas.</p>
            <ul className="pt-list">
              {paused.map((p) => (
                <li key={p.ref}>
                  {p.companyId !== null ? (
                    <Link className="pt-company-link" href={`/portal/empresas/${p.companyId}`}>
                      {name(p.companyId)}
                    </Link>
                  ) : null}
                  <div>
                    {p.label} ({p.missing})
                  </div>
                  <div className="pt-small">
                    <span className={p.vencido ? "pt-overdue" : "pt-muted"}>
                      {p.vencido ? "Venció · " : "Vence "}
                      {formatLimaDateTime(p.until)}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="pt-card" aria-labelledby="citas-title">
          <h2 id="citas-title">Citas (hoy y próximos 7 días)</h2>
          {today.citas.length === 0 ? (
            <p className="pt-muted">Sin citas agendadas.</p>
          ) : (
            <div className="pt-stack" style={{ gap: "0.8rem" }}>
              {today.citas.map((d) => (
                <div key={d.day}>
                  <h3 style={{ textTransform: "capitalize" }}>
                    {d.esHoy ? "Hoy · " : ""}
                    {formatLimaDay(d.citas[0].startsAt)}
                  </h3>
                  <ul className="pt-list">
                    {d.citas.map((c) => (
                      <li key={c.id}>
                        <strong className="pt-mono">{formatLimaTime(c.startsAt)}</strong>{" "}
                        <Link className="pt-company-link" href={`/portal/empresas/${c.companyId}`}>
                          {name(c.companyId)}
                        </Link>{" "}
                        <AvanceTag avance={avance.get(c.companyId)} />
                        <div className="pt-small pt-muted">
                          {c.lugar ?? "Lugar por confirmar"}
                          {c.conTecnico && " · con técnico"}
                          {c.estado !== "programada" && ` · ${c.estado}`}
                        </div>
                        {c.notas && <div className="pt-small">{c.notas}</div>}
                        {c.estado === "programada" && guion.porEmpresa.has(c.companyId) && (
                          <div className="pv-guion">
                            <strong>Aún no sabes dónde están sus unidades.</strong> Pregunta en recepción:
                            <ol>
                              {guion.preguntas.map((q) => (
                                <li key={q.id}>{q.texto}</li>
                              ))}
                            </ol>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* corrida P: solo quien trabaja cartera (el técnico no es dueño de empresas) */}
      {showBest && (
        <Suspense fallback={null}>
          <TeFaltaBlock store={store} user={user} />
        </Suspense>
      )}

      {showBest && (
        <Suspense fallback={<SkCard title="Tus mejores flotas para trabajar" lines={3} />}>
          <BestBlock store={store} user={user} now={now} />
        </Suspense>
      )}
    </div>
  );
}
