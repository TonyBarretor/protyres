"use client";
/**
 * Corrida M — "Importar lista de flota del cliente" (Excel o CSV con placa, marca, modelo, año, medida y posición; los nombres
 * de columna pueden variar). "Revisar" muestra qué haría sin guardar; "Importar" guarda (lib/portal/vehiculo/lista-flota.ts).
 */
import { useRef, useState, useTransition } from "react";
import { listaResumen } from "@/lib/portal/vehiculo/lista-resumen";
import { importarListaAction, type ListaActionResult } from "./modelo-actions";

const MAX_SHOWN = 12;

export function ListaFlotaImport({ companyId }: { companyId: number }) {
  const form = useRef<HTMLFormElement>(null);
  const [res, setRes] = useState<ListaActionResult | null>(null);
  const [pending, start] = useTransition();
  const run = (modo: "revisar" | "importar") =>
    start(async () => {
      if (!form.current) return;
      const fd = new FormData(form.current);
      fd.set("modo", modo);
      const r = await importarListaAction(fd);
      setRes(r);
    });
  return (
    <div className="pt-stack vh-lista">
      <p className="pt-small pt-muted">Excel (.xlsx) o CSV con la placa y, si los tiene, marca, modelo, año, medida de llanta y posición. Primero revisa; no borra nada.</p>
      <form ref={form} className="vh-lista-form" onSubmit={(e) => (e.preventDefault(), run("revisar"))}>
        <input type="hidden" name="companyId" value={companyId} />
        <input type="file" name="file" accept=".xlsx,.csv" required className="vh-file" onChange={() => setRes(null)} aria-label="Archivo de la lista de flota" />
        <div className="vh-actions">
          <button type="submit" className="pt-btn" disabled={pending}>
            Revisar
          </button>
          <button type="button" className="pt-btn pt-btn-dark" disabled={pending || !res?.ok} onClick={() => run("importar")}>
            Importar
          </button>
        </div>
      </form>
      {pending && <p className="pt-small pt-muted">Leyendo el archivo…</p>}
      {res && !res.ok && (
        <p className="pt-notice pt-error" role="alert">
          {res.error}
        </p>
      )}
      {res?.ok && (
        <div className="pt-stack" role="status">
          <p className={`pt-notice ${res.result.dryRun ? "" : "pt-success"}`}>
            {res.result.dryRun ? "Revisión (no se guardó nada): " : "Listo: "}
            {listaResumen(res.result)}
          </p>
          {!res.result.dryRun && (
            <button type="button" className="pt-btn" onClick={() => window.location.reload()}>
              Ver la flota actualizada
            </button>
          )}
          {res.result.nuevas.length > 0 && (
            <p className="pt-small">
              <b>Nuevas:</b> {res.result.nuevas.slice(0, MAX_SHOWN).join(", ")}
              {res.result.nuevas.length > MAX_SHOWN ? "…" : ""}
            </p>
          )}
          {res.result.otraEmpresa.length > 0 && (
            <p className="pt-small">
              <b>De otra empresa:</b> {res.result.otraEmpresa.slice(0, MAX_SHOWN).map((o) => `${o.placa} (${o.razonSocial})`).join(", ")}
            </p>
          )}
          {[...res.result.invalidas, ...res.result.avisos].length > 0 && (
            <ul className="pt-small">
              {[...res.result.invalidas, ...res.result.avisos].slice(0, MAX_SHOWN).map((x) => (
                <li key={`${x.fila}-${x.motivo}`}>
                  Fila {x.fila}: {x.motivo}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
