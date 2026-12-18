/**
 * Corrida P — etiquetas cortas para las listas (Match Venta, Prospectos, Pipeline, Hoy): avance del paso 1 (corrida U:
 * "Centro de compra: …", secundaria; la principal es la etapa, EtapaTag en _components/EtapaTag.tsx), tipo de
 * cliente (con "sugerido" si nadie lo confirmó) y CONFIRMADO (el sondeo confirmó sus medidas). Solo etiquetas agregadas:
 * nunca nombres ni celulares de personas. Estilos en match.css (quien las usa importa ese archivo).
 */
import { AVANCE_CORTO, AVANCE_LABEL, type AvanceInfo } from "@/lib/portal/centro/avance";
import { tipoPorDefecto, type TipoClienteInfo } from "@/lib/portal/centro/tipo-cliente";

/**
 * "Centro de compra: por ubicar" / "… oficina visitada" / "… ubicado" / "… decisor identificado". Corrida U: secundaria,
 * en color neutro y con su nombre delante (antes "Sin ubicar" en rojo se leía como "no tiene dirección").
 */
export function AvanceTag({ avance }: { avance: AvanceInfo | null | undefined }) {
  if (!avance) return null;
  return (
    <span className={`pv-tag pv-av-${avance.avance}`} title={`${AVANCE_LABEL[avance.avance]}: dónde están las unidades y las llantas, y quién decide la compra`}>
      {AVANCE_CORTO[avance.avance]}
    </span>
  );
}

/** "Revendedor" / "Flota · sugerido". `soloOtros`: no la muestra para los tipos de por defecto (Flota y Sin clasificar). */
export function TipoTag({ tipo, soloOtros = false }: { tipo: TipoClienteInfo | null | undefined; soloOtros?: boolean }) {
  if (!tipo || (soloOtros && tipoPorDefecto(tipo.tipo))) return null;
  const title = tipo.sugerido ? `Tipo de cliente sugerido${tipo.motivo ? `: ${tipo.motivo}` : ""}. Confírmalo en la ficha.` : "Tipo de cliente confirmado";
  return (
    <span className={`pv-tag pv-tipo${tipo.sugerido ? " pv-tipo-sug" : ""}`} title={title}>
      {tipo.label}
      {tipo.sugerido ? " · sugerido" : ""}
    </span>
  );
}

/** CONFIRMADO: el sondeo confirmó sus medidas (Match Venta usa esas en lugar de las inferidas). */
export function ConfirmadoTag({ on }: { on: boolean }) {
  if (!on) return null;
  return (
    <span className="pv-tag pv-conf" title="El sondeo confirmó las medidas que usa: el match usa esas, no las estimadas por tipo de vehículo.">
      Confirmado
    </span>
  );
}

/**
 * Avance del paso 1 (solo para Flota y Sin clasificar, a los que se aplica) y el tipo de cliente para los demás. Con
 * `conTipo`, el tipo también para Flota y Sin clasificar (marcado "sugerido" si nadie lo confirmó).
 */
export function CentroTags({ avance, tipo, confirmado = false, conTipo = false }: { avance: AvanceInfo | null | undefined; tipo: TipoClienteInfo | null | undefined; confirmado?: boolean; conTipo?: boolean }) {
  const aplica = !tipo || tipoPorDefecto(tipo.tipo);
  return (
    <span className="pv-tags">
      <ConfirmadoTag on={confirmado} />
      {aplica && <AvanceTag avance={avance} />}
      <TipoTag tipo={tipo} soloOtros={!conTipo} />
    </span>
  );
}
