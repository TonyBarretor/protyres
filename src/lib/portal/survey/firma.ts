/**
 * Corrida M — firma de las encuestas (pura, sin node: la usa también la pestaña Invitaciones en el navegador). La firma
 * vigente se lee con loadSurveyFirma (encuestas-config.ts).
 */
export interface SurveyFirma {
  /** "Dpto. de Postventa" */
  nombre: string;
  /** Cargo o área: "360 Tyres" */
  area: string;
  /** Nombre visible del remitente del correo: "Postventa 360 Tyres" */
  remitente: string;
}

export const DEFAULT_FIRMA: SurveyFirma = { nombre: "Dpto. de Postventa", area: "360 Tyres", remitente: "Postventa 360 Tyres" };

/** "Dpto. de Postventa · 360 Tyres" */
export function firmaLine(f: SurveyFirma): string {
  return [f.nombre.trim(), f.area.trim()].filter(Boolean).join(" · ");
}

/** Asunto con la firma delante: "Dpto. de Postventa · 360 Tyres: 3 minutos para…". */
export function firmaSubject(f: SurveyFirma, asunto: string): string {
  return `${firmaLine(f)}: ${asunto}`;
}
