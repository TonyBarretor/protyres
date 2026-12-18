/**
 * Corrida M (interfaz) — la Agenda de verdad (server component + tarjetas) y sus server actions contra el store JSON en
 * memoria: /portal/hoy redirige, pestañas, tarjetas de cada tipo con su acción principal, tarea libre, la hoja "Agendar"
 * (dos toques → server action con el payload correcto), "¿Cómo te fue?" con el siguiente paso propuesto y "No fui" con
 * motivo y nueva fecha. Solo se reemplazan la sesión, el store, revalidatePath y redirect.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { JsonPortalStore } from "@/lib/portal/store/json-portal-store";
import type { PortalUser } from "@/lib/portal/store/types";
import { scheduleNextAction } from "@/lib/portal/agenda/schedule";
import { comoInicial, comoPayload, comoReducer, hojaEnviar, hojaInicial, hojaReducer } from "@/lib/portal/agenda/hoja";
import { comoTeFue } from "@/lib/portal/agenda/ui";
import { agendaConfig } from "@/lib/portal/agenda/settings";
import { addDays, limaDateKey } from "@/lib/portal/ui/time";
import { atLimaHour } from "@/lib/portal/agenda/fechas";
import { renderServer } from "../_test/render";

const store = JsonPortalStore.memory();
let user: PortalUser;

vi.mock("@/lib/portal/auth/session", async (orig) => ({ ...(await orig<object>()), requireUser: async () => user }));
vi.mock("@/lib/portal/store", () => ({ getPortalStore: async () => store }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  usePathname: () => "/portal/agenda",
}));

const { default: AgendaPage } = await import("./page");
const { default: HoyPage } = await import("../hoy/page");
const actions = await import("./actions");
const { TaskCard } = await import("./TaskCard");

const sp = (v: Record<string, string> = {}) => Promise.resolve(v);
const now = () => new Date();
const dec = (u: string) => decodeURIComponent(u.replace(/\+/g, " "));
const tomorrow = () => limaDateKey(addDays(new Date(), 1));
let ids: Record<string, number>;

async function redirectOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as Error).message.replace(/^redirect /, "");
  }
  throw new Error("no redirigió");
}

beforeAll(async () => {
  user = await store.upsertUser({ nombre: "Frank Prueba", whatsapp: "51900000001", rol: "vendedor" });
  const r = await store.upsertCompanies([
    { ruc: "20100000001", razonSocial: "TRANSPORTES PRISMA SAC" },
    { ruc: "20100000002", razonSocial: "ANCRO SRL" },
    { ruc: "20100000003", razonSocial: "MOVIL BUS SAC" },
    { ruc: "20100000004", razonSocial: "CIVA SAC" },
    { ruc: "20100000005", razonSocial: "SIN DUENO SAC" },
    { ruc: "20100000006", razonSocial: "QUIETA SAC" },
  ]);
  ids = r.ids;
  for (const ruc of ["20100000001", "20100000002", "20100000003", "20100000004", "20100000006"]) await store.setOwner(ids[ruc], user.id);
  await store.addContact({ companyId: ids["20100000001"], nombre: "Carlos Prisma", telefono: "987 654 321" });
  await store.addContact({ companyId: ids["20100000002"], nombre: "Ana Ancro", telefono: "+51 999 888 777" });
  await store.addContact({ companyId: ids["20100000003"], nombre: "Luis Movil", telefono: "01 4567890" });
  const u = { id: user.id, nombre: user.nombre, rol: user.rol };
  const at = (h: string, day = limaDateKey(now())) => atLimaHour(day, h)!;
  const hoy9 = at("09:00");
  // llamar con celular · WhatsApp con celular · correo sin correo (falta) · visita atrasada de ayer · tarea libre
  await scheduleNextAction(store, { companyId: ids["20100000001"], tipo: "llamar", user: u, dueAt: hoy9, origen: "ficha" });
  await scheduleNextAction(store, { companyId: ids["20100000002"], tipo: "whatsapp", user: u, dueAt: hoy9, origen: "ficha" });
  await scheduleNextAction(store, { companyId: ids["20100000003"], tipo: "correo", user: u, dueAt: hoy9, origen: "ficha" });
  await scheduleNextAction(store, { companyId: ids["20100000004"], tipo: "visita", user: u, dueAt: at("10:00", limaDateKey(addDays(now(), -1))), conHora: true, origen: "ficha" });
  await scheduleNextAction(store, { companyId: null, tipo: "libre", user: u, dueAt: hoy9, nota: "Llevar muestras a Prisma", origen: "agenda" });
});

describe("Agenda: entrada y pestañas", () => {
  it("/portal/hoy redirige a /portal/agenda (con su aviso)", async () => {
    expect(await redirectOf(HoyPage({ searchParams: sp() }))).toBe("/portal/agenda");
    expect(await redirectOf(HoyPage({ searchParams: sp({ aviso: "Listo", otro: "x" }) }))).toBe("/portal/agenda?aviso=Listo");
  });

  it("pestañas Hoy (por defecto) · Atrasadas · Esta semana · Hechas · Sugerencias", async () => {
    const html = await renderServer(await AgendaPage({ searchParams: sp() }));
    expect(html).toContain("<h1>Agenda</h1>");
    for (const t of ["Hoy", "Atrasadas", "Esta semana", "Hechas", "Sugerencias"]) expect(html).toContain(`>${t}<`);
    expect(html).toMatch(/<a aria-current="page" href="\/portal\/agenda">Hoy/);
    const atr = await renderServer(await AgendaPage({ searchParams: sp({ tab: "atrasadas" }) }));
    expect(atr).toMatch(/<a aria-current="page" class="pt-tab-alerta" href="\/portal\/agenda\?tab=atrasadas">/);
    expect(atr).toContain("CIVA SAC");
    expect(atr).not.toContain("TRANSPORTES PRISMA SAC");
  });
});

describe("Agenda: tarjetas de cada tipo con UNA acción principal", () => {
  it("llamar → tel:, WhatsApp → wa.me, correo sin correo → Agregar contacto, visita atrasada → ¿Fuiste?, libre → Hecho", async () => {
    const html = await renderServer(await AgendaPage({ searchParams: sp() }));
    const card = (emp: string) => {
      const i = html.indexOf(emp);
      expect(i, emp).toBeGreaterThan(-1);
      const start = html.lastIndexOf("<li", i);
      return html.slice(start, html.indexOf("</li>", html.indexOf("pt-task-acts", i)));
    };
    expect(card("TRANSPORTES PRISMA SAC")).toContain('href="tel:+51987654321"');
    expect(card("TRANSPORTES PRISMA SAC")).toContain(">Llamar<");
    expect(card("ANCRO SRL")).toMatch(/href="https:\/\/wa\.me\/51999888777\?text=[^"]+"[^>]*target="_blank"/);
    expect(card("MOVIL BUS SAC")).toContain(">Agregar contacto<");
    expect(card("MOVIL BUS SAC")).toContain("falta correo");
    expect(card("CIVA SAC")).toContain(">¿Fuiste?<");
    expect(card("CIVA SAC")).toContain("Atrasada · 1 día");
    expect(card("Llevar muestras a Prisma")).toContain(">Hecho<");
    // grupos por tipo con su avance; los botones equivalentes a deslizar están a la vista
    expect(html).toContain("Llamadas");
    expect(html).toMatch(/0 de 1/);
    expect(html.split(">Mañana<").length - 1).toBeGreaterThanOrEqual(5);
    // estados con palabra, y la empresa sin próximo paso con Agendar
    expect(html).toContain(">Hoy<");
    expect(html).toContain("Sin próximo paso");
    expect(html).toMatch(/QUIETA SAC<\/a>.*?Sin próximo paso.*?>Agendar<\/a><\/div><\/li>/);
  });

  it("estado vacío con frase y siguiente paso", async () => {
    const html = await renderServer(await AgendaPage({ searchParams: sp({ tab: "hechas" }) }));
    expect(html).toContain("Aún no registras tareas hechas esta semana.");
  });
});

describe("tarea libre en un toque", () => {
  it("texto + Agregar: queda para hoy y vuelve a la Agenda con el aviso", async () => {
    const f = new FormData();
    f.set("texto", "Imprimir catálogo");
    const to = await redirectOf(actions.tareaLibreAction(f));
    expect(dec(to)).toContain("aviso=Tarea agregada: Imprimir catálogo.");
    const libres = (await store.listNextActions({ userId: user.id, estado: "pendiente" })).filter((a) => a.tipo === "libre");
    expect(libres.map((a) => a.nota)).toContain("Imprimir catálogo");
    expect(limaDateKey(libres.find((a) => a.nota === "Imprimir catálogo")!.dueAt)).toBe(limaDateKey(now()));
  });
  it("sin texto: lo pide", async () => {
    expect(dec(await redirectOf(actions.tareaLibreAction(new FormData())))).toContain("error=Escribe la tarea.");
  });
});

// Corrida U: el día se elige en su chip y se envía con "Agendar" (antes el toque en el día enviaba): el evento "cuando"
// va antes de hojaEnviar; lo que llega al servidor es lo mismo.
describe("hoja Agendar: tipo, día y Agendar → server action", () => {
  it("tipo + Mañana desde Match: agenda la llamada (y asigna la empresa sin dueño)", async () => {
    const s = hojaReducer(hojaReducer(hojaInicial(), { type: "tipo", tipo: "llamar" }), { type: "cuando", cuando: "manana" });
    const p = hojaEnviar(s, { companyId: ids["20100000005"], origen: "match", productCode: "P9001" });
    expect("error" in p).toBe(false);
    const r = await actions.agendarAction(p);
    expect(r).toMatchObject({ ok: true });
    expect(r.text).toContain("La empresa quedó asignada a ti.");
    const [a] = await store.listNextActions({ companyId: ids["20100000005"], estado: "pendiente" });
    expect(a).toMatchObject({ tipo: "llamar", origen: "match", origenRef: "P9001", conHora: false, userId: user.id });
    expect(limaDateKey(a.dueAt)).toBe(tomorrow());
  });

  it("agendar otra cosa a la misma empresa la reemplaza y lo dice", async () => {
    const s = hojaReducer(hojaReducer(hojaReducer(hojaInicial(), { type: "tipo", tipo: "whatsapp" }), { type: "cuando", cuando: "en3" }), { type: "hora", value: "16:30" });
    const r = await actions.agendarAction(hojaEnviar(s, { companyId: ids["20100000005"], origen: "ficha" }));
    expect(r.ok).toBe(true);
    expect(r.text).toContain("Reemplaza: Llamar");
    const pend = await store.listNextActions({ companyId: ids["20100000005"], estado: "pendiente" });
    expect(pend.map((a) => [a.tipo, a.conHora])).toEqual([["whatsapp", true]]);
  });

  it("payload manipulado: no agenda", async () => {
    expect(await actions.agendarAction({ companyId: ids["20100000005"], tipo: "fax", cuando: "hoy", origen: "ficha" })).toMatchObject({ ok: false });
  });
});

describe("¿Cómo te fue?: resultado de un toque con el siguiente propuesto", () => {
  it("la tarjeta abierta muestra los resultados de un toque y Guardar", () => {
    const html = renderToStaticMarkup(
      <TaskCard
        t={{
          key: "na:1",
          tipo: "llamar",
          titulo: "Llamar",
          icono: "📞",
          razonSocial: "PRISMA",
          companyId: 1,
          href: "/portal/empresas/1",
          nota: null,
          hora: null,
          dia: "Hoy",
          estado: { clase: "hoy", texto: "Hoy" },
          intento: null,
          accion: { kind: "ejecutar", href: "tel:+51987654321", label: "Llamar", destino: "+51 987 654 321", externo: false },
          pideResultado: true,
          fuiste: false,
          cerrada: false,
          resultado: null,
        }}
        como={comoTeFue(agendaConfig(), { tipo: "llamar", intento: 1 }, now())}
        motivosNoFui={agendaConfig().motivosNoFui}
        today={limaDateKey(now())}
        nowIso={now().toISOString()}
        abierto="como"
      />,
    );
    expect(html).toContain("¿Cómo te fue?");
    for (const r of ["Contestó", "No contestó", "Número equivocado", "Pidió que llame después"]) expect(html).toContain(`>${r}<`);
    expect(html).toContain(">Guardar<");
  });

  it("No contestó → Guardar: queda registrada y la siguiente llamada mañana (2.º intento)", async () => {
    const [llamada] = await store.listNextActions({ companyId: ids["20100000001"], estado: "pendiente" });
    const nc = comoTeFue(agendaConfig(), llamada, now()).resultados.find((r) => r.id === "no_contesto")!;
    const payload = comoPayload(`na:${llamada.id}`, comoReducer(comoInicial(), { type: "resultado", r: nc }));
    const r = await actions.completarAction(payload);
    expect(r.ok).toBe(true);
    expect(r.text).toContain("No contestó");
    expect((await store.getNextAction(llamada.id))).toMatchObject({ estado: "hecha", resultado: "no_contesto" });
    const [sig] = await store.listNextActions({ companyId: ids["20100000001"], estado: "pendiente" });
    expect(sig).toMatchObject({ tipo: "llamar", intento: 2 });
    expect(limaDateKey(sig.dueAt)).toBe(tomorrow());
    // y se ve en la Agenda (Esta semana) y en Hechas
    expect(await renderServer(await AgendaPage({ searchParams: sp({ tab: "hechas" }) }))).toContain("No contestó");
  });

  it("Contestó: ofrece completar el sondeo cuando faltan preguntas clave (nunca obligatorio)", async () => {
    const [wa] = await store.listNextActions({ companyId: ids["20100000002"], estado: "pendiente" });
    const res = comoTeFue(agendaConfig(), wa, now()).resultados.find((r) => r.id === "respondio")!;
    const r = await actions.completarAction(comoPayload(`na:${wa.id}`, comoReducer(comoInicial(), { type: "resultado", r: res })));
    expect(r.ok).toBe(true);
    expect(r.sondeo?.href).toBe(`/portal/empresas/${ids["20100000002"]}#sondeo`);
    expect(r.sondeo?.faltan.length).toBeGreaterThan(0);
  });
});

describe("visita: No fui con motivo y nueva fecha", () => {
  it("la cita vieja queda no realizada (historial) y la nueva visita queda agendada", async () => {
    const [visita] = await store.listNextActions({ companyId: ids["20100000004"], estado: "pendiente" });
    const oldAppt = visita.appointmentId!;
    const r = await actions.noFuiAction({ key: `na:${visita.id}`, motivo: "cliente_cancelo", nueva: { cuando: "manana", hora: "11:00" } });
    expect(r.ok).toBe(true);
    expect(r.text).toContain("El cliente canceló");
    expect(await store.getNextAction(visita.id)).toMatchObject({ estado: "no_realizada", motivo: "cliente_cancelo" });
    expect((await store.getAppointment(oldAppt))?.estado).toBe("no_realizada");
    const [nueva] = await store.listNextActions({ companyId: ids["20100000004"], estado: "pendiente" });
    expect(nueva.tipo).toBe("visita");
    expect(nueva.appointmentId).not.toBe(oldAppt);
    expect(nueva.dueAt.getTime()).toBe(atLimaHour(tomorrow(), "11:00")!.getTime());
  });

  it("sin motivo no guarda", async () => {
    expect(await actions.noFuiAction({ key: "na:1", motivo: "" })).toMatchObject({ ok: false, text: "Elige qué pasó." });
  });
});

describe("corrida U: Otra fecha / Reprogramar con hora y nota desde el formulario", () => {
  it("posponer una llamada a mañana 15:00 con la nota editada: la misma tarea con otra fecha, hora y nota", async () => {
    const [t] = await store.listNextActions({ companyId: ids["20100000001"], estado: "pendiente" });
    const r = await actions.posponerAction({ key: `na:${t.id}`, cuando: "manana", hora: "15:00", nota: "Preguntar por el jefe de flota" });
    expect(r).toMatchObject({ ok: true });
    const moved = await store.getNextAction(t.id);
    expect(moved).toMatchObject({ estado: "pendiente", conHora: true, nota: "Preguntar por el jefe de flota", tipo: "llamar" });
    expect(moved!.dueAt.getTime()).toBe(atLimaHour(tomorrow(), "15:00")!.getTime());
    // sin nota en el payload, la nota se conserva
    expect(await actions.posponerAction({ key: `na:${t.id}`, cuando: "en3" })).toMatchObject({ ok: true });
    expect((await store.getNextAction(t.id))?.nota).toBe("Preguntar por el jefe de flota");
  });

  it("reprogramar la visita con nota: la nueva visita (y su cita) llevan la nota", async () => {
    const [v] = await store.listNextActions({ companyId: ids["20100000004"], estado: "pendiente" });
    expect(v.tipo).toBe("visita");
    const r = await actions.reprogramarAction({ key: `na:${v.id}`, cuando: "en3", hora: "11:00", nota: "Llevar catálogo" });
    expect(r).toMatchObject({ ok: true });
    const [nueva] = await store.listNextActions({ companyId: ids["20100000004"], estado: "pendiente" });
    expect(nueva).toMatchObject({ tipo: "visita", nota: "Llevar catálogo" });
    expect((await store.getAppointment(nueva.appointmentId!))?.notas).toBe("Llevar catálogo");
  });
});

describe("visita en la tarjeta: Realizada · No fui · Reprogramar", () => {
  const visita = (fuiste: boolean) => (
    <TaskCard
      t={{
        key: "cita:9",
        tipo: "visita",
        titulo: "Visita",
        icono: "📍",
        razonSocial: "CIVA SAC",
        companyId: 4,
        href: "/portal/empresas/4",
        nota: null,
        hora: "10:00",
        dia: "Hoy",
        estado: { clase: fuiste ? "atrasada" : "hoy", texto: fuiste ? "Atrasada · hoy" : "Hoy" },
        intento: null,
        accion: { kind: "visita", label: fuiste ? "¿Fuiste?" : "Registrar visita" },
        pideResultado: false,
        fuiste,
        cerrada: false,
        resultado: null,
      }}
      como={comoTeFue(agendaConfig(), { tipo: "visita", intento: 1 }, now())}
      motivosNoFui={agendaConfig().motivosNoFui}
      today={limaDateKey(now())}
      nowIso={now().toISOString()}
      abierto="visita"
    />
  );
  it("los tres botones; atrasada pregunta ¿Fuiste?", () => {
    const html = renderToStaticMarkup(visita(false));
    for (const b of ["Realizada", "No fui", "Reprogramar"]) expect(html).toContain(`>${b}<`);
    expect(renderToStaticMarkup(visita(true))).toContain(">¿Fuiste?<");
  });
});

describe("Match Venta: Planificar con tipo para todas", () => {
  it("la pantalla reparte llamadas sin zonas (tope diario) y al confirmar quedan en la Agenda", async () => {
    const { default: PlanPage } = await import("../match/planificar/page");
    const { confirmPlan } = await import("../match/actions");
    const a = ids["20100000006"];
    const b = ids["20100000003"];
    const html = renderToStaticMarkup(await PlanPage({ searchParams: sp({ v: [`${a}:P1`, `${b}:P1`] as unknown as string, tipo: "llamar" }) }));
    expect(html).toContain("Planificar llamadas");
    expect(html).toContain('name="tipo" value="llamar"');
    expect(html).toContain("hasta 15 llamadas por día");
    expect(html).toContain("Confirmar 2 llamadas");
    const f = new FormData();
    f.set("tipo", "llamar");
    f.set("volver", "/portal/match");
    for (const id of [a, b]) {
      f.append("v", `${id}:P1`);
      f.set(`d${id}`, tomorrow());
    }
    f.set(`h${a}`, "10:00");
    const to = dec(await redirectOf(confirmPlan(f)));
    expect(to).toBe("/portal/agenda?aviso=Agendé 2 llamadas.");
    const [pa] = await store.listNextActions({ companyId: a, estado: "pendiente" });
    expect(pa).toMatchObject({ tipo: "llamar", origen: "match", origenRef: "P1", conHora: true });
    expect(pa.dueAt.getTime()).toBe(atLimaHour(tomorrow(), "10:00")!.getTime());
  });
});

describe("Cambiar etapa: Perdido pide el motivo", () => {
  it("sin motivo no cierra; con motivo lo guarda en la oportunidad", async () => {
    const { moveOpportunityStage } = await import("../actions");
    const { opportunity } = await store.openOrCreateOpportunity({ companyId: ids["20100000006"], ownerUserId: user.id, etapa: "prospecto", createdBy: user.id });
    const f = new FormData();
    f.set("opportunityId", String(opportunity.id));
    f.set("etapa", "cerrado_perdido");
    f.set("volver", `/portal/empresas/${ids["20100000006"]}`);
    expect(dec(await redirectOf(moveOpportunityStage(f)))).toContain("error=Elige por qué se perdió.");
    expect((await store.getOpportunity(opportunity.id))?.etapa).toBe("prospecto");
    f.set("motivo", "precio");
    expect(dec(await redirectOf(moveOpportunityStage(f)))).toContain("aviso=Oportunidad perdida (motivo: Precio).");
    expect(await store.getOpportunity(opportunity.id)).toMatchObject({ etapa: "cerrado_perdido", motivoPerdida: "precio" });
  });
});
