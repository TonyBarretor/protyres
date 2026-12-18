/**
 * Corrida U, secciones 5.3 a 5.5 — lo que escribe el reparto de cartera (supervisor y administrador):
 *
 *  - aplicarReparto: al confirmar una propuesta (o "Asignar a…" de la selección múltiple) asigna en bloque con la misma
 *    lógica de "Asignar" de la ficha (actions.ts assignCompany): fija el dueño SOLO si la empresa sigue sin dueño
 *    (setOwner con onlyIfOwner null: nunca le quita una empresa a otro vendedor), abre (o pasa al vendedor) la
 *    oportunidad en Prospecto y deja la actividad en el historial (data.evento "asignacion"). Cada una queda
 *    "Asignada · sin agendar". Guarda el reparto (cartera_repartos) y avisa al vendedor por notifyUser ("Juan te asignó
 *    12 empresas"). Nada se asigna si se pasa del límite por operación o, en una propuesta, de la capacidad que le queda.
 *  - deshacerReparto: dentro de cartera.horasDeshacer (24) y solo si NINGUNA de sus empresas tuvo actividad desde el
 *    reparto (actividad de contacto, tarea o cita creada, o cambio de dueño): todas vuelven a quedar sin dueño, como
 *    "Liberar". Entero o nada.
 *  - liberarEmpresas: "Liberar" de la selección múltiple (como releaseCompany de la ficha, en bloque).
 *  - resumenVendedores: capacidad, asignadas, sin contactar y lo que le queda a cada vendedor.
 */
import { canSeeAll } from "../auth/permissions";
import { notifyUser, type NotifyResult } from "../avisos/notify";
import { documento, esc, parrafo, primerNombre, botonAncho } from "../avisos/correos/plantilla";
import { portalBaseUrl } from "../auth/tokens";
import type { CarteraReparto, Company, PortalStore, PortalUser, RepartoOrigen } from "../store/types";
import { capacidadDe, capacidadesGuardadas } from "./capacidad";
import type { CarteraConfig } from "./config";
import { cargarSinContacto, esContacto, type SinContactoEmpresa } from "./sin-contacto";

type Env = Record<string, string | undefined>;
type UserLike = Pick<PortalUser, "id" | "nombre" | "rol" | "activo">;

export interface CarteraDeps {
  now: Date;
  cfg: CarteraConfig;
  env?: Env;
  log?: (m: string) => void;
}

export interface EmpresaRef {
  id: number;
  razonSocial: string;
}

export type AplicarResult =
  | { ok: false; error: string }
  | { ok: true; reparto: CarteraReparto | null; asignadas: EmpresaRef[]; conDueno: EmpresaRef[]; noEncontradas: number; aviso: NotifyResult | null };

const pl = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;
const NO_PERMISO = "Solo supervisor o administrador reparten cartera.";

/** Repartir (proponer, aprobar, asignar o liberar en bloque, deshacer): supervisor y administrador activos. */
export function canRepartir(user: Pick<PortalUser, "id" | "rol" | "activo"> | null | undefined): boolean {
  return canSeeAll(user);
}

/** Puede recibir cartera: vendedor (o supervisor/administrador, que también venden) activo. */
export function puedeRecibir(u: Pick<PortalUser, "rol" | "activo"> | null | undefined): boolean {
  return !!u && u.activo && (u.rol === "vendedor" || u.rol === "supervisor" || u.rol === "admin");
}

const unicos = (ids: number[]) => [...new Set(ids.filter((x) => Number.isSafeInteger(x) && x > 0))];

/** Cuántas empresas tiene asignadas hoy (para la capacidad). */
async function asignadasDe(store: PortalStore, userId: number): Promise<number> {
  return (await store.listOwnedCompanies(userId)).length;
}

function avisoAsignacion(i: { by: UserLike; vendedor: PortalUser; empresas: EmpresaRef[]; env: Env }) {
  const n = i.empresas.length;
  const quien = primerNombre(i.by.nombre);
  const subject = `${quien} te asignó ${pl(n, "empresa", "empresas")}`;
  const base = portalBaseUrl(i.env);
  const agenda = `${base}/portal/agenda`;
  const lista = i.empresas.slice(0, 20).map((e) => e.razonSocial);
  const mas = n > 20 ? `…y ${n - 20} más` : null;
  const text = [`Hola, ${primerNombre(i.vendedor.nombre)}`, "", `${subject}. Aparecen en tu Agenda en "Sin próximo paso": agéndales el primer contacto.`, "", ...lista.map((l) => `• ${l}`), ...(mas ? [mas] : []), "", `Ver la Agenda: ${agenda}`].join("\n");
  const html = documento({
    asunto: subject,
    preheader: `${subject}: agéndales el primer contacto.`,
    saludo: `Hola, ${primerNombre(i.vendedor.nombre)}`,
    subtitulo: subject,
    cuerpo: [parrafo(esc("Aparecen en tu Agenda en «Sin próximo paso»: agéndales el primer contacto.")), parrafo([...lista.map(esc), ...(mas ? [esc(mas)] : [])].join("<br>")), botonAncho(agenda, "Ver la Agenda")].join("\n"),
    pie: `Te llega porque ${esc(i.by.nombre)} repartió cartera en el portal.`,
  });
  return { subject, text, html, push: { title: "Nuevas empresas en tu cartera", body: `${subject}. Agéndales el primer contacto.`, url: "/portal/agenda", tag: "reparto" } };
}

export async function aplicarReparto(
  store: PortalStore,
  i: { by: PortalUser; vendedorId: number; companyIds: number[]; origen: RepartoOrigen; criterios?: Record<string, unknown> | null },
  deps: CarteraDeps,
): Promise<AplicarResult> {
  if (!canRepartir(i.by)) return { ok: false, error: NO_PERMISO };
  const vendedor = await store.getUser(i.vendedorId);
  if (!vendedor || !puedeRecibir(vendedor)) return { ok: false, error: "Elige un vendedor activo." };
  const ids = unicos(i.companyIds);
  if (!ids.length) return { ok: false, error: "No marcaste ninguna empresa." };
  const max = i.origen === "bloque" ? deps.cfg.maxPorOperacion : deps.cfg.maxPorReparto;
  if (ids.length > max) return { ok: false, error: i.origen === "bloque" ? `Se asignan hasta ${max} empresas por operación.` : `Se reparten hasta ${max} empresas a la vez.` };

  const companies = (await store.getCompaniesByIds(ids)).filter((c): c is Company => !!c);
  const byId = new Map(companies.map((c) => [c.id, c]));
  const libres = ids.map((id) => byId.get(id)).filter((c): c is Company => !!c && c.ownerUserId === null);
  if (i.origen === "propuesta") {
    const restante = Math.max(0, capacidadDe(await capacidadesGuardadas(store), vendedor.id, deps.cfg) - (await asignadasDe(store, vendedor.id)));
    if (libres.length > restante) {
      const sobran = libres.length - restante;
      return { ok: false, error: `${vendedor.nombre} tiene capacidad para ${pl(restante, "empresa", "empresas")} más y marcaste ${libres.length}. Quita ${sobran} o sube su capacidad.` };
    }
  }

  const asignadas: EmpresaRef[] = [];
  const conDueno: EmpresaRef[] = [];
  for (const id of ids) {
    const c = byId.get(id);
    if (!c) continue;
    if (c.ownerUserId !== null) {
      conDueno.push({ id: c.id, razonSocial: c.razonSocial });
      continue;
    }
    // como "Asignar" de la ficha: solo si sigue sin dueño (otro pudo tomarla entre la propuesta y la confirmación)
    if (!(await store.setOwner(c.id, vendedor.id, { onlyIfOwner: null }))) {
      conDueno.push({ id: c.id, razonSocial: c.razonSocial });
      continue;
    }
    let { opportunity: opp } = await store.openOrCreateOpportunity({ companyId: c.id, ownerUserId: vendedor.id, etapa: "prospecto", createdBy: i.by.id });
    if (opp.ownerUserId !== vendedor.id) opp = (await store.updateOpportunity(opp.id, { ownerUserId: vendedor.id })) ?? opp;
    await store.addActivity({
      companyId: c.id,
      opportunityId: opp.id,
      userId: i.by.id,
      tipo: "nota",
      texto: `${i.by.nombre} asignó la empresa a ${vendedor.nombre} (${i.origen === "propuesta" ? "reparto de cartera" : "asignación en bloque"}).`,
      canal: "portal",
      occurredAt: deps.now,
      data: { evento: "asignacion", ownerUserId: vendedor.id, previousOwnerUserId: null, reparto: i.origen },
    });
    asignadas.push({ id: c.id, razonSocial: c.razonSocial });
  }
  const noEncontradas = ids.length - companies.length;
  if (!asignadas.length) return { ok: true, reparto: null, asignadas, conDueno, noEncontradas, aviso: null };

  const reparto = await store.addReparto({ vendedorUserId: vendedor.id, createdBy: i.by.id, companyIds: asignadas.map((a) => a.id), origen: i.origen, criterios: i.criterios ?? null, at: deps.now });
  let aviso: NotifyResult | null = null;
  if (vendedor.id !== i.by.id) {
    const env = deps.env ?? (process.env as Env);
    const a = avisoAsignacion({ by: i.by, vendedor, empresas: asignadas, env });
    aviso = await notifyUser(store, vendedor, "reparto", { dedupeKey: `reparto:${reparto.id}`, push: a.push, correo: { subject: a.subject, html: a.html, text: a.text } }, { now: deps.now, env, log: deps.log }).catch((err: unknown) => {
      deps.log?.(`reparto: no pude avisar a ${vendedor.nombre}: ${(err as Error).message}`);
      return null;
    });
  }
  return { ok: true, reparto, asignadas, conDueno, noEncontradas, aviso };
}

/** "Avisé a Frank por el teléfono" / "no le llegó el aviso (fuera de horario)". */
export function avisoTexto(r: NotifyResult | null, nombre: string): string {
  if (!r) return "";
  if (r.ok) return `Avisé a ${primerNombre(nombre)} por ${r.canales.includes("push") ? "el teléfono" : "correo"}.`;
  const why: Record<string, string> = {
    fuera_de_horario: "fuera del horario de avisos",
    dia_sin_avisos: "hoy no recibe avisos",
    sin_canal: "no tiene teléfono activo ni correo",
    tope: "llegó a su tope de avisos de hoy",
    apagado: "los avisos están apagados",
    tipo_apagado: "apagó ese aviso",
  };
  return `No le llegó el aviso a ${primerNombre(nombre)} (${why[r.omitido] ?? r.omitido}): lo verá en su Agenda.`;
}

/** ¿Se puede deshacer entero? (plazo, ya deshecho y actividad de cada empresa desde el reparto). */
export async function revisarDeshacer(store: PortalStore, r: CarteraReparto, now: Date, cfg: CarteraConfig): Promise<{ puede: true } | { puede: false; motivo: string }> {
  if (r.deshechoAt) return { puede: false, motivo: "Ese reparto ya se deshizo." };
  if (now.getTime() - r.createdAt.getTime() > cfg.horasDeshacer * 3600_000) return { puede: false, motivo: `Pasaron más de ${cfg.horasDeshacer} horas desde el reparto: ya no se puede deshacer entero. Libera una por una desde su ficha.` };
  if (!r.companyIds.length) return { puede: false, motivo: "Ese reparto no asignó empresas." };
  const desde = r.createdAt.getTime();
  const [companies, activities, actions, appointments] = await Promise.all([
    store.getCompaniesByIds(r.companyIds),
    store.listActivities({ companyIds: r.companyIds }),
    store.listNextActions({ companyIds: r.companyIds }),
    store.listAppointments({ companyIds: r.companyIds }),
  ]);
  const name = new Map(companies.map((c) => [c.id, c.razonSocial]));
  for (const id of r.companyIds) {
    const c = companies.find((x) => x.id === id);
    if (!c || c.ownerUserId !== r.vendedorUserId) return { puede: false, motivo: `${name.get(id) ?? `La empresa #${id}`} ya cambió de dueño.` };
  }
  const despues = (d: Date) => d.getTime() >= desde;
  const act = activities.find((a) => (despues(a.occurredAt) || despues(a.createdAt)) && esContacto(a));
  if (act) return { puede: false, motivo: `${name.get(act.companyId) ?? "Una empresa"} ya tuvo actividad.` };
  const tarea = actions.find((a) => a.companyId !== null && despues(a.createdAt));
  if (tarea) return { puede: false, motivo: `${name.get(tarea.companyId!) ?? "Una empresa"} ya tiene algo agendado.` };
  const cita = appointments.find((a) => despues(a.createdAt));
  if (cita) return { puede: false, motivo: `${name.get(cita.companyId) ?? "Una empresa"} ya tiene algo agendado.` };
  return { puede: true };
}

export async function deshacerReparto(store: PortalStore, i: { repartoId: number; by: PortalUser }, deps: CarteraDeps): Promise<{ ok: true; liberadas: number; reparto: CarteraReparto } | { ok: false; error: string }> {
  if (!canRepartir(i.by)) return { ok: false, error: NO_PERMISO };
  const r = await store.getReparto(i.repartoId);
  if (!r) return { ok: false, error: "No encuentro ese reparto." };
  const check = await revisarDeshacer(store, r, deps.now, deps.cfg);
  if (!check.puede) return { ok: false, error: r.deshechoAt || check.motivo.startsWith("Pasaron") ? check.motivo : `No se puede deshacer: ${check.motivo}` };
  // primero se marca (dos toques a la vez: uno gana)
  const marked = await store.markRepartoDeshecho(r.id, i.by.id, deps.now);
  if (!marked) return { ok: false, error: "Ese reparto ya se deshizo." };
  let liberadas = 0;
  for (const id of r.companyIds) {
    if (!(await store.setOwner(id, null, { onlyIfOwner: r.vendedorUserId }))) continue;
    const opp = await store.getOpenOpportunity(id);
    if (opp && opp.ownerUserId === r.vendedorUserId) await store.updateOpportunity(opp.id, { ownerUserId: null });
    await store.addActivity({
      companyId: id,
      opportunityId: opp?.id ?? null,
      userId: i.by.id,
      tipo: "nota",
      texto: `${i.by.nombre} deshizo el reparto: la empresa queda sin dueño.`,
      canal: "portal",
      occurredAt: deps.now,
      data: { evento: "reparto_deshecho", repartoId: r.id, previousOwnerUserId: r.vendedorUserId },
    });
    liberadas++;
  }
  const vendedor = await store.getUser(r.vendedorUserId);
  if (vendedor && vendedor.id !== i.by.id && liberadas) {
    const env = deps.env ?? (process.env as Env);
    const subject = `${primerNombre(i.by.nombre)} deshizo el reparto de ${pl(liberadas, "empresa", "empresas")}`;
    const text = `${subject}: ya no están en tu cartera.`;
    await notifyUser(
      store,
      vendedor,
      "reparto",
      {
        dedupeKey: `reparto:${r.id}:deshecho`,
        push: { title: "Cambio en tu cartera", body: text, url: "/portal/agenda", tag: "reparto" },
        correo: { subject, text, html: documento({ asunto: subject, preheader: text, saludo: `Hola, ${primerNombre(vendedor.nombre)}`, cuerpo: parrafo(esc(text)), pie: "Te llega porque tu supervisor cambió tu cartera en el portal." }) },
      },
      { now: deps.now, env, log: deps.log },
    ).catch(() => null);
  }
  return { ok: true, liberadas, reparto: marked };
}

/** "Liberar" en bloque: deja sin dueño las que tenían (con su historial). */
export async function liberarEmpresas(
  store: PortalStore,
  i: { by: PortalUser; companyIds: number[] },
  deps: CarteraDeps,
): Promise<{ ok: true; liberadas: EmpresaRef[]; sinDueno: number; noEncontradas: number } | { ok: false; error: string }> {
  if (!canRepartir(i.by)) return { ok: false, error: NO_PERMISO };
  const ids = unicos(i.companyIds);
  if (!ids.length) return { ok: false, error: "No marcaste ninguna empresa." };
  if (ids.length > deps.cfg.maxPorOperacion) return { ok: false, error: `Se liberan hasta ${deps.cfg.maxPorOperacion} empresas por operación.` };
  const companies = await store.getCompaniesByIds(ids);
  const liberadas: EmpresaRef[] = [];
  let sinDueno = 0;
  for (const c of companies) {
    if (c.ownerUserId === null) {
      sinDueno++;
      continue;
    }
    if (!(await store.setOwner(c.id, null, { onlyIfOwner: c.ownerUserId }))) continue;
    const opp = await store.getOpenOpportunity(c.id);
    if (opp) await store.updateOpportunity(opp.id, { ownerUserId: null });
    await store.addActivity({ companyId: c.id, opportunityId: opp?.id ?? null, userId: i.by.id, tipo: "nota", texto: `${i.by.nombre} liberó la empresa (sin dueño).`, canal: "portal", occurredAt: deps.now, data: { evento: "liberar", previousOwnerUserId: c.ownerUserId } });
    liberadas.push({ id: c.id, razonSocial: c.razonSocial });
  }
  return { ok: true, liberadas, sinDueno, noEncontradas: ids.length - companies.length };
}

export interface FilaVendedor {
  user: PortalUser;
  asignadas: number;
  capacidad: number;
  restante: number;
  sinContactar: SinContactoEmpresa[];
  /** Con 60 días o más sin actividad: se sugiere liberarlas. */
  liberar: SinContactoEmpresa[];
}

/** Por vendedor activo (por nombre): asignadas, capacidad, lo que le queda y sus empresas sin contactar. */
export async function resumenVendedores(store: PortalStore, opts: { now: Date; cfg: CarteraConfig }): Promise<FilaVendedor[]> {
  const [users, owned, caps] = await Promise.all([store.listUsers(), store.listOwnedCompanies(), capacidadesGuardadas(store)]);
  const sin = await cargarSinContacto(store, { now: opts.now, cfg: opts.cfg.sinContacto, companies: owned });
  const count = new Map<number, number>();
  for (const c of owned) count.set(c.ownerUserId!, (count.get(c.ownerUserId!) ?? 0) + 1);
  return users
    .filter((u) => u.activo && u.rol === "vendedor")
    .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"))
    .map((u) => {
      const asignadas = count.get(u.id) ?? 0;
      const capacidad = capacidadDe(caps, u.id, opts.cfg);
      const mias = sin.filter((s) => s.ownerUserId === u.id);
      return { user: u, asignadas, capacidad, restante: Math.max(0, capacidad - asignadas), sinContactar: mias, liberar: mias.filter((s) => s.sugerirLiberar) };
    });
}
