/**
 * Corrida K — ficha de empresa: bloque "Match con tu stock" (companyMatchBlock): los productos prioritarios que le
 * sirven, con el match estimado, el desglose y las insignias (compra real, migración), y "Cómo llegar". Solo para
 * quien usa Match Venta; nada si ningún producto prioritario le sirve.
 * Corrida P: si el sondeo confirmó sus medidas, dice CONFIRMADO (y cuáles) en lugar de "estimado · flota"; Cómo llegar va
 * al punto exacto del centro de compra si tiene coordenadas.
 */
import Link from "next/link";
import { canSeeAll } from "@/lib/portal/auth/permissions";
import { companyMatchBlock, directionsLink, loadMatchStock, productLabel, productName, type MatchCard } from "@/lib/portal/match";
import type { Company, PortalStore, PortalUser, SunatBrief } from "@/lib/portal/store/types";
import { canUseMatch } from "@/lib/portal/ui/match";
import { MatchBadges, MatchPct } from "../../match/cards";
import { AgendarBoton } from "../../_components/Agendar";
import "../../match/match.css";

/** Los tres mejores a la vista; el resto al tocar (una flota grande puede hacer match con casi todo el stock prioritario). */
const SHOWN = 3;

function Item({ c, label }: { c: MatchCard; label: string }) {
  return (
    <li>
      <div className="mv-sub-head">
        <Link className="mv-sub-prod" href={`/portal/match?p=${c.productCode}`}>
          {label}
        </Link>
        {c.pct !== null && <MatchPct pct={c.pct} small confirmado={c.confirmado} />}
      </div>
      <p className="mv-desglose">{c.detalle.desglose}</p>
      <MatchBadges c={{ ...c, avisoCredito: null }} />
      {c.podriaLlevarTexto && <p className="pt-small pt-muted mv-meta">{c.podriaLlevarTexto}</p>}
    </li>
  );
}

/** Corrida P: qué confirmó el sondeo frente a lo que se estimaba (una línea). */
function Confirmado({ cards }: { cards: MatchCard[] }) {
  const c = cards.find((x) => x.confirmado && x.detalle.confirmado);
  if (!c) return null;
  const conf = c.detalle.confirmado!;
  const medidas = conf.medidas.map((m) => (m.unidades ? `${m.medida} (${m.unidades} unid.)` : m.medida)).join(", ");
  const inf = c.detalle.inferido?.medidas.slice(0, 3).map((m) => m.medida).join(", ");
  return (
    <p className="pt-small" style={{ margin: "0.4rem 0 0" }}>
      <span className="mv-badge mv-badge-conf">confirmado</span> El sondeo dice que usa {medidas}
      {conf.llantasAnio ? ` y compra ~${conf.llantasAnio.toLocaleString("es-PE")} llantas al año` : ""}: el match usa eso.
      {inf ? <span className="pt-muted"> Se estimaba {inf}.</span> : null}
    </p>
  );
}

export interface MatchBlockData {
  cards: MatchCard[];
  labels: Record<string, string>;
  refs: { code: string; nombre: string; medida: string; disponible: number; etiqueta: string }[];
}

/** Lo que muestra el bloque (null: quien mira no usa Match Venta o ningún producto prioritario le sirve). */
export async function loadMatchBlock(store: PortalStore, user: PortalUser, company: Company): Promise<MatchBlockData | null> {
  if (!canUseMatch(user)) return null;
  const [cards, { stock }] = await Promise.all([companyMatchBlock(store, user, company.id).catch(() => [] as MatchCard[]), loadMatchStock({ store, prices: null }).catch(() => ({ stock: [] }))]);
  if (!cards.length) return null;
  const refs = cards.flatMap((c) => {
    const s = stock.find((x) => x.code === c.productCode);
    return s ? [{ code: s.code, nombre: productName(s), medida: s.sizeDisplay, disponible: s.available, etiqueta: productLabel(s) }] : [];
  });
  return { cards, labels: Object.fromEntries(stock.map((s) => [s.code, productLabel(s)])), refs };
}

export function MatchBlock({ data, user, company, sunat }: { data: MatchBlockData | null; user: PortalUser; company: Company; sunat?: Pick<SunatBrief, "direccion"> | null }) {
  if (!data) return null;
  const { cards, refs } = data;
  const label = new Map(Object.entries(data.labels));
  // corrida L: sin dirección de operación, el domicilio fiscal de SUNAT
  const d = directionsLink(company, sunat ?? null);
  const canSchedule = user.rol !== "tecnico" && (company.ownerUserId === null || company.ownerUserId === user.id || canSeeAll(user));
  return (
    <section className="pt-card" aria-labelledby="match-title">
      <div className="pt-section-head">
        <h2 id="match-title" style={{ margin: 0 }}>
          Match con tu stock
        </h2>
        <a className="pt-btn pt-btn-sm" href={d.url} target="_blank" rel="noopener noreferrer" title={d.aproximada ? "Sin dirección registrada: búsqueda aproximada por razón social y distrito." : d.fuente === "centro" ? "Al punto exacto del centro de compra." : undefined}>
          Cómo llegar{d.aproximada ? " (aprox.)" : ""}
        </a>
      </div>
      <Confirmado cards={cards} />
      <ul className="mv-ficha-list">
        {cards.slice(0, SHOWN).map((c) => (
          <Item key={c.id} c={c} label={label.get(c.productCode) ?? c.productCode} />
        ))}
      </ul>
      {cards.length > SHOWN && (
        <details className="mv-detail" style={{ marginTop: "0.5rem" }}>
          <summary>Ver {cards.length - SHOWN === 1 ? "el otro producto" : `los otros ${cards.length - SHOWN} productos`}</summary>
          <ul className="mv-ficha-list" style={{ marginTop: "0.5rem" }}>
            {cards.slice(SHOWN).map((c) => (
              <Item key={c.id} c={c} label={label.get(c.productCode) ?? c.productCode} />
            ))}
          </ul>
        </details>
      )}
      {/* corrida M: "Agendar" (la hoja: llamar, WhatsApp, correo o visita), con el producto que mejor calza (la visita queda ligada a él) */}
      {canSchedule && refs.length > 0 && (
        <div style={{ marginTop: "0.7rem" }}>
          <AgendarBoton destino={{ companyId: company.id, razonSocial: company.razonSocial, origen: "ficha", productCode: refs[0].code, tipo: "visita" }} label="Agendar para ofrecerlas" className="pt-btn pt-btn-primary" />
        </div>
      )}
    </section>
  );
}
