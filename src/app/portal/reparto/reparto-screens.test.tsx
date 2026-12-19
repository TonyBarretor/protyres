/**
 * Corrida U (pantallas) — Reparto de cartera de verdad (server components y server actions) contra el store JSON en
 * memoria: solo supervisor y administrador; capacidad editable; proponer (con su explicación por empresa y agrupada por
 * zona), quitar/agregar y confirmar; el aviso al vendedor; deshacer; la selección múltiple de Prospectos y Match Venta
 * con su confirmación ("Asignar a…" / "Liberar"); "Sin contactar" en la Agenda con "Agendar varias" y en el Tablero.
 * Solo se reemplazan la sesión, el store, revalidatePath y redirect. Correo falso: no se envía nada.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import type { PortalUser } from "@/lib/portal/store/types";
import { configureAvisosMailer, type AvisoEmail } from "@/lib/portal/avisos/email";
import { addDays } from "@/lib/portal/ui/time";
import { renderServer } from "../_test/render";

const store = JsonPortalStore.memory();
let user: PortalUser;
let juan: PortalUser;
let frank: PortalUser;
let ids: Record<string, number>;
const mails: AvisoEmail[] = [];

vi.mock("@/lib/portal/auth/session", async (orig) => ({ ...(await orig<object>()), requireUser: async () => user }));
vi.mock("@/lib/portal/store", () => ({ getPortalStore: async () => store }));
vi.mock("@/lib/portal/store/request-memo", () => ({ requestStore: async () => store }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/server", () => ({ after: () => undefined }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  usePathname: () => "/portal/reparto",
}));

const { default: RepartoPage } = await import("./page");
const { default: BloquePage } = await import("./bloque/page");
const actions = await import("./actions");
const { agendarVariasAction } = await import("../agenda/sin-contactar-actions");

const sp = (v: Record<string, string | string[]> = {}) => Promise.resolve(v);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
const dec = (u: string) => decodeURIComponent(u.replace(/\+/g, " "));
async function redirectOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return dec((e as Error).message.replace(/^redirect /, ""));
  }
  throw new Error("no redirigió");
}
const fd = (pairs: [string, string][]) => {
  const f = new FormData();
  for (const [k, v] of pairs) f.append(k, v);
  return f;
};

beforeAll(async () => {
  // reloj fijo: miércoles 16/12/2026 10:00 de Lima, dentro del horario de avisos (7:00–20:00). Con el reloj real, a las
  // 20:49 el aviso al vendedor salía "fuera del horario" y la prueba dependía de la hora a la que corría.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-16T15:00:00Z"));
  configureAvisosMailer(async (m) => {
    mails.push(m);
    return { sent: true, id: `re_${mails.length}` };
  });
  juan = await store.upsertUser({ nombre: "Juan Supervisor", whatsapp: "51900000009", rol: "supervisor" });
  frank = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor", email: "frank@ejemplo.pe" });
  await store.upsertUser({ nombre: "Ana Prueba", whatsapp: "51900000002", rol: "vendedor" });
  ids = (
    await store.upsertCompanies([
      { ruc: "20100000001", razonSocial: "GRANDE ATE SAC", departamento: "LIMA", provincia: "LIMA", distrito: "ATE", unidades: 300 },
      { ruc: "20100000002", razonSocial: "MEDIANA SURCO SAC", departamento: "LIMA", provincia: "LIMA", distrito: "SANTIAGO DE SURCO", unidades: 120 },
      { ruc: "20100000003", razonSocial: "CHICA ATE SAC", departamento: "LIMA", provincia: "LIMA", distrito: "ATE", unidades: 40 },
      { ruc: "20100000004", razonSocial: "AREQUIPA SAC", departamento: "AREQUIPA", unidades: 200 },
      { ruc: "20100000005", razonSocial: "VIEJA DE FRANK SAC", departamento: "LIMA", unidades: 15 },
    ])
  ).ids;
  // una empresa de Frank asignada hace 59 días sin ningún contacto: sin contactar (la sugerencia de liberar a los 60
  // está en cartera/sin-contacto.test.ts)
  await store.setOwner(ids["20100000005"], frank.id);
  await store.addActivity({ companyId: ids["20100000005"], tipo: "nota", texto: "Juan asignó la empresa a Frank Prueba.", data: { evento: "asignacion" }, occurredAt: addDays(new Date(), -59) });
});

afterAll(() => {
  configureAvisosMailer(null);
  vi.useRealTimers();
});

describe("Reparto de cartera", () => {
  it("solo supervisor y administrador (el vendedor no la ve)", async () => {
    user = frank;
    await expect(RepartoPage({ searchParams: sp() })).rejects.toThrow("notFound");
    await expect(BloquePage({ searchParams: sp() })).rejects.toThrow("notFound");
    expect(await redirectOf(actions.guardarCapacidadAction(fd([["vendedorId", String(frank.id)], ["capacidad", "50"]])))).toContain("error=Solo supervisor o administrador");
  });

  it("vendedores con capacidad (por defecto 20), asignadas, sin contactar y lo que les queda; capacidad editable", async () => {
    user = juan;
    const t = text(await renderServer(await RepartoPage({ searchParams: sp() })));
    expect(t).toContain("Reparto de cartera");
    expect(t).toMatch(/Frank Prueba.*Asignadas 1 de 20.*Sin contactar 1.*Le quedan 19/);
    expect(t).toContain("VIEJA DE FRANK SAC · Asignada hace 59 días, sin ningún contacto");
    expect(t).toContain("Referencia: 50 para un vendedor senior.");
    expect(await redirectOf(actions.guardarCapacidadAction(fd([["vendedorId", String(frank.id)], ["capacidad", "0"]])))).toContain("error=La capacidad va de 1 a 1000");
    expect(await redirectOf(actions.guardarCapacidadAction(fd([["vendedorId", String(frank.id)], ["capacidad", "3"]])))).toContain("aviso=Capacidad de Frank Prueba: 3 empresas.");
    expect(text(await renderServer(await RepartoPage({ searchParams: sp() })))).toMatch(/Asignadas 1 de 3.*Le quedan 2/);
  });

  it("proponer: sin pasar la capacidad, con su explicación y agrupada por zona; nada se asigna sin confirmar", async () => {
    user = juan;
    const html = await renderServer(await RepartoPage({ searchParams: sp({ vendedor: String(frank.id), n: "10", dep: "LIMA" }) }));
    const t = text(html);
    expect(t).toContain("Propuesta para Frank Prueba");
    expect(t).toContain("Le quedan 2 de capacidad: propongo 2 de las 10 que pediste.");
    expect(t).toContain("Sin match con el stock · 300 unidades · Ate");
    expect(t).toMatch(/Ate, Lima.*GRANDE ATE SAC.*Santiago De Surco, Lima.*MEDIANA SURCO SAC/);
    expect(t).not.toContain("AREQUIPA SAC");
    // corrida U (fusión con la parte sector): el criterio "Sector" con la lista configurada, sin "Sin clasificar"
    expect(html).toMatch(/<select name="sector"[^>]*>.*Minería.*<\/select>/s);
    expect(html.match(/<select name="sector"[^>]*>.*?<\/select>/s)?.[0] ?? "").not.toContain("Sin clasificar");
    // la tercera queda como alternativa (sin marcar) para cambiar o agregar
    expect(t).toContain("Otras candidatas (1)");
    const casilla = (id: number) => html.match(new RegExp(`<input type="checkbox" form="propuesta-form" name="c"[^>]*value="${id}"/>`))?.[0] ?? "";
    expect(casilla(ids["20100000001"])).toContain("checked");
    expect(casilla(ids["20100000003"])).not.toBe("");
    expect(casilla(ids["20100000003"])).not.toContain("checked");
    expect((await store.getCompany(ids["20100000001"]))!.ownerUserId).toBeNull();
    // buscar y agregar otra a mano
    const busca = text(await renderServer(await RepartoPage({ searchParams: sp({ vendedor: String(frank.id), n: "10", dep: "LIMA", q: "arequipa" }) })));
    expect(busca).toMatch(/AREQUIPA SAC.*Agregar/);
  });

  it("aprobar: al quitar una y pasarse de la capacidad, error; al confirmar, asigna con aviso «Juan te asignó 2 empresas»", async () => {
    user = juan;
    const base: [string, string][] = [
      ["vendedorId", String(frank.id)],
      ["volver", `/portal/reparto?vendedor=${frank.id}`],
      ["criterios", JSON.stringify({ cantidad: 10, departamentos: ["LIMA"] })],
    ];
    const tres = await redirectOf(actions.confirmarRepartoAction(fd([...base, ["c", String(ids["20100000001"])], ["c", String(ids["20100000002"])], ["c", String(ids["20100000003"])]])));
    expect(tres).toContain("error=Frank Prueba tiene capacidad para 2 empresas más y marcaste 3. Quita 1 o sube su capacidad.");
    const ok = await redirectOf(actions.confirmarRepartoAction(fd([...base, ["c", String(ids["20100000001"])], ["c", String(ids["20100000003"])]])));
    expect(ok).toContain("aviso=Asigné 2 empresas a Frank Prueba.");
    expect(ok).toContain("Avisé a Frank por correo.");
    expect(ok).toContain("#repartos");
    expect(mails.at(-1)).toMatchObject({ to: "frank@ejemplo.pe", subject: "Juan te asignó 2 empresas" });
    expect((await store.getCompany(ids["20100000001"]))!.ownerUserId).toBe(frank.id);
    expect((await store.getCompany(ids["20100000002"]))!.ownerUserId).toBeNull();
    const t = text(await renderServer(await RepartoPage({ searchParams: sp() })));
    expect(t).toMatch(/2 empresas a Frank Prueba.*propuesta aprobada por Juan Supervisor.*Lima/);
    expect(t).toContain("Deshacer reparto");
  });

  it("deshacer: las dos vuelven a quedar sin dueño; ya no se ofrece otra vez", async () => {
    user = juan;
    const [r] = await store.listRepartos({ limit: 1 });
    const d = await redirectOf(actions.deshacerRepartoAction(fd([["repartoId", String(r.id)]])));
    expect(d).toContain("aviso=Reparto deshecho: 2 empresas vuelven a quedar sin dueño.");
    expect((await store.getCompany(ids["20100000001"]))!.ownerUserId).toBeNull();
    const t = text(await renderServer(await RepartoPage({ searchParams: sp() })));
    expect(t).toMatch(/Deshecho el .* por Juan Supervisor/);
    expect(t).not.toContain("Deshacer reparto");
  });

  it("liberar con un toque una empresa sin contactar", async () => {
    user = juan;
    const r = await redirectOf(actions.liberarSugeridaAction(fd([["companyId", String(ids["20100000005"])], ["volver", "/portal/reparto"]])));
    expect(r).toContain("aviso=VIEJA DE FRANK SAC quedó sin dueño.");
    expect((await store.getCompany(ids["20100000005"]))!.ownerUserId).toBeNull();
  });
});

describe("selección múltiple: confirmación con recuento, Asignar a… y Liberar", () => {
  it("recuento de sin dueño y con dueño; asigna solo las sin dueño y libera las otras", async () => {
    user = juan;
    await store.setOwner(ids["20100000004"], frank.id);
    const html = await renderServer(await BloquePage({ searchParams: sp({ c: [String(ids["20100000002"]), String(ids["20100000004"])], volver: "/portal?dep=LIMA" }) }));
    const t = text(html);
    expect(t).toContain("2 empresas marcadas : 1 sin dueño y 1 con dueño.");
    expect(t).toContain("Asignar 1 empresa sin dueño");
    expect(t).toContain("Liberar 1 empresa (quedan sin dueño)");
    // corrida U (fusión con la parte etiquetas): la etapa junto al nombre
    expect(t).toMatch(/AREQUIPA SAC Asignada · sin agendar De Frank Prueba/);
    expect(t).toMatch(/MEDIANA SURCO SAC Sin asignar Sin dueño/);
    // desde Match Venta llegan como v=<id>:<código>
    expect(text(await renderServer(await BloquePage({ searchParams: sp({ v: `${ids["20100000002"]}:P0433` }) })))).toContain("1 empresa marcada");
    const a = await redirectOf(actions.bloqueAsignarAction(fd([["c", String(ids["20100000002"])], ["c", String(ids["20100000004"])], ["vendedorId", String(frank.id)], ["volver", "/portal?dep=LIMA"]])));
    expect(a).toMatch(/^\/portal\?dep=LIMA&aviso=Asigné 1 empresa a Frank Prueba\. 1 ya tenía dueño: reasígnala una por una desde su ficha\./);
    expect((await store.getCompany(ids["20100000004"]))!.ownerUserId).toBe(frank.id);
    const l = await redirectOf(actions.bloqueLiberarAction(fd([["c", String(ids["20100000004"])], ["volver", "/portal"]])));
    expect(l).toContain("aviso=Liberé 1 empresa.");
    expect((await store.getCompany(ids["20100000004"]))!.ownerUserId).toBeNull();
  });

  it("Prospectos: casilla «Marcar» y barra solo para supervisor y administrador", async () => {
    const { default: Prospectos } = await import("../page");
    user = juan;
    const html = renderToStaticMarkup(await Prospectos({ searchParams: sp() }));
    expect(html).toContain('form="bloque-form"');
    expect(html).toContain('id="bloque-form"');
    expect(html).toContain('action="/portal/reparto/bloque"');
    user = frank;
    expect(renderToStaticMarkup(await Prospectos({ searchParams: sp() }))).not.toContain("bloque-form");
  });
});

describe("Sin contactar en la Agenda", () => {
  it("grupo con Agendar en cada una y Agendar varias (una llamada por empresa, desde mañana)", async () => {
    const { default: AgendaPage } = await import("../agenda/page");
    const nuevas = (await store.upsertCompanies([{ ruc: "20100000006", razonSocial: "OTRA QUIETA SAC" }, { ruc: "20100000007", razonSocial: "TERCERA QUIETA SAC" }])).ids;
    for (const id of Object.values(nuevas)) {
      await store.setOwner(id, frank.id);
      await store.addActivity({ companyId: id, tipo: "nota", texto: "Juan asignó la empresa a Frank Prueba.", data: { evento: "asignacion" }, occurredAt: addDays(new Date(), -9) });
    }
    user = frank;
    const t = text(await renderServer(await AgendaPage({ searchParams: sp() })));
    expect(t).toMatch(/Sin contactar 2/);
    expect(t).toContain("OTRA QUIETA SAC Asignada hace 9 días, sin ningún contacto");
    expect(t).toContain("Agendar varias (2 llamadas)");
    // no se repiten en "Sin próximo paso"
    expect(t).not.toMatch(/Sin próximo paso \d.*OTRA QUIETA SAC/);
    const r = await redirectOf(agendarVariasAction());
    expect(r).toMatch(/aviso=Agendé 2 llamadas: /);
    expect(text(await renderServer(await AgendaPage({ searchParams: sp() })))).not.toContain("Agendar varias");
  });

  it("Tablero del supervisor: sin contactar por vendedor y enlace a Reparto", async () => {
    const { SinContactarSummary } = await import("../tablero/SinContactarSummary");
    const html = renderToStaticMarkup(
      <SinContactarSummary
        filas={[{ user: { id: 1, nombre: "Frank Prueba" }, empresas: [{ companyId: 9, razonSocial: "QUIETA SAC", ownerUserId: 1, motivo: "nueva", dias: 61, desde: new Date(), sugerirLiberar: true }] }]}
        dias={{ asignacion: 7, actividad: 30, liberar: 60 }}
      />,
    );
    const t = text(html);
    expect(t).toContain("Frank Prueba : 1 sin contactar · 1 para liberar");
    expect(t).toContain("QUIETA SAC Asignada hace 61 días, sin ningún contacto");
    expect(html).toContain('href="/portal/reparto"');
  });
});

describe("Avisos: interruptor del aviso semanal de empresas sin contactar", () => {
  it("se ve en Avisos y se apaga", async () => {
    const { default: AvisosPage } = await import("../avisos/page");
    const { guardarSinContactarAction } = await import("../avisos/sin-contactar-actions");
    const { prefsDe } = await import("@/lib/portal/avisos/prefs");
    user = frank;
    const html = await renderServer(await AvisosPage({ searchParams: sp() }));
    expect(text(html)).toContain("Aviso semanal «Tienes N empresas asignadas sin contactar»");
    expect(await redirectOf(guardarSinContactarAction(fd([])))).toContain("sincontactar_ok=Listo: ya no te aviso");
    expect((await prefsDe(store, frank.id)).sinContactar).toBe(false);
  });
});

describe("estilos", () => {
  it("un enlace con aspecto de botón oscuro («Proponer cartera») se lee: texto blanco sobre fondo oscuro", async () => {
    // pasada en navegador a 390 px: `.pt-shell a { color: inherit }` le ganaba a `.pt-btn-dark` y el enlace quedaba negro sin texto
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const css = readFileSync(path.join(__dirname, "..", "portal.css"), "utf8");
    expect(/\.pt-shell a\.pt-btn-dark\s*\{[^}]*color:\s*#fff/.test(css)).toBe(true);
  });
});
