/**
 * Corrida P — /portal/sondeo/preguntas (página real y sus acciones) con el store JSON en memoria: solo supervisor y
 * administrador (página y cada acción, en el servidor); crear, editar, ordenar, marcar clave, desactivar sin perder
 * respuestas, en los tres juegos; y el enlace desde la ficha solo para quien puede.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import type { PortalUser } from "@/lib/portal/store/types";
import { ensureSondeoPreguntas } from "@/lib/portal/sondeo/estado";

const store = JsonPortalStore.memory();
let user: PortalUser;

vi.mock("@/lib/portal/auth/session", async (orig) => ({ ...(await orig<object>()), requireUser: async () => user }));
vi.mock("@/lib/portal/store", () => ({ getPortalStore: async () => store }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");

async function render(sp: Record<string, string> = {}): Promise<string> {
  const { default: Page } = await import("./page");
  return renderToStaticMarkup(await Page({ searchParams: Promise.resolve(sp) }));
}

async function act(fn: (f: FormData) => Promise<void>, fields: Record<string, string | number>): Promise<string> {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, String(v));
  try {
    await fn(f);
  } catch (e) {
    const m = /^redirect:(.*)$/.exec((e as Error).message);
    if (m) return decodeURIComponent(m[1].replace(/\+/g, " "));
    throw e;
  }
  throw new Error("la acción no redirigió");
}

let admin: PortalUser;
let sup: PortalUser;
let vendedor: PortalUser;
let tecnico: PortalUser;
let companyId: number;

beforeAll(async () => {
  admin = await store.upsertUser({ nombre: "Ana Admin", whatsapp: "51900000201", rol: "admin" });
  sup = await store.upsertUser({ nombre: "Sara Supervisora", whatsapp: "51900000202", rol: "supervisor" });
  vendedor = await store.upsertUser({ nombre: "Frank Vendedor", whatsapp: "51900000203", rol: "vendedor" });
  tecnico = await store.upsertUser({ nombre: "Tito Técnico", whatsapp: "51900000204", rol: "tecnico" });
  const up = await store.upsertCompanies([{ ruc: "20710000001", razonSocial: "PREGUNTAS PRUEBA SAC", unidades: 4 }]);
  companyId = up.ids["20710000001"]!;
  await ensureSondeoPreguntas(store);
});

const byTexto = async (texto: string) => (await store.listSondeoPreguntas({ incluirInactivas: true })).find((p) => p.texto === texto)!;

describe("permiso en el servidor", () => {
  it("vendedor y técnico: la página da 404 y las acciones no cambian nada", async () => {
    const { crearPreguntaAction, activarPreguntaAction } = await import("./actions");
    for (const u of [vendedor, tecnico]) {
      user = u;
      await expect(render()).rejects.toThrow("notFound");
      expect(await act(crearPreguntaAction, { juego: "principal", texto: "Intrusa", tipo: "texto" })).toContain("error=Las preguntas del sondeo las edita el supervisor o el administrador.");
      const medidas = await byTexto("Medidas que usan");
      expect(await act(activarPreguntaAction, { preguntaId: medidas.id, on: "0" })).toContain("error=");
    }
    expect((await store.listSondeoPreguntas({ incluirInactivas: true })).some((p) => p.texto === "Intrusa")).toBe(false);
    expect((await byTexto("Medidas que usan")).activa).toBe(true);
  });

  it("supervisor y administrador ven los tres juegos", async () => {
    user = sup;
    const t = text(await render());
    expect(t).toContain("Preguntas del sondeo");
    expect(t).toContain("Sondeo principal (flotas) Revendedores Guion para la oficina");
    expect(t).toContain("Medidas que usan Medida de llanta clave");
    user = admin;
    const ofi = text(await render({ juego: "oficina" }));
    expect(ofi).toContain("¿Dónde guardan las unidades?");
    expect(ofi).not.toContain("Medidas que usan");
    expect(text(await render({ juego: "revendedor" }))).toContain("¿Qué marcas mueve? Marca clave");
  });
});

describe("editar las preguntas", () => {
  it("crear (al final de su juego), editar, subir y bajar, marcar clave", async () => {
    user = sup;
    const { crearPreguntaAction, editarPreguntaAction, moverPreguntaAction, clavePreguntaAction } = await import("./actions");
    expect(await act(crearPreguntaAction, { juego: "revendedor", texto: "¿Tiene almacén propio?", tipo: "opcion", opciones: "Sí\nNo", esClave: "1" })).toContain("aviso=Pregunta agregada al final.");
    let rev = await store.listSondeoPreguntas({ juego: "revendedor" });
    expect(rev.map((p) => p.texto)).toEqual(["¿Qué marcas mueve?", "Volumen mensual", "¿Qué zona atiende?", "¿Tiene almacén propio?"]);
    const nueva = rev[3];
    expect(nueva).toMatchObject({ tipo: "opcion", opciones: ["Sí", "No"], esClave: true, updatedBy: sup.id });
    expect(await act(crearPreguntaAction, { juego: "revendedor", texto: "x", tipo: "opcion", opciones: "Una" })).toContain("error=Escribe al menos dos opciones");

    await act(editarPreguntaAction, { preguntaId: nueva.id, juego: "revendedor", texto: "¿Tiene almacén?", tipo: "opcion", opciones: "Sí\nNo\nAlquilado", ayuda: "Dónde guarda la mercadería" });
    expect(await store.getSondeoPregunta(nueva.id)).toMatchObject({ texto: "¿Tiene almacén?", opciones: ["Sí", "No", "Alquilado"], ayuda: "Dónde guarda la mercadería", esClave: false, juego: "revendedor" });

    await act(moverPreguntaAction, { preguntaId: nueva.id, dir: "arriba" });
    await act(moverPreguntaAction, { preguntaId: nueva.id, dir: "arriba" });
    rev = await store.listSondeoPreguntas({ juego: "revendedor" });
    expect(rev.map((p) => p.texto)).toEqual(["¿Qué marcas mueve?", "¿Tiene almacén?", "Volumen mensual", "¿Qué zona atiende?"]);
    await act(moverPreguntaAction, { preguntaId: nueva.id, dir: "abajo" });
    expect((await store.listSondeoPreguntas({ juego: "revendedor" })).map((p) => p.texto)[2]).toBe("¿Tiene almacén?");
    expect(await act(moverPreguntaAction, { preguntaId: rev[0].id, dir: "arriba" })).toContain("aviso=Ya es la primera.");

    await act(clavePreguntaAction, { preguntaId: nueva.id, on: "1" });
    expect((await store.getSondeoPregunta(nueva.id))?.esClave).toBe(true);
    // el principal no se tocó
    expect((await store.listSondeoPreguntas({ juego: "principal" }))[0].texto).toBe("Medidas que usan");
  });

  it("desactivar no borra respuestas; cambiar el tipo de una pregunta con respuestas no se permite", async () => {
    user = admin;
    const { activarPreguntaAction, editarPreguntaAction } = await import("./actions");
    const prov = await byTexto("¿A quién le compran hoy?");
    await store.addSondeoRespuestas([{ companyId, preguntaId: prov.id, valor: { tipo: "texto", texto: "Neumáticos Lima" }, origen: "portal", userId: vendedor.id }]);
    expect(await act(activarPreguntaAction, { preguntaId: prov.id, on: "0" })).toContain("aviso=Pregunta desactivada: ya no se pregunta, y sus respuestas se conservan.");
    expect((await store.listSondeoPreguntas({ juego: "principal" })).some((p) => p.id === prov.id)).toBe(false);
    expect(await store.listSondeoRespuestas(companyId)).toHaveLength(1);
    const t = text(await render());
    expect(t).toContain("¿A quién le compran hoy? Texto corto clave desactivada");
    expect(t).toContain("1 empresa respondió");
    expect(await act(editarPreguntaAction, { preguntaId: prov.id, juego: "principal", texto: "¿A quién le compran hoy?", tipo: "marca" })).toContain("error=Esa pregunta ya tiene una respuesta");
    await act(activarPreguntaAction, { preguntaId: prov.id, on: "1" });
    expect((await store.getSondeoPregunta(prov.id))?.activa).toBe(true);
  });

  it("el enlace al editor aparece en la ficha solo para supervisor y administrador", async () => {
    vi.doMock("../../empresas/[id]/SurveyBlock", () => ({ SurveyBlock: () => null }));
    vi.doMock("../../_components/CreditBlock", () => ({ CreditBlock: () => null }));
    const { default: Ficha } = await import("../../empresas/[id]/page");
    const html = async () => renderToStaticMarkup(await Ficha({ params: Promise.resolve({ id: String(companyId) }), searchParams: Promise.resolve({}) }));
    user = sup;
    expect(await html()).toContain('href="/portal/sondeo/preguntas"');
    user = vendedor;
    expect(await html()).not.toContain('href="/portal/sondeo/preguntas"');
  });
});
