/**
 * Corrida S — tarjeta "Correos" de Avisos: preferencias del usuario (Tu día, cierre, línea de cierre, WhatsApp en una
 * línea, también por correo, días sin avisos con domingo por defecto) y, solo para el administrador, los valores
 * generales. Y la lectura de los formularios (casillero sin marcar = false; números y hora validados).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { hasTechText } from "@/lib/guard/user-text";
import { AvisosSchema } from "@/lib/portal/avisos/config";
import { generalesDesdeForm, prefsCorreoDesdeForm } from "@/lib/portal/avisos/correos/form";
import { setAvisosGenerales, setPrefs, prefsDe, avisosGenerales } from "@/lib/portal/avisos/prefs";
import { JsonPortalStore } from "@/lib/portal/store";
import type { PortalUser } from "@/lib/portal/store/types";

vi.mock("./correos-actions", () => ({ guardarPrefsCorreoAction: async () => undefined, guardarGeneralesAction: async () => undefined }));
const { CorreosCard } = await import("./CorreosCard");

const generales = AvisosSchema.parse({});
const base: PortalUser = { id: 1, nombre: "Frank", whatsapp: "51900000001", rol: "vendedor", activo: true, createdAt: new Date(), email: "frank@ejemplo.pe" };
const visible = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/g, " ").replace(/\s+/g, " ");

async function render(user: PortalUser, sp: Record<string, string> = {}) {
  return renderToStaticMarkup(await CorreosCard({ user, prefs: generales.prefs, generales, searchParams: sp }));
}

describe("CorreosCard", () => {
  it("vendedor: sus preferencias con domingo marcado por defecto; sin los valores generales", async () => {
    const html = await render(base);
    const t = visible(html);
    expect(t).toContain("Llegan a frank@ejemplo.pe");
    for (const n of ["correoManana", "correoCierre", "cierreSiTodoHecho", "whatsappCorto", "tambienPorCorreo"]) expect(html).toContain(`name="${n}"`);
    const input = (re: RegExp) => html.match(new RegExp(`<input[^>]*${re.source}[^>]*>`))?.[0] ?? "";
    expect(input(/name="correoManana"/)).toContain('checked=""');
    expect(input(/aria-label="domingo"/)).toContain('checked=""');
    expect(input(/aria-label="lunes"/)).not.toContain("checked");
    expect(html).not.toContain("Valores generales");
    expect(html).not.toContain('name="activo"');
    expect(hasTechText(t)).toBe(false);
  });

  it("sin correo: lo dice (le queda el resumen por WhatsApp); mensaje de guardado", async () => {
    const t = visible(await render({ ...base, email: null }, { correos_ok: "Listo: guardé tus preferencias de correo." }));
    expect(t).toContain("No tienes correo registrado");
    expect(t).toContain("resumen por WhatsApp");
    // corrida U: cada usuario carga su correo en "Mi correo" (antes decía "pídeselo al administrador")
    expect(t).toContain("escríbelo en Mi correo");
    expect(t).not.toContain("pídeselo al administrador");
    expect(t).toContain("Listo: guardé tus preferencias de correo.");
  });

  it("administrador: interruptor general, hora del cierre (con el desfase de Vercel), topes, días para resaltar y preferencias por defecto", async () => {
    const html = await render({ ...base, rol: "admin" });
    const t = visible(html);
    expect(t).toContain("Valores generales (administrador)");
    for (const n of ["activo", "semanal", "horaCierre", "topeCorreosDia", "topePushDia", "diasAtrasoEscalar", "def_correoManana", "def_dia"]) expect(html).toContain(`name="${n}"`);
    expect(html).toContain('value="18:00"');
    expect(t).toContain("hasta 59 minutos");
    expect(hasTechText(t)).toBe(false);
  });
});

describe("formularios de Correos", () => {
  const fd = (pairs: [string, string][]) => {
    const f = new FormData();
    for (const [k, v] of pairs) f.append(k, v);
    return f;
  };

  it("preferencias: casillero sin marcar = false; días válidos y sin repetir", async () => {
    const patch = prefsCorreoDesdeForm(fd([["correoCierre", "1"], ["dia", "0"], ["dia", "6"], ["dia", "6"], ["dia", "9"]]));
    expect(patch).toEqual({ correoManana: false, correoCierre: true, cierreSiTodoHecho: false, whatsappCorto: false, tambienPorCorreo: false, diasSinAvisos: [0, 6] });
    const store = JsonPortalStore.memory();
    await setPrefs(store, 5, patch);
    expect(await prefsDe(store, 5)).toMatchObject({ correoManana: false, correoCierre: true, diasSinAvisos: [0, 6], calendario: "invitaciones" });
  });

  it("valores generales: hora y números validados; se guardan sin tocar lo de las otras tarjetas", async () => {
    expect(() => generalesDesdeForm(fd([["horaCierre", "6 pm"]]))).toThrow(/Hora del cierre/);
    expect(() => generalesDesdeForm(fd([["horaCierre", "18:00"], ["topeCorreosDia", "-1"], ["topePushDia", "12"], ["diasAtrasoEscalar", "5"]]))).toThrow(/Correos de Agenda por día/);
    const patch = generalesDesdeForm(fd([["activo", "1"], ["horaCierre", "17:30"], ["topeCorreosDia", "3"], ["topePushDia", "12"], ["diasAtrasoEscalar", "7"], ["def_correoManana", "1"], ["def_dia", "0"]]));
    const store = JsonPortalStore.memory();
    await setAvisosGenerales(store, { prefs: { calendario: "suscripcion" } }, 9);
    await setAvisosGenerales(store, patch, 9);
    const g = await avisosGenerales(store);
    expect(g).toMatchObject({ activo: true, semanal: false, horaCierre: "17:30", topeCorreosDia: 3, diasAtrasoEscalar: 7 });
    expect(g.prefs).toMatchObject({ correoManana: true, correoCierre: false, diasSinAvisos: [0], calendario: "suscripcion" });
  });
});
