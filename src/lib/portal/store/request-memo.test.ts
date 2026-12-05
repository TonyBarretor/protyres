import { describe, expect, it } from "vitest";
import { memoReads } from "./request-memo";

function fake() {
  const calls: string[] = [];
  let preguntas = [] as { id: number }[];
  return {
    calls,
    store: {
      async getCompany(id: number) {
        calls.push(`getCompany:${id}`);
        return { id, nombre: "X", at: new Date(0) };
      },
      async listSondeoPreguntas() {
        calls.push("listSondeoPreguntas");
        return preguntas;
      },
      async seedSondeoPreguntas(n: number) {
        calls.push("seed");
        preguntas = Array.from({ length: n }, (_, i) => ({ id: i + 1 }));
        return n;
      },
      async listActivities() {
        calls.push("listActivities");
        return [];
      },
      async failing() {
        throw new Error("x");
      },
    },
  };
}

describe("memoReads (corrida R: una lectura no sale dos veces en la misma petición)", () => {
  it("las mismas lecturas con los mismos argumentos comparten una consulta; cada quien recibe su copia", async () => {
    const { store, calls } = fake();
    const s = memoReads(store);
    const [a, b, c] = await Promise.all([s.getCompany(1), s.getCompany(1), s.getCompany(2)]);
    expect(calls).toEqual(["getCompany:1", "getCompany:2"]);
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    expect(a.at).toBeInstanceOf(Date);
    a.nombre = "cambiado";
    expect((await s.getCompany(1)).nombre).toBe("X");
    expect(c.id).toBe(2);
  });

  it("una escritura vacía la memoria: lo leído después sale de la base", async () => {
    const { store, calls } = fake();
    const s = memoReads(store);
    expect(await s.listSondeoPreguntas()).toEqual([]);
    await s.seedSondeoPreguntas(2);
    expect(await s.listSondeoPreguntas()).toHaveLength(2);
    expect(calls).toEqual(["listSondeoPreguntas", "seed", "listSondeoPreguntas"]);
  });

  it("un error no queda guardado", async () => {
    let n = 0;
    const s = memoReads({
      async getCompany() {
        n++;
        if (n === 1) throw new Error("caída");
        return { id: 1 };
      },
    });
    await expect(s.getCompany()).rejects.toThrow("caída");
    await expect(s.getCompany()).resolves.toEqual({ id: 1 });
  });
});
