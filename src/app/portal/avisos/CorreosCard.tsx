/**
 * Corrida S — tarjeta "Correos" de Avisos: el correo de la mañana ("Tu día"), el de cierre ("¿Cómo te fue hoy?"), la
 * línea de cierre cuando registró todo, los días sin avisos (domingo por defecto), "también por correo" y el resumen de
 * WhatsApp en una línea. Para el administrador, además, los valores generales: interruptor general, hora del cierre,
 * topes, días de atraso que se resaltan en el semanal, el semanal y las preferencias por defecto de todos.
 */
import type { AvisosConfig, AvisosPrefs } from "@/lib/portal/avisos/config";
import { DIAS_SEMANA } from "@/lib/portal/avisos/correos/form";
import type { PortalUser } from "@/lib/portal/store/types";
import { Flash } from "../_components/bits";
import { guardarGeneralesAction, guardarPrefsCorreoAction } from "./correos-actions";

export interface AvisosCardProps {
  user: PortalUser;
  prefs: AvisosPrefs;
  generales: AvisosConfig;
  searchParams: Record<string, string | string[] | undefined>;
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const BTN = { minHeight: 44 } as const;
const FILA = { display: "flex", gap: "0.6rem", alignItems: "flex-start", minHeight: 44, padding: "0.35rem 0" } as const;
const CHECK = { width: 22, height: 22, flex: "0 0 auto", marginTop: 2 } as const;

function Casilla({ name, checked, label, ayuda }: { name: string; checked: boolean; label: string; ayuda?: string }) {
  return (
    <label style={FILA}>
      <input type="checkbox" name={name} value="1" defaultChecked={checked} style={CHECK} />
      <span>
        {label}
        {ayuda && (
          <>
            <br />
            <span className="pt-muted pt-small">{ayuda}</span>
          </>
        )}
      </span>
    </label>
  );
}

function Dias({ name, sel }: { name: string; sel: number[] }) {
  return (
    <fieldset style={{ border: 0, padding: 0, margin: "0.4rem 0" }}>
      <legend className="pt-small">Días sin avisos</legend>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem" }}>
        {DIAS_SEMANA.map((d) => (
          <label key={d.id} style={{ display: "inline-flex", alignItems: "center", gap: 4, minHeight: 44, minWidth: 44, padding: "0 0.4rem", border: "1px solid var(--line)", borderRadius: 8 }} title={d.largo}>
            <input type="checkbox" name={name} value={String(d.id)} defaultChecked={sel.includes(d.id)} aria-label={d.largo} />
            {d.corto}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function PrefsCampos({ p, prefijo = "" }: { p: AvisosPrefs; prefijo?: string }) {
  return (
    <>
      <Casilla name={`${prefijo}correoManana`} checked={p.correoManana} label="«Tu día» por la mañana" ayuda="A las 8:00: lo atrasado, lo de hoy con sus botones y lo de mañana. Si no tienes nada, no llega." />
      <Casilla name={`${prefijo}correoCierre`} checked={p.correoCierre} label="«¿Cómo te fue hoy?» al cierre" ayuda="A las 18:00: solo lo de hoy que quedó sin registrar, con un botón por respuesta." />
      <Casilla name={`${prefijo}cierreSiTodoHecho`} checked={p.cierreSiTodoHecho} label="Si registré todo, una línea de cierre con lo hecho" ayuda="Si no, ese día no llega el correo de cierre." />
      <Casilla name={`${prefijo}whatsappCorto`} checked={p.whatsappCorto} label="Resumen de WhatsApp en una línea" ayuda="Si «Tu día» te llegó por correo, el WhatsApp de las 8:00 trae solo el enlace a tu Agenda." />
      <Casilla name={`${prefijo}tambienPorCorreo`} checked={p.tambienPorCorreo} label="También por correo lo que llegue al teléfono" ayuda="Con el teléfono activo, los avisos llegan solo ahí; márcalo para recibirlos además por correo." />
      <Dias name={`${prefijo}dia`} sel={p.diasSinAvisos} />
    </>
  );
}

export async function CorreosCard({ user, prefs, generales, searchParams }: AvisosCardProps) {
  const admin = user.activo && user.rol === "admin";
  const email = (user.email ?? "").trim();
  return (
    <section className="pt-card" aria-labelledby="correos" id="correos-card">
      <h2 id="correos" style={{ marginTop: 0 }}>
        Correos
      </h2>
      <Flash aviso={one(searchParams.correos_ok)} error={one(searchParams.correos_error)} />
      {!generales.activo && (
        <p className="pt-notice" role="status">
          Los recordatorios están apagados para todos (interruptor general).
        </p>
      )}
      <p className="pt-small" style={{ marginTop: 0 }}>
        {email ? (
          <>
            Llegan a <strong>{email}</strong>. Los botones del correo registran sin iniciar sesión (te piden confirmar).
          </>
        ) : (
          <>
            No tienes correo registrado: escríbelo en <a href="#mi-correo">Mi correo</a>. Mientras tanto te llega solo el resumen por WhatsApp.
          </>
        )}
      </p>
      <form action={guardarPrefsCorreoAction}>
        <PrefsCampos p={prefs} />
        <p className="pt-muted pt-small">Como máximo {generales.topeCorreosDia} correos de Agenda al día.</p>
        <button className="pt-btn" type="submit" style={BTN}>
          Guardar
        </button>
      </form>

      {admin && (
        <details style={{ marginTop: "1.2rem" }}>
          <summary style={{ minHeight: 44, display: "flex", alignItems: "center", cursor: "pointer", fontWeight: 600 }}>Valores generales (administrador)</summary>
          <form action={guardarGeneralesAction}>
            <Casilla name="activo" checked={generales.activo} label="Recordatorios encendidos (interruptor general)" ayuda="Apagado: no sale ningún recordatorio de la Agenda (correo, teléfono ni aviso a la hora)." />
            <Casilla name="semanal" checked={generales.semanal} label="Correo semanal al supervisor y al administrador" ayuda="Los lunes a las 8:00: por vendedor, hechas, atrasadas, visitas no realizadas y empresas sin próximo paso." />
            <label className="pt-small" style={{ display: "block", margin: "0.6rem 0" }}>
              Hora del cierre
              <input type="time" name="horaCierre" defaultValue={generales.horaCierre} required style={{ display: "block", minHeight: 44 }} />
              <span className="pt-muted">
                El cierre sale con la tarea diaria de las 18:00 de Lima (Vercel puede atrasarla hasta 59 minutos). Con el disparador de avisos cada 5 minutos instalado, sale a esta hora o a las 18:00, lo que ocurra primero (una sola vez al día).
              </span>
            </label>
            <label className="pt-small" style={{ display: "block", margin: "0.6rem 0" }}>
              Correos de Agenda por vendedor al día
              <input type="number" name="topeCorreosDia" min={0} max={10} defaultValue={generales.topeCorreosDia} required style={{ display: "block", minHeight: 44, maxWidth: 120 }} />
            </label>
            <label className="pt-small" style={{ display: "block", margin: "0.6rem 0" }}>
              Avisos al teléfono por usuario al día
              <input type="number" name="topePushDia" min={0} max={50} defaultValue={generales.topePushDia} required style={{ display: "block", minHeight: 44, maxWidth: 120 }} />
            </label>
            <label className="pt-small" style={{ display: "block", margin: "0.6rem 0" }}>
              Resaltar en el semanal las tareas con más de estos días de atraso
              <input type="number" name="diasAtrasoEscalar" min={1} max={60} defaultValue={generales.diasAtrasoEscalar} required style={{ display: "block", minHeight: 44, maxWidth: 120 }} />
            </label>
            <h3 style={{ margin: "1rem 0 0.2rem", fontSize: "1rem" }}>Preferencias por defecto</h3>
            <p className="pt-muted pt-small" style={{ marginTop: 0 }}>
              Las de quien no cambió las suyas.
            </p>
            <PrefsCampos p={generales.prefs} prefijo="def_" />
            <button className="pt-btn" type="submit" style={BTN}>
              Guardar valores generales
            </button>
          </form>
        </details>
      )}
    </section>
  );
}
