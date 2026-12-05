"use client";
/**
 * Corrida O — subir un archivo desde "Datos del sistema": «Vista previa» lo lee sin guardar nada; «Confirmar» vuelve a
 * mandar el mismo archivo con la huella de la vista previa y guarda (ver ./actions.ts). Un PDF de stock parcial trae en
 * la vista previa dos opciones («Reemplazar todo» / «Solo actualizar los que trae») en vez de «Confirmar y guardar».
 */
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { UploadCommitResult, UploadKind, UploadPreviewResult } from "@/lib/portal/datos/uploads";
import { confirmDataUpload, previewDataUpload } from "./actions";

const ACCEPT: Record<UploadKind, string> = { stock: ".pdf,application/pdf", proveedores: ".xlsx", contactos: ".xlsx,.csv" };

export function UploadData({ kind, id, title, help }: { kind: UploadKind; id: string; title: string; help: string }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [preview, setPreview] = useState<UploadPreviewResult | null>(null);
  const [done, setDone] = useState<UploadCommitResult | null>(null);
  const [pending, start] = useTransition();

  const data = (): FormData | null => {
    if (!form.current) return null;
    const fd = new FormData(form.current);
    fd.set("kind", kind);
    return fd;
  };
  const doPreview = () =>
    start(async () => {
      const fd = data();
      if (!fd) return;
      setDone(null);
      setPreview(await previewDataUpload(fd));
    });
  const doConfirm = (modo?: "todo" | "solo") =>
    start(async () => {
      const fd = data();
      if (!fd || !preview?.ok) return;
      fd.set("hash", preview.hash);
      if (modo) fd.set("modo", modo);
      const r = await confirmDataUpload(fd);
      setDone(r);
      if (r.ok) {
        setPreview(null);
        form.current?.reset();
        router.refresh();
      }
    });

  return (
    <section className="pt-card pt-stack dt-upload" id={id} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{title}</h2>
      <p className="pt-small pt-muted" style={{ margin: 0 }}>
        {help}
      </p>
      <form ref={form} className="dt-form" onSubmit={(e) => (e.preventDefault(), doPreview())}>
        <input
          type="file"
          name="file"
          accept={ACCEPT[kind]}
          required
          className="dt-file"
          aria-label={`Archivo: ${title}`}
          onChange={() => {
            setPreview(null);
            setDone(null);
          }}
        />
        <button type="submit" className="pt-btn pt-btn-sm" disabled={pending}>
          Vista previa
        </button>
      </form>
      {pending && <p className="pt-small pt-muted">Leyendo el archivo…</p>}
      {preview && !preview.ok && (
        <p className="pt-notice pt-error" role="alert">
          {preview.error}
        </p>
      )}
      {done && !done.ok && (
        <p className="pt-notice pt-error" role="alert">
          {done.error}
        </p>
      )}
      {done?.ok && (
        <p className="pt-notice pt-success" role="status">
          {done.mensaje}
        </p>
      )}
      {preview?.ok && (
        <div className="pt-stack dt-preview" role="region" aria-label="Vista previa">
          <h3 className="dt-preview-title">
            Vista previa: <span className="dt-anywhere">{preview.fileName}</span>
          </h3>
          <p className="pt-small pt-muted" style={{ margin: 0 }}>
            {preview.titulo} · no se guardó nada todavía.
          </p>
          <ul className="dt-resumen">
            {preview.resumen.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          {preview.avisos.length > 0 && (
            <ul className="dt-avisos">
              {preview.avisos.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          )}
          {preview.filas.length > 0 && (
            <div className="dt-table-wrap">
              <table className="dt-table">
                <thead>
                  <tr>
                    {preview.columnas.map((c) => (
                      <th key={c}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.filas.map((row, i) => (
                    <tr key={i}>
                      {row.map((cell, j) => (
                        <td key={j} data-label={preview.columnas[j]}>
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.masFilas > 0 && <p className="pt-small pt-muted">… y {preview.masFilas} más.</p>}
            </div>
          )}
          <div className="dt-actions">
            {preview.opciones ? (
              preview.opciones.map((o) => (
                <button key={o.modo} type="button" className="pt-btn pt-btn-dark" disabled={pending} onClick={() => doConfirm(o.modo)}>
                  {o.label}
                </button>
              ))
            ) : (
              <button type="button" className="pt-btn pt-btn-dark" disabled={pending} onClick={() => doConfirm()}>
                Confirmar y guardar
              </button>
            )}
            <button type="button" className="pt-btn" disabled={pending} onClick={() => setPreview(null)}>
              Cancelar
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
