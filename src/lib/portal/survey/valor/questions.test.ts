/**
 * Corrida N — validación en servidor de cada paso de la encuesta de valor (questions.ts).
 */
import { describe, expect, it } from "vitest";
import { loadValorConfig } from "./config";
import {
  allowedStep,
  MAX_VALOR_FIELDS,
  maxValorChars,
  missingRequired,
  normCelular,
  orderedAttributes,
  parseEmpresaTexto,
  parseValorStep,
  resumeStep,
  shuffledOrder,
  STEP_FIELDS,
  valorFormTooLarge,
} from "./questions";

const cfg = loadValorConfig({ force: true });
const MAX = cfg.limites.maxTextoCorto;
const ATTR = cfg.atributos.map((a) => a.id);

function form(entries: [string, string][]): FormData {
  const f = new FormData();
  for (const [k, v] of entries) f.append(k, v);
  return f;
}
const MAS = ["precio", "stock", "credito"];

describe("pregunta 2 (lo MÁS importante): exactamente 3, obligatoria", () => {
  it("3 conocidos: ok", () => {
    const r = parseValorStep(2, form(MAS.map((m) => ["mas", m])), {}, cfg);
    expect(r).toEqual({ ok: true, patch: { mas: MAS } });
  });
  it("0, 2 o 4: error de cantidad (no se puede saltar)", () => {
    for (const n of [0, 2, 4]) {
      const r = parseValorStep(2, form(ATTR.slice(0, n).map((m) => ["mas", m])), {}, cfg);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors).toEqual(["mas_cantidad"]);
    }
  });
  it("repetidos cuentan una vez (3 casillas con 2 ids distintos = 2)", () => {
    const r = parseValorStep(2, form([["mas", "precio"], ["mas", "precio"], ["mas", "stock"]]), {}, cfg);
    expect(r.ok).toBe(false);
  });
  it("id desconocido: rechazado", () => {
    const r = parseValorStep(2, form([["mas", "precio"], ["mas", "stock"], ["mas", "inventado"]]), {}, cfg);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual(["mas_desconocido"]);
  });
  it("decenas de casillas: rechazado sin mirar", () => {
    const r = parseValorStep(2, form(Array.from({ length: 60 }, () => ["mas", "precio"] as [string, string])), {}, cfg);
    expect(r.ok).toBe(false);
  });
  it("cambiar la 2 quita de la 3 lo que ahora es 'más' y las notas de lo que dejó de serlo", () => {
    const r = parseValorStep(2, form([["mas", "precio"], ["mas", "marca"], ["mas", "entrega"]]), { mas: MAS, menos: ["marca", "documentos"], notas: { precio: 4, stock: 2, credito: 5 } }, cfg);
    expect(r).toEqual({ ok: true, patch: { mas: ["precio", "marca", "entrega"], menos: ["documentos"], notas: { precio: 4 } } });
  });
});

describe("pregunta 3 (lo MENOS importante): hasta 2, nunca uno de la 2", () => {
  it("2 distintos de la 2: ok; ninguno: se borra (opcional)", () => {
    expect(parseValorStep(3, form([["menos", "marca"], ["menos", "documentos"]]), { mas: MAS }, cfg)).toEqual({ ok: true, patch: { menos: ["marca", "documentos"] } });
    expect(parseValorStep(3, form([]), { mas: MAS }, cfg)).toEqual({ ok: true, patch: { menos: null } });
  });
  it("3: error de máximo", () => {
    const r = parseValorStep(3, form([["menos", "marca"], ["menos", "documentos"], ["menos", "servicio"]]), { mas: MAS }, cfg);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual(["menos_max"]);
  });
  it("uno de los elegidos en la 2: error (sin repetir entre más y menos)", () => {
    const r = parseValorStep(3, form([["menos", "precio"]]), { mas: MAS }, cfg);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual(["menos_repetido"]);
  });
  it("id desconocido: rechazado", () => {
    const r = parseValorStep(3, form([["menos", "x"]]), { mas: MAS }, cfg);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual(["menos_desconocido"]);
  });
});

describe("pregunta 4: notas 1–5 solo de los atributos de la 2", () => {
  it("notas de sus 3 (o de algunas): ok", () => {
    expect(parseValorStep(4, form([["nota_precio", "5"], ["nota_stock", "1"], ["nota_credito", "3"]]), { mas: MAS }, cfg)).toEqual({ ok: true, patch: { notas: { precio: 5, stock: 1, credito: 3 } } });
    expect(parseValorStep(4, form([["nota_precio", "4"]]), { mas: MAS }, cfg)).toEqual({ ok: true, patch: { notas: { precio: 4 } } });
    expect(parseValorStep(4, form([]), { mas: MAS }, cfg)).toEqual({ ok: true, patch: { notas: null } });
  });
  it("nota de un atributo que no eligió, desconocido o fuera de 1–5: error", () => {
    for (const e of [[["nota_marca", "3"]], [["nota_zzz", "3"]], [["nota_precio", "0"]], [["nota_precio", "6"]], [["nota_precio", "x"]]] as [string, string][][]) {
      const r = parseValorStep(4, form(e), { mas: MAS }, cfg);
      expect(r.ok, JSON.stringify(e)).toBe(false);
    }
  });
});

describe("preguntas de una opción y textos", () => {
  it("cargo conocido; 'otro' guarda su texto recortado; otro cargo borra el texto", () => {
    expect(parseValorStep(1, form([["cargo", "otro"], ["cargoOtro", "  Jefe   de\nalmacén  "]]), {}, cfg)).toEqual({ ok: true, patch: { cargo: "otro", cargoOtro: "Jefe de almacén" } });
    expect(parseValorStep(1, form([["cargo", "dueno"], ["cargoOtro", "x"]]), {}, cfg)).toEqual({ ok: true, patch: { cargo: "dueno", cargoOtro: null } });
    expect(parseValorStep(1, form([["cargo", "presidente"]]), {}, cfg).ok).toBe(false);
    expect(parseValorStep(1, form([]), {}, cfg)).toEqual({ ok: true, patch: { cargo: null, cargoOtro: null } });
  });
  it("textos a maxTextoCorto", () => {
    const r = parseValorStep(10, form([["extranaria", "a".repeat(MAX * 3)]]), {}, cfg);
    expect(r.ok && r.patch.extranaria!.length).toBe(MAX);
    const r6 = parseValorStep(6, form([["competidores", "b".repeat(MAX + 50)]]), {}, cfg);
    expect(r6.ok && r6.patch.competidores!.length).toBe(MAX);
  });
  it("primera vez, participación, mide: ids desconocidos rechazados", () => {
    expect(parseValorStep(5, form([["primeraVez", "soborno"]]), {}, cfg).ok).toBe(false);
    expect(parseValorStep(7, form([["participacion", "todo"]]), {}, cfg).ok).toBe(false);
    expect(parseValorStep(11, form([["mide", "regla"]]), {}, cfg).ok).toBe(false);
    expect(parseValorStep(5, form([["primeraVez", "otro"], ["primeraVezOtro", "Por un amigo"]]), {}, cfg)).toEqual({ ok: true, patch: { primeraVez: "otro", primeraVezOtro: "Por un amigo" } });
  });
  it("pregunta 6: comparación por fila con mejor/igual/peor; fila o valor desconocido rechazado", () => {
    expect(parseValorStep(6, form([["competidores", "Llantas Lima (Michelin)"], ["comp_precio", "peor"], ["comp_entrega", "mejor"]]), {}, cfg)).toEqual({
      ok: true,
      patch: { competidores: "Llantas Lima (Michelin)", comparacion: { precio: "peor", entrega: "mejor" } },
    });
    expect(parseValorStep(6, form([["comp_calidad", "mejor"]]), {}, cfg).ok).toBe(false);
    expect(parseValorStep(6, form([["comp_precio", "excelente"]]), {}, cfg).ok).toBe(false);
  });
});

describe("pregunta 8: hasta 2, con 'otro'", () => {
  it("2 con otro: ok y guarda el texto; 3: error; desconocido: error", () => {
    expect(parseValorStep(8, form([["masCompra", "precio"], ["masCompra", "otro"], ["masCompraOtro", "Que visiten Arequipa"]]), {}, cfg)).toEqual({
      ok: true,
      patch: { masCompra: ["precio", "otro"], masCompraOtro: "Que visiten Arequipa" },
    });
    expect(parseValorStep(8, form([["masCompra", "precio"], ["masCompraOtro", "x"]]), {}, cfg)).toEqual({ ok: true, patch: { masCompra: ["precio"], masCompraOtro: null } });
    const tres = parseValorStep(8, form([["masCompra", "precio"], ["masCompra", "stock"], ["masCompra", "credito"]]), {}, cfg);
    expect(tres.ok).toBe(false);
    if (!tres.ok) expect(tres.errors).toEqual(["masCompra_max"]);
    expect(parseValorStep(8, form([["masCompra", "regalos"]]), {}, cfg).ok).toBe(false);
  });
});

describe("pregunta 9: NPS 0–10 obligatorio", () => {
  it("0 y 10 valen; vacío, 11, -1 o texto: error", () => {
    expect(parseValorStep(9, form([["nps", "0"]]), {}, cfg)).toEqual({ ok: true, patch: { nps: 0, npsPorque: null } });
    expect(parseValorStep(9, form([["nps", "10"], ["npsPorque", "Buen trato"]]), {}, cfg)).toEqual({ ok: true, patch: { nps: 10, npsPorque: "Buen trato" } });
    for (const v of [null, "11", "-1", "diez", ""]) {
      const r = parseValorStep(9, form(v === null ? [] : [["nps", v]]), {}, cfg);
      expect(r.ok, String(v)).toBe(false);
      if (!r.ok) expect(r.errors).toEqual(["nps"]);
    }
  });
});

describe("cierre", () => {
  it("inspección Sí pide celular válido y guarda nombre y horario; No borra los datos de contacto", () => {
    expect(parseValorStep(11, form([["inspeccion", "si"], ["inspeccionNombre", "Ana"], ["inspeccionCelular", "+51 987 654 321"], ["inspeccionHorario", "mañanas"]]), {}, cfg)).toEqual({
      ok: true,
      patch: { mide: null, inspeccion: "si", inspeccionNombre: "Ana", inspeccionCelular: "987654321", inspeccionHorario: "mañanas" },
    });
    const sin = parseValorStep(11, form([["inspeccion", "si"], ["inspeccionCelular", "123"]]), {}, cfg);
    expect(sin.ok).toBe(false);
    if (!sin.ok) expect(sin.errors).toEqual(["inspeccion_celular"]);
    expect(parseValorStep(11, form([["mide", "km"], ["inspeccion", "no"], ["inspeccionCelular", "987654321"]]), {}, cfg)).toEqual({
      ok: true,
      patch: { mide: "km", inspeccion: "no", inspeccionNombre: null, inspeccionCelular: null, inspeccionHorario: null },
    });
  });
  it("normCelular", () => {
    expect(normCelular("987-654-321")).toBe("987654321");
    expect(normCelular("51987654321")).toBe("987654321");
    expect(normCelular("01 4445555")).toBeNull();
  });
});

describe("cada paso devuelve solo sus claves", () => {
  it("el patch no toca claves de otros pasos (salvo la 2, que limpia 3 y 4)", () => {
    const answers = { mas: MAS, menos: ["marca"], notas: { precio: 3 } };
    const forms: Record<number, [string, string][]> = {
      1: [["cargo", "flota"]], 3: [["menos", "marca"]], 4: [["nota_precio", "2"]], 5: [["primeraVez", "precio"]], 6: [["comp_precio", "igual"]], 7: [["participacion", "casi_todo"]],
      8: [["masCompra", "stock"]], 9: [["nps", "7"]], 10: [["extranaria", "La atención"]], 11: [["mide", "no"]],
    };
    for (const [step, entries] of Object.entries(forms)) {
      const r = parseValorStep(Number(step), form(entries), answers, cfg);
      expect(r.ok, step).toBe(true);
      if (r.ok) for (const k of Object.keys(r.patch)) expect(STEP_FIELDS[Number(step)], `${step}:${k}`).toContain(k);
    }
  });
});

describe("tope del formulario", () => {
  it("un paso normal no es demasiado grande; demasiados campos, un texto enorme o un archivo sí", () => {
    expect(valorFormTooLarge(form([["link", "a".repeat(43)], ["paso", "11"], ["inspeccionNombre", "a".repeat(MAX)], ["inspeccionHorario", "b".repeat(MAX)], ["mide", "km"]]), cfg)).toBe(false);
    expect(valorFormTooLarge(form([["extranaria", "a".repeat(maxValorChars(cfg) + 1)]]), cfg)).toBe(true);
    expect(valorFormTooLarge(form(Array.from({ length: MAX_VALOR_FIELDS + 1 }, (_, i) => [`k${i}`, "x"] as [string, string])), cfg)).toBe(true);
    const f = form([["paso", "1"]]);
    f.set("adjunto", new File(["hola"], "a.txt"));
    expect(valorFormTooLarge(f, cfg)).toBe(true);
  });
  it("paso 0 del general: RUC o razón social a maxEmpresaTexto, vacío es error", () => {
    expect(parseEmpresaTexto(form([["empresa", "  20999999901 "]]), cfg)).toEqual({ ok: true, texto: "20999999901" });
    expect(parseEmpresaTexto(form([["empresa", "x".repeat(500)]]), cfg)).toEqual({ ok: true, texto: "x".repeat(cfg.limites.maxEmpresaTexto) });
    expect(parseEmpresaTexto(form([["empresa", " "]]), cfg).ok).toBe(false);
  });
});

describe("orden aleatorio, retomar y pasos permitidos", () => {
  it("shuffledOrder: permutación de los 12; con otro azar, otro orden", () => {
    const a = shuffledOrder(cfg, () => 0);
    const b = shuffledOrder(cfg, (n) => n - 1);
    expect([...a].sort()).toEqual([...ATTR].sort());
    expect(a).not.toEqual(b);
  });
  it("orderedAttributes: respeta el orden guardado y agrega al final los atributos nuevos", () => {
    const orden = [...ATTR].reverse().slice(0, 10);
    const out = orderedAttributes({ orden: [...orden, "ya_no_existe"] }, cfg).map((a) => a.id);
    expect(out.slice(0, 10)).toEqual(orden);
    expect(out).toHaveLength(12);
  });
  it("retomar: el siguiente al último guardado; si falta la 2, la 2", () => {
    expect(resumeStep({ paso: 0, answers: {} }, cfg)).toBe(1);
    expect(resumeStep({ paso: 4, answers: { mas: MAS } }, cfg)).toBe(5);
    expect(resumeStep({ paso: 11, answers: { mas: MAS } }, cfg)).toBe(9);
    expect(missingRequired({ mas: MAS, nps: 0 }, cfg)).toBeNull();
  });
  it("allowedStep: no se adelanta por la URL", () => {
    expect(allowedStep(9, { paso: 2, answers: { mas: MAS } }, cfg)).toBe(3);
    expect(allowedStep(2, { paso: 6, answers: { mas: MAS } }, cfg)).toBe(2);
    expect(allowedStep(99, { paso: 6, answers: { mas: MAS } }, cfg)).toBe(7);
  });
});
