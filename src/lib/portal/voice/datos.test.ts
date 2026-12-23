/**
 * Corrida T, sección 3: datos críticos dictados (RUC, celular, correo, placa) con las transcripciones que suelen llegar
 * de Deepgram (cifras en palabras, grupos, "doble", smart_format con puntos o guiones, letras deletreadas). Inventadas.
 */
import { describe, expect, it } from "vitest";
import { rucCheckDigitOk } from "../companies/manual";
import { correctPart, digitsOf, domainsOf, joinSpokenPhone, writtenContact, nearRucs, nearestPlates, readCelular, readRuc, readSpokenEmail, rucNeighbors, suggestDomain } from "./datos";

/** Un RUC válido con esa base de 10 dígitos. */
const ruc = (base: string) => {
  for (let d = 0; d <= 9; d++) if (rucCheckDigitOk(base + d)) return base + d;
  throw new Error("sin dígito");
};

describe("cifras dictadas", () => {
  it("cifra a cifra, con pausas, doble y triple, agrupadas y como las escribe el smart_format", () => {
    expect(digitsOf("nueve ocho siete, seis cinco cuatro, tres dos uno")).toBe("987654321");
    expect(digitsOf("veinte seis cero doble cero triple cero uno tres")).toBe("20600000013");
    expect(digitsOf("20.600.000.013")).toBe("20600000013");
    expect(digitsOf("987-654-321")).toBe("987654321");
    expect(digitsOf("novecientos ochenta y siete, seiscientos cincuenta y cuatro, trescientos veintiuno")).toBe("987654321");
    expect(digitsOf("el RUC es 20 600 000 013")).toBe("20600000013");
    expect(digitsOf("doble 9 8 7")).toBe("9987");
    expect(digitsOf("eh, nueve, uno, dos")).toBe("912");
  });

  it("junta en el texto un celular dictado en palabras (y deja un número suelto)", () => {
    expect(joinSpokenPhone("Juan Pérez jefe de flota nueve ocho siete seis cinco cuatro tres dos uno")).toBe("Juan Pérez jefe de flota 987654321");
    expect(joinSpokenPhone("tiene dos camiones")).toBe("tiene dos camiones");
  });
});

describe("RUC", () => {
  const good = ruc("2060000001");
  it("11 dígitos, prefijo y dígito verificador", () => {
    expect(readRuc(`veinte seis cero cero cero cero cero cero uno ${good[10]}`)).toMatchObject({ digits: good, ok: true });
    expect(readRuc("2060000001")).toMatchObject({ ok: false, problem: "largo" });
    expect(readRuc("30600000013")).toMatchObject({ ok: false, problem: "prefijo" });
    const bad = good.slice(0, 10) + String((Number(good[10]) + 1) % 10);
    expect(readRuc(bad)).toMatchObject({ ok: false, problem: "verificador" });
  });

  it("si falla por un dígito propone los RUC más cercanos que existen", () => {
    const other = ruc("2060000002");
    const far = ruc("2070000999");
    // un dígito cambiado (Deepgram oyó "seis" por "siete")
    const heard = good.slice(0, 3) + "7" + good.slice(4);
    expect(nearRucs(heard, [good, far])).toEqual([good]);
    // uno de menos (una pausa se comió un cero) y dos vecinos cruzados
    expect(nearRucs(good.slice(0, 4) + good.slice(5), new Set([good, other]))).toContain(good);
    const swapped = good.slice(0, 8) + good[9] + good[8] + good[10];
    if (swapped !== good) expect(nearRucs(swapped, [good])).toEqual([good]);
    expect(rucNeighbors(good).every((r) => rucCheckDigitOk(r))).toBe(true);
  });
});

describe("celular", () => {
  it("9 dígitos que empiezan en 9; sin el 51", () => {
    expect(readCelular("nueve ocho siete seis cinco cuatro tres dos uno")).toMatchObject({ digits: "987654321", ok: true });
    expect(readCelular("+51 987 654 321")).toMatchObject({ digits: "987654321", ok: true });
    expect(readCelular("nueve doble ocho siete seis cinco cuatro tres dos")).toMatchObject({ digits: "988765432", ok: true });
    expect(readCelular("98765432").ok).toBe(false);
    expect(readCelular("887654321").problem).toMatch(/empieza con 9/);
  });
});

describe("correo deletreado", () => {
  it("arroba, punto, guion bajo, letras por su nombre y «a de árbol»", () => {
    expect(readSpokenEmail("juan punto pérez arroba transportes beta punto com punto pe")).toBe("juan.perez@transportesbeta.com.pe");
    expect(readSpokenEmail("jota u a ene guion bajo ele arroba gmail punto com")).toBe("juan_l@gmail.com");
    expect(readSpokenEmail("be de burro ele de lima arroba hotmail punto com")).toBe("bl@hotmail.com");
    expect(readSpokenEmail("compras guion lima arroba zbuss punto pe")).toBe("compras-lima@zbuss.pe");
    expect(readSpokenEmail("el correo es ventas@zbuss.com.pe")).toBe("ventas@zbuss.com.pe");
    expect(readSpokenEmail("juan pérez")).toBeNull();
  });

  it("el correo dentro de un contacto dictado (y el celular en palabras)", () => {
    expect(writtenContact("contacto ZBUSS Juan Pérez jefe de flota nueve ocho siete seis cinco cuatro tres dos uno correo juan punto perez arroba zbuss punto com punto pe")).toBe(
      "contacto ZBUSS Juan Pérez jefe de flota 987654321 juan.perez@zbuss.com.pe",
    );
    expect(writtenContact("Carlos Quispe, gerente, carlos arroba gmail punto com")).toBe("Carlos Quispe, gerente, carlos@gmail.com");
    expect(writtenContact("Ana Ruiz compras ana guion bajo ruiz arroba zbuss.pe")).toBe("Ana Ruiz compras ana_ruiz@zbuss.pe");
    expect(writtenContact("Juan Pérez, 987654321")).toBe("Juan Pérez, 987654321");
  });

  it("sugiere el dominio de los contactos de la empresa o uno común", () => {
    const known = domainsOf(["carlos@zbuss.com.pe", "flota@zbuss.com.pe", null]);
    expect(known).toEqual(["zbuss.com.pe"]);
    expect(suggestDomain("juan@sbus.com.pe", known)).toBe("juan@zbuss.com.pe");
    expect(suggestDomain("juan@zbuss.com.pe", known)).toBeNull();
    expect(suggestDomain("juan@gmial.com", known)).toBe("juan@gmail.com");
    expect(suggestDomain("juan@otraempresa.pe", known)).toBeNull();
  });
});

describe("placa contra la flota", () => {
  it("propone la más cercana (una letra o cifra; B/V suenan igual)", () => {
    const fleet = ["ABC123", "BVX704", "XYZ999"];
    expect(nearestPlates("ABC-128", fleet)).toEqual(["ABC-123"]);
    expect(nearestPlates("VVX-704", fleet)).toEqual(["BVX-704"]);
    expect(nearestPlates("ABC-123", fleet)).toEqual([]);
    expect(nearestPlates("QQQ-000", fleet)).toEqual([]);
  });
});

describe("corregir solo la parte equivocada", () => {
  it("RUC y celular: el final, el inicio o un tramo que solo cabe en un lugar", () => {
    expect(correctPart("ruc", "20600000018", "termina en 13")).toEqual({ ok: true, value: "20600000013" });
    expect(correctPart("ruc", "20600000018", "empieza con 10")).toEqual({ ok: true, value: "10600000018" });
    expect(correctPart("ruc", "20600000018", "20600000013")).toEqual({ ok: true, value: "20600000013" });
    expect(correctPart("celular", "987654321", "los últimos: 9 9")).toEqual({ ok: true, value: "987654399" });
    expect(correctPart("celular", "987654321", "6 5 5")).toEqual({ ok: true, value: "987655321" });
    // un tramo que podría ir en varios sitios: se pide entero
    expect(correctPart("celular", "987654321", "1")).toEqual({ ok: false, reason: "ambiguo" });
  });

  it("correo: el dominio o lo de antes de la arroba", () => {
    expect(correctPart("correo", "juan@sbus.pe", "@zbuss.com.pe")).toEqual({ ok: true, value: "juan@zbuss.com.pe" });
    expect(correctPart("correo", "juan@sbus.pe", "zbuss.pe")).toEqual({ ok: true, value: "juan@zbuss.pe" });
    expect(correctPart("correo", "juan@zbuss.pe", "jperez")).toEqual({ ok: true, value: "jperez@zbuss.pe" });
    expect(correctPart("correo", "juan@zbuss.pe", "carlos arroba zbuss punto pe")).toEqual({ ok: true, value: "carlos@zbuss.pe" });
  });

  it("placa: las letras o las cifras", () => {
    expect(correctPart("placa", "ABC-128", "123")).toEqual({ ok: true, value: "ABC-123" });
    expect(correctPart("placa", "ABC-128", "abd")).toEqual({ ok: true, value: "ABD-128" });
    expect(correctPart("placa", "ABC-128", "X1Y-234")).toEqual({ ok: true, value: "X1Y-234" });
  });
});
