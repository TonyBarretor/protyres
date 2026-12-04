"use client";
/**
 * Corrida N — "Importar contactos" (supervisor y admin): Excel (.xlsx) o CSV con RUC, razón social, nombre, cargo,
 * correo y celular (los nombres de columna pueden variar). "Revisar" muestra qué haría sin guardar; "Importar" guarda.
 */
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { importSummary } from "@/lib/portal/survey/valor/contacts-import-summary";
import { importContactsAction, type ImportActionResult } from "./actions";

const MAX_SHOWN = 15;
const more = (n: number) => Math.max(0, n - MAX_SHOWN);

export function ImportContacts() {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [res, setRes] = useState<ImportActionResult | null>(null);
  const [pending, start] = useTransition();
  const run = (modo: "revisar" | "importar") =>
    start(async () => {
      if (!form.current) return;
      const fd = new FormData(form.current);
      fd.set("modo", modo);
      const r = await importContactsAction(fd);
      setRes(r);
      if (r.ok && !r.result.dryRun) router.refresh();
    });
  return (
    <section className="pt-card inv-card" aria-labelledby="inv-import">
      <h3 id="inv-import">Importar contactos de clientes</h3>
      <p className="pt-small pt-muted">
        Excel (.xlsx) o CSV con columnas de <b>RUC</b> (o razón social), <b>nombre</b>, cargo, <b>correo</b> y <b>celular</b>; los nombres de las columnas pueden variar. Actualiza
        sin duplicar: misma empresa y mismo correo, celular o nombre = se completa el contacto que ya está. No borra nada.
      </p>
      <form ref={form} className="inv-actions" onSubmit={(e) => (e.preventDefault(), run("revisar"))}>
        <input type="file" name="file" accept=".xlsx,.csv" required className="inv-file" onChange={() => setRes(null)} />
        <button type="submit" className="pt-btn pt-btn-sm" disabled={pending}>
          Revisar (no guarda)
        </button>
        <button type="button" className="pt-btn pt-btn-sm pt-btn-dark" disabled={pending} onClick={() => run("importar")}>
          Importar
        </button>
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
            {importSummary(res.result)}
          </p>
          {res.result.desconocidas.length > 0 && (
            <details>
              <summary className="pt-small">Empresas que no están en el portal ({res.result.desconocidas.length})</summary>
              <ul className="pt-small">
                {res.result.desconocidas.slice(0, MAX_SHOWN).map((d) => (
                  <li key={d.fila}>
                    Fila {d.fila}: {d.ruc ?? ""} {d.razon ?? ""}
                  </li>
                ))}
                {more(res.result.desconocidas.length) > 0 && <li>… y {more(res.result.desconocidas.length)} más</li>}
              </ul>
            </details>
          )}
          {res.result.invalidas.length > 0 && (
            <details>
              <summary className="pt-small">Filas inválidas ({res.result.invalidas.length})</summary>
              <ul className="pt-small">
                {res.result.invalidas.slice(0, MAX_SHOWN).map((d) => (
                  <li key={d.fila}>
                    Fila {d.fila}: {d.motivo}
                  </li>
                ))}
                {more(res.result.invalidas.length) > 0 && <li>… y {more(res.result.invalidas.length)} más</li>}
              </ul>
            </details>
          )}
        </div>
      )}
    </section>
  );
}
