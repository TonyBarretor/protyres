/**
 * Corrida M, puntos 4, 7 y 10 — Agenda: la lista de tareas del vendedor y lo primero que ve al entrar ("¿qué hago
 * ahora?"). Antes "Hoy" (/portal/hoy redirige aquí).
 *
 * Pestañas (?tab=): Hoy (por defecto: atrasadas arriba con sus días, luego las de hoy agrupadas por tipo con su avance
 * "Llamadas: 3 de 8", "Para avanzar" y "Sin próximo paso" con Agendar) · Atrasadas · Esta semana · Hechas · Sugerencias
 * (la línea de Match Venta, "Te falta para avanzar" y "Tus 20 mejores flotas": lo informativo baja a su pestaña).
 * Cada tarea es una tarjeta con UNA acción principal (TaskCard.tsx); tarea libre en un toque arriba; avisos (hueco
 * genérico: AvisoCard) antes de las tareas.
 *
 * Datos: loadAgenda (agenda/load.ts) en ≤ 4 consultas en serie después de la sesión (presupuesto de la corrida R:
 * src/test-pg/presupuesto.pg.test.ts). Lo que va aparte llega después en su Suspense: Match, mejores flotas, lo que quedó
 * en pausa en el bot y el guion de oficina de las visitas a empresas sin ubicar.
 * Corrida U: grupo "Sin contactar" (cartera/sin-contacto.ts) antes de "Sin próximo paso", que ya no las repite; llega
 * con el guion de oficina (misma vuelta, a la vez).
 */
import Link from "next/link";
import { after } from "next/server";
import { Suspense, type ReactNode } from "react";
import { requireUser } from "@/lib/portal/auth/session";
import { loadPortalConfig } from "@/lib/portal/config";
import { bestFleets, groupForToday } from "@/lib/portal/scoring/best";
import { requestStore } from "@/lib/portal/store/request-memo";
import type { PortalStore, PortalUser } from "@/lib/portal/store/types";
import { pausedOf } from "@/lib/portal/bot/state";
import { todayMatchLine } from "@/lib/portal/match";
import { canUseMatch } from "@/lib/portal/ui/match";
import { canAssignSelf } from "@/lib/portal/ui/permissions";
import { pausedForToday } from "@/lib/portal/ui/today";
import { formatLimaDateTime, formatLimaDay, formatLimaTime, limaDateKey } from "@/lib/portal/ui/time";
import { loadAgenda, type AgendaData } from "@/lib/portal/agenda/load";
import type { ProximaAccionConfig } from "@/lib/portal/agenda/config";
import { ATAJOS, diaCorto } from "@/lib/portal/agenda/hoja";
import { faltaTexto, guionOficina, teFaltaParaAvanzar, type TeFalta } from "@/lib/portal/ui/avanzar";
import { Flash } from "../_components/bits";
import { SkCard } from "../_components/EsqueletoVendedor";
import { AgendarBoton } from "../_components/Agendar";
import { AvanceTag } from "../match/tags";
import { BestFleets } from "./BestFleets";
import { AvisoCard } from "./TaskCard";
import { Tareas } from "./views";
import { avisosAgenda } from "@/lib/portal/agenda/avisos";
import { tareaLibreAction } from "./actions";
import { FocoTarea } from "./FocoTarea";
import { avisosAlUsar } from "@/lib/portal/avisos/disparador/core";
import { getPortalStore } from "@/lib/portal/store";
import { cargarSinContacto, type SinContactoEmpresa } from "@/lib/portal/cartera/sin-contacto";
import { SinContactar } from "./SinContactar";
import "../match/match.css";
import "./agenda.css";

export const metadata = { title: "Agenda · Portal 360 Tyres" };

const TABS = [
  { id: "hoy", label: "Hoy" },
  { id: "atrasadas", label: "Atrasadas" },
  { id: "semana", label: "Esta semana" },
  { id: "hechas", label: "Hechas" },
  { id: "sugerencias", label: "Sugerencias" },
] as const;
type TabId = (typeof TABS)[number]["id"];

const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const isTab = (v: string | undefined): v is TabId => TABS.some((t) => t.id === v);

function Vacio({ texto, children }: { texto: string; children?: ReactNode }) {
  return (
    <div className="pt-card pt-vacio">
      <p>{texto}</p>
      {children}
    </div>
  );
}

/** Tarea libre en un toque (sin JavaScript también): texto + Agregar (hoy); el día se cambia con los atajos. */
function TareaLibre() {
  return (
    <form action={tareaLibreAction} className="pt-libre">
      <label className="pt-sr-only" htmlFor="tarea-libre">
        Nueva tarea
      </label>
      <input id="tarea-libre" name="texto" type="text" maxLength={200} required placeholder="Nueva tarea, p. ej. llevar muestras a Prisma" autoComplete="off" />
      <select name="cuando" aria-label="Para cuándo" defaultValue="hoy">
        {ATAJOS.map((a) => (
          <option key={a.id} value={a.id}>
            {a.etiqueta}
          </option>
        ))}
      </select>
      <button type="submit" className="pt-btn pt-btn-dark">
        Agregar
      </button>
    </form>
  );
}

function SinPaso({ data, excluir }: { data: AgendaData; excluir?: Set<number> }) {
  // corrida U: las que ya salen en "Sin contactar" no se repiten aquí
  const lista = excluir?.size ? data.sinProximoPaso.filter((c) => !excluir.has(c.companyId)) : data.sinProximoPaso;
  if (!lista.length) return null;
  return (
    <section className="pt-agenda-sec" aria-labelledby="sinpaso-title">
      <h2 id="sinpaso-title" className="pt-agenda-h">
        Sin próximo paso <span className="pt-agenda-n">{lista.length}</span>
      </h2>
      <p className="pt-small pt-muted pt-agenda-sub">Tus empresas sin nada agendado. Agenda el siguiente contacto para no perderlas.</p>
      <ul className="pt-tasks">
        {lista.map((c) => (
          <li key={c.companyId} className="pt-task pt-task-sinpaso">
            <div className="pt-task-top">
              <div className="pt-task-body">
                <div className="pt-task-title">
                  <Link className="pt-task-emp" href={`/portal/empresas/${c.companyId}`}>
                    {c.razonSocial}
                  </Link>
                </div>
                <div className="pt-task-meta">
                  <span className="pt-estado pt-estado-no">Sin próximo paso</span>
                </div>
              </div>
              <AgendarBoton destino={{ companyId: c.companyId, razonSocial: c.razonSocial, origen: "agenda" }} className="pt-btn pt-btn-primary pt-task-side" />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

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

/** "Te falta para avanzar" completo (la pestaña Hoy ya trae las primeras como tareas "Para avanzar"). */
async function TeFaltaBlock({ store, user }: { store: PortalStore; user: PortalUser }) {
  const falta = await teFaltaParaAvanzar(store, user).catch((): TeFalta | null => null);
  if (!falta || falta.total === 0) return null;
  return (
    <section className="pt-card" aria-labelledby="falta-title">
      <h2 id="falta-title">Te falta para avanzar</h2>
      <p className="pt-small pt-muted" style={{ marginTop: 0 }}>
        Tus empresas sin centro de compra, decisor o preguntas clave del sondeo{falta.total > falta.items.length ? ` (las primeras ${falta.items.length} de ${falta.total})` : ""}.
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

/** Lo que dejó a medias en el bot (llega después: lee su conversación). */
async function PausaBlock({ store, user, now }: { store: PortalStore; user: PortalUser; now: Date }) {
  if (!user.whatsapp) return null;
  const conv = await store.getPortalConversation(user.whatsapp).catch(() => null);
  const paused = pausedForToday(pausedOf(conv), now);
  if (!paused.length) return null;
  return (
    <section className="pt-card" aria-labelledby="pausa-title">
      <h2 id="pausa-title">En pausa en el bot</h2>
      <p className="pt-muted pt-small">
        Lo dejaste a medias en WhatsApp. Retómalo con <strong>continuar</strong> o descártalo con <strong>descartar</strong>; vence a las 48 horas.
      </p>
      <ul className="pt-list">
        {paused.map((p) => (
          <li key={p.ref}>
            {p.companyId !== null && (
              <Link className="pt-company-link" href={`/portal/empresas/${p.companyId}`}>
                Ver empresa
              </Link>
            )}
            <div>
              {p.label} ({p.missing})
            </div>
            <div className="pt-small">
              <span className={p.vencido ? "pt-overdue" : "pt-muted"}>
                {p.vencido ? `Venció · ${formatLimaDateTime(p.until)}` : limaDateKey(p.until) === limaDateKey(now) ? <strong>Vence hoy a las {formatLimaTime(p.until)}</strong> : `Vence ${formatLimaDateTime(p.until)}`}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Las visitas de hoy (y atrasadas) con el guion de oficina si la empresa aún no tiene ubicado su centro de compra
 * (corrida P). Llega después: lee el avance del paso 1 y las preguntas de oficina.
 */
async function HoyConGuion({ store, data, cfg, now, userId }: { store: PortalStore; data: AgendaData; cfg: ProximaAccionConfig; now: Date; userId: number }) {
  const visitas = [...data.hoy.atrasadas, ...data.hoy.grupos.flatMap((g) => g.tareas)].filter((t) => t.tipo === "visita" && t.companyId !== null);
  const [g, sin] = await Promise.all([
    visitas.length ? guionOficina(store, visitas.map((v) => ({ companyId: v.companyId!, estado: "programada" as const }))).catch(() => null) : Promise.resolve(null),
    cargarSinContacto(store, { now, cfg: loadPortalConfig().cartera.sinContacto, ownerUserId: userId }).catch(() => [] as SinContactoEmpresa[]),
  ]);
  const guion = new Map<number, string[]>();
  if (g) for (const id of g.porEmpresa) guion.set(id, g.preguntas.map((q) => q.texto));
  return <HoyLista data={data} cfg={cfg} now={now} guion={guion} sinContactar={sin} />;
}

function HoyLista({ data, cfg, now, guion, sinContactar }: { data: AgendaData; cfg: ProximaAccionConfig; now: Date; guion?: Map<number, string[]>; sinContactar?: SinContactoEmpresa[] }) {
  const { atrasadas, grupos, paraAvanzar } = data.hoy;
  const nada = !atrasadas.length && !grupos.length;
  return (
    <>
      {atrasadas.length > 0 && (
        <section className="pt-agenda-sec" aria-labelledby="atr-title">
          <h2 id="atr-title" className="pt-agenda-h pt-agenda-h-atr">
            Atrasadas <span className="pt-agenda-n">{atrasadas.length}</span>
          </h2>
          <Tareas tareas={atrasadas} cfg={cfg} now={now} guion={guion} />
        </section>
      )}
      {grupos.map((g) => (
        <section key={g.id} className="pt-agenda-sec" aria-labelledby={`g-${g.id}`}>
          <h2 id={`g-${g.id}`} className="pt-agenda-h">
            {g.etiqueta}
            <span className="pt-agenda-avance">
              {g.hechas} de {g.total}
              <span className="pt-agenda-bar" aria-hidden="true">
                <span style={{ width: `${g.total ? Math.round((g.hechas / g.total) * 100) : 0}%` }} />
              </span>
            </span>
          </h2>
          {g.tareas.length ? <Tareas tareas={g.tareas} cfg={cfg} now={now} guion={guion} /> : <p className="pt-small pt-muted pt-agenda-sub">✓ Todas hechas.</p>}
        </section>
      ))}
      {nada && (
        <Vacio texto="No tienes tareas para hoy.">
          <p className="pt-small pt-muted">
            Agenda tu primer contacto desde <Link href="/portal/match">Match Venta</Link> o desde la ficha de una empresa.
          </p>
        </Vacio>
      )}
      {paraAvanzar.length > 0 && (
        <section className="pt-agenda-sec" aria-labelledby="avanzar-title">
          <h2 id="avanzar-title" className="pt-agenda-h">
            Para avanzar <span className="pt-agenda-n">{paraAvanzar.length}</span>
          </h2>
          <p className="pt-small pt-muted pt-agenda-sub">Te falta el centro de compra, el decisor o las preguntas clave del sondeo.</p>
          <Tareas tareas={paraAvanzar} cfg={cfg} now={now} />
        </section>
      )}
      {sinContactar && <SinContactar empresas={sinContactar} topeDiario={cfg.topeDiario} />}
      <SinPaso data={data} excluir={new Set((sinContactar ?? []).map((s) => s.companyId))} />
    </>
  );
}

export default async function AgendaPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  // corrida R: una lectura repetida sale una sola vez en la petición
  const store = await requestStore();
  const sp = await searchParams;
  const tabRaw = str(sp.tab);
  const tab: TabId = isTab(tabRaw) ? tabRaw : "hoy";
  const now = new Date();
  const cfg = loadPortalConfig().proximaAccion;
  const showBest = canAssignSelf(user, { ownerUserId: null });
  // "Para avanzar" (te falta) solo en la pestaña Hoy
  const [data, avisos] = await Promise.all([loadAgenda(store, user, { now, sugerencias: tab === "hoy" }), avisosAgenda(store, user)]);
  // corrida S: el disparador de avisos "al usar" (después de responder, a lo más una vez por minuto; nunca bloquea)
  try {
    after(() => avisosAlUsar(getPortalStore) ?? undefined);
  } catch {
    /* fuera de una petición (pruebas de pantallas): nada */
  }
  const foco = str(sp.tarea);
  const count: Record<TabId, number | null> = { hoy: data.counts.hoy, atrasadas: data.counts.atrasadas, semana: data.counts.semana, hechas: data.counts.hechas, sugerencias: null };

  return (
    <div className="pt-stack pt-agenda">
      <div className="pt-page-head" style={{ marginBottom: 0 }}>
        <h1>Agenda</h1>
        <span className="pt-muted pt-small" style={{ textTransform: "capitalize" }}>
          {formatLimaDay(now)}
        </span>
      </div>
      <nav className="pt-tabs" aria-label="Vistas de la Agenda">
        {TABS.map((t) => (
          <Link key={t.id} href={t.id === "hoy" ? "/portal/agenda" : `/portal/agenda?tab=${t.id}`} aria-current={t.id === tab ? "page" : undefined} className={t.id === "atrasadas" && data.counts.atrasadas ? "pt-tab-alerta" : undefined}>
            {t.label}
            {count[t.id] ? <span className="pt-tab-n">{count[t.id]}</span> : null}
          </Link>
        ))}
      </nav>
      <Flash aviso={str(sp.aviso)} error={str(sp.error)} />
      {foco && <FocoTarea data={data} clave={foco} accion={str(sp.accion)} cfg={cfg} now={now} />}

      {tab === "hoy" && (
        <>
          {avisos.length > 0 && (
            <section className="pt-agenda-sec" aria-label="Avisos">
              <ul className="pt-tasks">
                {avisos.map((a) => (
                  <AvisoCard key={a.key} a={a} />
                ))}
              </ul>
            </section>
          )}
          <TareaLibre />
          <Suspense fallback={<HoyLista data={data} cfg={cfg} now={now} />}>
            <HoyConGuion store={store} data={data} cfg={cfg} now={now} userId={user.id} />
          </Suspense>
          <Suspense fallback={null}>
            <PausaBlock store={store} user={user} now={now} />
          </Suspense>
        </>
      )}

      {tab === "atrasadas" &&
        (data.atrasadas.length ? (
          <Tareas tareas={data.atrasadas} cfg={cfg} now={now} />
        ) : (
          <Vacio texto="No tienes nada atrasado. ¡Bien!">
            <Link className="pt-btn" href="/portal/agenda">
              Ver lo de hoy
            </Link>
          </Vacio>
        ))}

      {tab === "semana" &&
        (data.semana.length ? (
          data.semana.map((d) => (
            <section key={d.day} className="pt-agenda-sec" aria-labelledby={`d-${d.day}`}>
              <h2 id={`d-${d.day}`} className="pt-agenda-h" style={{ textTransform: "capitalize" }}>
                {diaCorto(d.day, now)} <span className="pt-agenda-n">{d.tareas.length}</span>
              </h2>
              <Tareas tareas={d.tareas} cfg={cfg} now={now} />
            </section>
          ))
        ) : (
          <Vacio texto="No tienes nada agendado para los próximos 7 días.">
            <p className="pt-small pt-muted">
              Planifica contactos desde <Link href="/portal/match">Match Venta</Link> (marca varias empresas y toca Planificar).
            </p>
          </Vacio>
        ))}

      {tab === "hechas" &&
        (data.hechas.length ? (
          <Tareas tareas={data.hechas} cfg={cfg} now={now} />
        ) : (
          <Vacio texto="Aún no registras tareas hechas esta semana.">
            <p className="pt-small pt-muted">Al completar una tarea (o deslizarla a la derecha) aparece aquí.</p>
          </Vacio>
        ))}

      {tab === "sugerencias" && (
        <>
          <Suspense fallback={null}>
            <MatchLine store={store} user={user} />
          </Suspense>
          {showBest && (
            <Suspense fallback={<SkCard title="Te falta para avanzar" lines={2} />}>
              <TeFaltaBlock store={store} user={user} />
            </Suspense>
          )}
          {showBest && (
            <Suspense fallback={<SkCard title="Tus mejores flotas para trabajar" lines={3} />}>
              <BestBlock store={store} user={user} now={now} />
            </Suspense>
          )}
          {!showBest && <Vacio texto="No hay sugerencias para tu rol." />}
        </>
      )}
    </div>
  );
}
