/**
 * Corrida S, punto 7 — Tablero: recordatorios enviados (últimas 8 semanas), tareas resueltas desde el correo (enlaces de un
 * toque) y si bajaron las atrasadas y las visitas sin registrar desde que se activaron (promedio por semana antes y
 * después del primer envío, y las barras por semana). Las cifras y sus definiciones: src/lib/portal/avisos/correos/medicion.ts.
 * Sin tablas: a 390 px se lee en una columna.
 */
import type { MedicionAvisos } from "@/lib/portal/avisos/correos/medicion";
import { HBar } from "./charts";

const TIPO_LABEL: Record<string, string> = {
  tu_dia: "Tu día",
  cierre: "¿Cómo te fue hoy?",
  semanal: "Semanal",
  tarea_con_hora: "A la hora",
  como_te_fue: "¿Cómo te fue?",
  vencidas: "Vencidas",
  encuesta: "Encuesta",
  prueba: "Prueba",
  sin_contactar: "Sin contactar",
  reparto: "Reparto de cartera",
  pausa_vence: "En pausa por vencer",
};

const dm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

function Cambio({ antes, despues, label }: { antes: number; despues: number; label: string }) {
  const baja = despues < antes;
  const igual = despues === antes;
  return (
    <div className="pt-kpi">
      <span className="pt-kpi-label">{label} por semana</span>
      <span className="pt-kpi-value">
        {antes} → {despues}
      </span>
      <span className="pt-small pt-muted">{igual ? "Sin cambio" : baja ? "Bajó desde que se activaron" : "Subió desde que se activaron"}</span>
    </div>
  );
}

export function RecordatoriosSummary({ m, equipo }: { m: MedicionAvisos | null; equipo: boolean }) {
  if (!m) return null;
  if (!m.activadoDesde) {
    if (!equipo) return null;
    return (
      <section className="pt-card" aria-labelledby="tb-recordatorios">
        <h2 id="tb-recordatorios">Recordatorios</h2>
        <p className="pt-small pt-muted">Aún no se envió ningún recordatorio. Cuando salgan, aquí se verá cuántos se enviaron, cuántas tareas se resolvieron desde el correo y si bajaron las atrasadas.</p>
      </section>
    );
  }
  const max = Math.max(1, ...m.tendencia.map((w) => Math.max(w.atrasadas, w.sinRegistrar)));
  const tipos = Object.entries(m.porTipo).sort((a, b) => b[1] - a[1]);
  const pocas = m.antes.semanas < 2 || (m.despues?.semanas ?? 0) < 2;
  return (
    <section className="pt-card" aria-labelledby="tb-recordatorios">
      <div className="pt-section-head">
        <h2 id="tb-recordatorios">Recordatorios</h2>
        <span className="pt-muted pt-small">últimas 8 semanas · activos desde el {dm(m.activadoDesde)}</span>
      </div>
      <div className="pt-kpis">
        <div className="pt-kpi">
          <span className="pt-kpi-label">Enviados</span>
          <span className="pt-kpi-value">{m.enviados}</span>
          <span className="pt-small pt-muted">{tipos.map(([t, n]) => `${TIPO_LABEL[t] ?? t}: ${n}`).join(" · ") || "—"}</span>
        </div>
        <div className="pt-kpi">
          <span className="pt-kpi-label">Resueltas desde el correo</span>
          <span className="pt-kpi-value">{m.resueltosDesdeCorreo}</span>
          <span className="pt-small pt-muted">con un toque, sin entrar al portal</span>
        </div>
        {m.despues && <Cambio label="Atrasadas" antes={m.antes.atrasadas} despues={m.despues.atrasadas} />}
        {m.despues && <Cambio label="Visitas sin registrar" antes={m.antes.sinRegistrar} despues={m.despues.sinRegistrar} />}
      </div>
      {pocas && <p className="pt-small pt-muted">Muestra pequeña: pocas semanas antes o después de activarlos.</p>}
      <h3 className="pt-small" style={{ margin: "0.8rem 0 0.3rem" }}>
        Por semana: atrasadas · visitas sin registrar
      </h3>
      <ul className="ct-rows" style={{ listStyle: "none", padding: 0, margin: 0 }}>
        {m.tendencia.map((w) => (
          <li key={w.start} style={{ display: "grid", gridTemplateColumns: "4.5rem 1fr auto", gap: "0.5rem", alignItems: "center", padding: "0.15rem 0" }}>
            <span className="pt-small">
              {dm(w.start)}
              {w.activo ? " ●" : ""}
            </span>
            <span>
              <HBar value={w.atrasadas} max={max} title={`Semana del ${dm(w.start)}: ${w.atrasadas} atrasadas, ${w.sinRegistrar} visitas sin registrar`} />
            </span>
            <span className="pt-small">
              <b>{w.atrasadas}</b> · {w.sinRegistrar}
            </span>
          </li>
        ))}
      </ul>
      <p className="pt-small pt-muted">● con recordatorios activos. Atrasada: tarea cuyo día pasó sin registrarla ese día.</p>
    </section>
  );
}
