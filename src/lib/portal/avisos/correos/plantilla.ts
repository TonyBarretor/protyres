/**
 * Corrida S — plantilla de los correos de recordatorio: HTML liviano para leer en el teléfono (sin imágenes, estilos en
 * línea, una columna de 600 px como máximo que se encoge a 390 px), con tablas de presentación para Outlook. Los botones
 * son enlaces con relleno grande (≥ 44 px de alto) para tocarlos con el dedo.
 */
export const COLOR = {
  bg: "#f4f5f7",
  surface: "#ffffff",
  ink: "#16181c",
  muted: "#5f6570",
  line: "#e2e4e9",
  accent: "#f5b400",
  accentInk: "#3d2d00",
  danger: "#b42318",
  dangerBg: "#fdecea",
  ok: "#067647",
} as const;

const FONT = "Arial,Helvetica,sans-serif";

export const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Botón: principal (amarillo de la marca) o secundario (borde). */
export function boton(href: string, label: string, principal = false): string {
  const bg = principal ? COLOR.accent : COLOR.surface;
  const fg = principal ? COLOR.accentInk : COLOR.ink;
  const border = principal ? COLOR.accent : "#c9ccd3";
  return `<a href="${esc(href)}" style="display:inline-block;margin:6px 6px 0 0;padding:12px 14px;border:1px solid ${border};border-radius:8px;background:${bg};color:${fg};font-family:${FONT};font-size:15px;font-weight:bold;line-height:18px;text-decoration:none">${esc(label)}</a>`;
}

/** Botón ancho del final ("Abrir mi Agenda"). */
export function botonAncho(href: string, label: string): string {
  return `<p style="margin:20px 0 4px"><a href="${esc(href)}" style="display:block;padding:14px 16px;border-radius:8px;background:${COLOR.ink};color:#ffffff;font-family:${FONT};font-size:16px;font-weight:bold;text-align:center;text-decoration:none">${esc(label)}</a></p>`;
}

export function titulo(texto: string, color: string = COLOR.ink): string {
  return `<h2 style="margin:22px 0 8px;font-family:${FONT};font-size:17px;line-height:22px;color:${color}">${esc(texto)}</h2>`;
}

export function parrafo(html: string, opts: { muted?: boolean; size?: number } = {}): string {
  return `<p style="margin:0 0 10px;font-family:${FONT};font-size:${opts.size ?? 15}px;line-height:21px;color:${opts.muted ? COLOR.muted : COLOR.ink}">${html}</p>`;
}

/** Una tarjeta (tarea o vendedor) con un borde izquierdo de color. */
export function tarjeta(html: string, borde: string = COLOR.line): string {
  return `<div style="margin:0 0 12px;padding:12px;border:1px solid ${COLOR.line};border-left:4px solid ${borde};border-radius:8px;background:${COLOR.surface};font-family:${FONT};font-size:15px;line-height:21px;color:${COLOR.ink}">${html}</div>`;
}

/** Documento completo. `preheader`: la línea que el cliente de correo muestra junto al asunto. */
export function documento(o: { asunto: string; preheader: string; saludo: string; subtitulo?: string; cuerpo: string; pie: string }): string {
  return [
    `<!doctype html>`,
    `<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><title>${esc(o.asunto)}</title></head>`,
    `<body style="margin:0;padding:0;background:${COLOR.bg};-webkit-text-size-adjust:100%">`,
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(o.preheader)}</div>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${COLOR.bg}"><tr><td align="center" style="padding:12px 8px">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:${COLOR.surface};border-radius:10px"><tr><td style="padding:18px 14px 20px">`,
    `<p style="margin:0 0 2px;font-family:${FONT};font-size:13px;color:${COLOR.muted}">Agenda 360 Tyres</p>`,
    `<h1 style="margin:0 0 4px;font-family:${FONT};font-size:21px;line-height:27px;color:${COLOR.ink}">${esc(o.saludo)}</h1>`,
    o.subtitulo ? `<p style="margin:0 0 6px;font-family:${FONT};font-size:14px;color:${COLOR.muted}">${esc(o.subtitulo)}</p>` : "",
    o.cuerpo,
    `<p style="margin:18px 0 0;font-family:${FONT};font-size:12px;line-height:17px;color:${COLOR.muted}">${o.pie}</p>`,
    `</td></tr></table>`,
    `</td></tr></table>`,
    `</body></html>`,
  ]
    .filter(Boolean)
    .join("\n");
}

export const plural = (n: number, uno: string, varios: string): string => `${n} ${n === 1 ? uno : varios}`;

/** "a, b y c" */
export function enumerar(partes: string[]): string {
  if (partes.length <= 1) return partes.join("");
  return `${partes.slice(0, -1).join(", ")} y ${partes[partes.length - 1]}`;
}

export const primerNombre = (nombre: string): string => nombre.trim().split(/\s+/)[0] || nombre;
