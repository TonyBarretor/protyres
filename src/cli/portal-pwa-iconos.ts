/**
 * Corrida S, parte 4 — íconos PNG de la app instalada (PWA "360 Tyres") a partir del logo existente
 * (config/branding/logo.png), con `sharp` (ya es dependencia). Solo escribe archivos en public/icons y src/app; no toca la
 * base. Se corre una vez (los PNG quedan en el repo):
 *
 *   npm run portal:pwa-iconos
 *
 * El logo trae el círculo amarillo achatado y cortado arriba, con un borde gris: se toma su contenido ("360 TYRES" y el
 * arco), se lleva a un cuadrado y se monta sobre un círculo amarillo limpio del mismo color, en fondo oscuro de la marca.
 *   - icon-192.png, icon-512.png (purpose "any")
 *   - maskable-512.png (purpose "maskable": el círculo dentro de la zona segura del 80 %)
 *   - apple-touch-icon.png 180×180 (opaco: iOS pinta de negro lo transparente) y src/app/apple-icon.png (Next pone el <link>)
 *   - src/app/icon.png 192 (pestaña del navegador)
 *   - badge-96.png: solo el "360" en blanco sobre transparente (barra de estado de Android: usa solo la silueta)
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const LOGO = path.resolve("config/branding/logo.png");
const OUT = path.resolve("public/icons");
const APP = path.resolve("src/app");
const DARK = { r: 0x16, g: 0x18, b: 0x1c, alpha: 1 };
const YELLOW = "#ffb600";

/** El contenido del círculo del logo, llevado a un cuadrado de `size` y recortado en un círculo interior (sin bordes). */
async function disco(size: number): Promise<Buffer> {
  // círculo del logo: x 20–256, y 0–185 (lo de abajo es "by Professional Tyres")
  const crop = await sharp(LOGO).extract({ left: 20, top: 0, width: 237, height: 186 }).resize(size, size, { fit: "fill", kernel: "lanczos3" }).png().toBuffer();
  const r = size / 2;
  const mask = Buffer.from(`<svg width="${size}" height="${size}"><circle cx="${r}" cy="${r}" r="${r * 0.9}" fill="#fff"/></svg>`);
  const inner = await sharp(crop).composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
  const base = Buffer.from(`<svg width="${size}" height="${size}"><circle cx="${r}" cy="${r}" r="${r}" fill="${YELLOW}"/></svg>`);
  return sharp(base).composite([{ input: inner }]).png().toBuffer();
}

/** Fondo oscuro de `size` con el disco ocupando `frac` del lado. */
async function icono(size: number, frac: number): Promise<Buffer> {
  const d = Math.round(size * frac);
  const off = Math.round((size - d) / 2);
  return sharp({ create: { width: size, height: size, channels: 4, background: DARK } })
    .composite([{ input: await disco(d), left: off, top: off }])
    .flatten({ background: DARK })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/** Silueta: los píxeles oscuros del logo ("360 TYRES") en blanco, el resto transparente. */
async function badge(size: number): Promise<Buffer> {
  const { data, info } = await sharp(LOGO).extract({ left: 20, top: 40, width: 237, height: 120 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = Buffer.alloc(info.width * info.height * 4);
  for (let i = 0; i < info.width * info.height; i++) {
    const [r, g, b, a] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    const on = a > 128 && luma < 50;
    out.set([255, 255, 255, on ? 255 : 0], i * 4);
  }
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } })
    .resize(Math.round(size * 0.9), Math.round(size * 0.9), { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .extend({ top: Math.round(size * 0.05), bottom: size - Math.round(size * 0.9) - Math.round(size * 0.05), left: Math.round(size * 0.05), right: size - Math.round(size * 0.9) - Math.round(size * 0.05), background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const files: [string, Buffer][] = [
    [path.join(OUT, "icon-192.png"), await icono(192, 0.88)],
    [path.join(OUT, "icon-512.png"), await icono(512, 0.88)],
    [path.join(OUT, "maskable-512.png"), await icono(512, 0.72)],
    [path.join(OUT, "apple-touch-icon.png"), await icono(180, 0.86)],
    [path.join(OUT, "badge-96.png"), await badge(96)],
    [path.join(APP, "apple-icon.png"), await icono(180, 0.86)],
    [path.join(APP, "icon.png"), await icono(192, 0.88)],
  ];
  for (const [f, b] of files) {
    fs.writeFileSync(f, b);
    const m = await sharp(b).metadata();
    console.log(`${path.relative(process.cwd(), f)}  ${m.width}×${m.height}  ${(b.length / 1024).toFixed(1)} KB`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
