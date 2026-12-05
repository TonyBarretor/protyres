import { describe, expect, it } from "vitest";
import { esLectura } from "../store/pg-options";
import { perfSessionUserId } from "../portal/auth/perf-session";
import { newPerfRecorder, perfSummary, serialChain, sqlHead } from "./request-perf";

describe("corrida R — medición por petición", () => {
  it("consultas en serie: la cadena más larga que no se solapa", () => {
    expect(serialChain([])).toBe(0);
    // tres en paralelo = 1 viaje
    expect(serialChain([{ start: 0, end: 10 }, { start: 1, end: 12 }, { start: 2, end: 9 }])).toBe(1);
    // sesión, luego dos en paralelo, luego una = 3 viajes
    expect(serialChain([{ start: 0, end: 5 }, { start: 6, end: 20 }, { start: 6, end: 15 }, { start: 21, end: 30 }])).toBe(3);
    // una sin terminar no cuenta
    expect(serialChain([{ start: 0, end: null }])).toBe(0);
  });

  it("tiempo en la base: la unión de los intervalos", () => {
    const rec = newPerfRecorder("/portal");
    rec.queries.push({ sql: "a", start: 0, end: 10, ok: true }, { sql: "b", start: 5, end: 15, ok: true }, { sql: "c", start: 20, end: 25, ok: true });
    const s = perfSummary(rec);
    expect(s.dbMs).toBe(20);
    expect(s.serie).toBe(2);
    expect(s.consultas).toBe(3);
  });

  it("el texto SQL va recortado y en una línea (sin parámetros)", () => {
    expect(sqlHead("select *\n   from users where id = $1")).toBe("select * from users where id = $1");
    expect(sqlHead("x".repeat(200)).length).toBe(91);
  });

  it("solo lectura: deja pasar lecturas y frena cualquier escritura", () => {
    expect(esLectura("select 1")).toBe(true);
    expect(esLectura("  (select * from companies) union (select * from companies)")).toBe(true);
    expect(esLectura("with x as (select 1) select * from x")).toBe(true);
    expect(esLectura("select * from companies where razon_social = 'UPDATE SAC'")).toBe(true);
    expect(esLectura("select updated_at from companies")).toBe(true);
    expect(esLectura("update portal_sessions set expires_at = $1")).toBe(false);
    expect(esLectura("insert into notes values ($1)")).toBe(false);
    expect(esLectura("with d as (delete from notes returning *) select * from d")).toBe(false);
    expect(esLectura("select nextval('x')")).toBe(false);
    expect(esLectura("-- comentario\nselect 1")).toBe(true);
    expect(esLectura("begin")).toBe(false);
  });

  it("la sesión de medición solo vale con solo lectura, fuera de producción y con el token exacto", () => {
    const token = "t".repeat(40);
    const env = { PORTAL_SOLO_LECTURA: "1", PORTAL_PERF_TOKEN: token, PORTAL_PERF_USER: "7" } as unknown as NodeJS.ProcessEnv;
    expect(perfSessionUserId(token, env)).toBe(7);
    expect(perfSessionUserId("t".repeat(39) + "x", env)).toBeNull();
    expect(perfSessionUserId(token, { ...env, PORTAL_SOLO_LECTURA: undefined })).toBeNull();
    expect(perfSessionUserId(token, { ...env, VERCEL_ENV: "production" })).toBeNull();
    expect(perfSessionUserId("corto", { ...env, PORTAL_PERF_TOKEN: "corto" })).toBeNull();
    expect(perfSessionUserId(token, { ...env, PORTAL_PERF_USER: "abc" })).toBeNull();
  });
});
