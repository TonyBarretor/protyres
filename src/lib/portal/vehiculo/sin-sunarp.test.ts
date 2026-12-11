/**
 * Corrida M (sección 12) — LÍMITE: ningún código consulta SUNARP. La Consulta Vehicular pide un captcha en cada consulta:
 * no se automatiza, no se resuelve ni se elude, y no se usan servicios de terceros que lo hagan. El portal solo copia la
 * placa y abre el sitio oficial en otra pestaña (un enlace `href` o `window.open` está permitido); la persona consulta.
 *
 * 1. Recorre src/: ningún archivo que nombre a SUNARP (o la constante del enlace) hace peticiones de red (fetch, axios,
 *    http(s).request/get, XMLHttpRequest, sendBeacon, WebSocket, undici, got), ni nombra un servicio para resolver captchas.
 * 2. Guardar un modelo (placa, grupo, marca y lista del cliente) no hace ninguna petición de red.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JsonPortalStore } from "../store/json-portal-store";
import { parseListaMatrix, importarListaFlota } from "./lista-flota";
import { guardarModeloMarca, guardarModeloPlaca, SUNARP_CONSULTA_URL } from "./service";

const SRC = path.resolve(__dirname, "..", "..", "..");
const SELF = path.resolve(__filename);

function files(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files(p, out);
    else if (/\.(?:ts|tsx|js|mjs|cjs)$/.test(e.name) && p !== SELF) out.push(p);
  }
  return out;
}

/** Peticiones de red, o resolver el captcha con alguien más. */
const NETWORK = [
  /\bfetch\s*\(/,
  /\baxios\b/,
  /\bhttps?\.(?:request|get)\s*\(/,
  /\bXMLHttpRequest\b/,
  /\bsendBeacon\s*\(/,
  /\bnew\s+WebSocket\b/,
  /["']undici["']/,
  /["']got["']/,
  /["']node-fetch["']/,
  /\bpuppeteer\b|\bplaywright\b|\bpatchright\b/,
];
const CAPTCHA_SERVICES = /2captcha|anti-?captcha|capsolver|deathbycaptcha|captcha\s*solver|resolver\s+(?:el\s+)?captcha|solveCaptcha/i;
const SUNARP = /sunarp|SUNARP_CONSULTA_URL/i;

describe("ninguna petición a SUNARP", () => {
  it("ningún archivo de src/ que nombre a SUNARP hace peticiones de red; ninguno usa servicios para resolver captchas", () => {
    const all = files(SRC);
    expect(all.length).toBeGreaterThan(100);
    const offenders: string[] = [];
    for (const f of all) {
      const text = fs.readFileSync(f, "utf8");
      if (CAPTCHA_SERVICES.test(text)) offenders.push(`${path.relative(SRC, f)}: servicio de captcha`);
      if (!SUNARP.test(text)) continue;
      for (const re of NETWORK) if (re.test(text)) offenders.push(`${path.relative(SRC, f)}: ${re}`);
    }
    expect(offenders).toEqual([]);
  });

  it("la URL de SUNARP solo aparece como enlace o texto para la persona (href, window.open, mensaje), nunca como destino de una petición", () => {
    expect(SUNARP_CONSULTA_URL).toMatch(/^https:\/\/consultavehicular\.sunarp\.gob\.pe\//);
    const uses: string[] = [];
    let refs = 0;
    for (const f of files(SRC)) {
      const lines = fs.readFileSync(f, "utf8").split("\n");
      lines.forEach((l, i) => {
        if (!/SUNARP_CONSULTA_URL|sunarp\.gob\.pe/i.test(l)) return;
        refs++;
        // una llamada que lleva la URL (fetch, request, get, post, got, axios, import dinámico) es una petición
        if (/\b(?:fetch|request|get|post|got|axios|import|load|goto|navigate)\s*\(/.test(l.replace(/window\.open\(/g, ""))) uses.push(`${path.relative(SRC, f)}:${i + 1}: ${l.trim()}`);
      });
    }
    expect(refs).toBeGreaterThan(1);
    expect(uses).toEqual([]);
  });

  describe("guardar modelos no sale a la red", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("placa con su grupo, marca entera y lista del cliente: fetch nunca se llama", async () => {
      const spy = vi.fn(async () => new Response("no"));
      vi.stubGlobal("fetch", spy);
      const store = JsonPortalStore.memory();
      const u = await store.upsertUser({ nombre: "Sara Supervisora", whatsapp: "51900000003", rol: "supervisor" });
      const r = await store.upsertCompanies([{ ruc: "20999000111", razonSocial: "TRANSPORTES PRUEBA BUS S.A.C.", sector: "pasajeros", departamento: "LIMA", unidades: 2 }]);
      const id = r.ids["20999000111"];
      const v = (placa: string) => ({ companyId: id, placa, marca: "VOLVO", clase: "OMNIBUS", anio: 2019, ejes: 3, llantas: 10, llantasFuente: null, pesoBruto: null, chasis: null, departamento: "LIMA", origen: "pasajeros" as const, medidaProbable: "295/80R22.5", confianza: "media" as const });
      await store.upsertFleet([v("PBB201"), v("PBB202")]);
      const company = (await store.getCompany(id))!;
      expect((await guardarModeloPlaca(store, u, company, { placa: "PBB201", modelo: "B7R", origen: "sunarp_usuario", aplicarGrupo: true, canal: "portal" })).ok).toBe(true);
      expect((await guardarModeloMarca(store, u, company, { marca: "Volvo", clases: null, modelo: "B9R", origen: "dictado", canal: "voz" })).ok).toBe(true);
      const { rows } = parseListaMatrix([["Placa", "Modelo"], ["PBB202", "B12"]]);
      expect((await importarListaFlota(store, u, company, rows, { dryRun: false })).ok).toBe(true);
      expect(spy).not.toHaveBeenCalled();
    });
  });
});
