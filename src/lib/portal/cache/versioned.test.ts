import { beforeEach, describe, expect, it } from "vitest";
import { cachedVersioned, invalidateVersioned } from "./versioned";

describe("corrida R — caché con versión", () => {
  beforeEach(() => invalidateVersioned());

  it("lee una vez mientras la versión no cambia, y otra vez cuando cambia", async () => {
    let version = "1";
    let loads = 0;
    const src = { name: "t", version: async () => version, load: async () => ++loads };
    expect(await cachedVersioned(src)).toBe(1);
    expect(await cachedVersioned(src)).toBe(1);
    version = "2";
    expect(await cachedVersioned(src)).toBe(2);
    expect(loads).toBe(2);
  });

  it("dos lecturas a la vez comparten la carga; invalidar la suelta", async () => {
    let loads = 0;
    const src = { name: "u", key: "a", version: async () => "v", load: async () => (await new Promise((r) => setTimeout(r, 5)), ++loads) };
    expect(await Promise.all([cachedVersioned(src), cachedVersioned(src)])).toEqual([1, 1]);
    invalidateVersioned("u");
    expect(await cachedVersioned(src)).toBe(2);
  });

  it("una carga que falla no queda guardada", async () => {
    let fail = true;
    const src = { name: "f", version: async () => "v", load: async () => { if (fail) throw new Error("x"); return 9; } };
    await expect(cachedVersioned(src)).rejects.toThrow("x");
    fail = false;
    expect(await cachedVersioned(src)).toBe(9);
  });
});
