"use client";
/**
 * Corrida N — mejora con JavaScript de las preguntas de varias opciones (2, 3 y 8): al llegar al máximo desactiva las
 * demás casillas y muestra "2 de 3". Sin JavaScript todo funciona igual (el límite real lo valida el servidor). Es un
 * componente del cliente y no un <script> en línea: tras el redirect de la server action, la pantalla siguiente llega
 * por navegación del lado del cliente y React no ejecuta los <script> que inserta.
 */
import { useEffect } from "react";

export function CheckLimit() {
  useEffect(() => {
    const cleanups: (() => void)[] = [];
    document.querySelectorAll<HTMLElement>("[data-max]").forEach((f) => {
      const max = Number(f.dataset.max);
      if (!max) return;
      const boxes = [...f.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
      const count = f.querySelector<HTMLElement>("[data-count]");
      const update = () => {
        const n = boxes.filter((b) => b.checked).length;
        for (const b of boxes) b.disabled = !b.checked && n >= max;
        if (count) count.textContent = `${n} de ${max}`;
      };
      for (const b of boxes) b.addEventListener("change", update);
      update();
      cleanups.push(() => boxes.forEach((b) => b.removeEventListener("change", update)));
    });
    return () => cleanups.forEach((c) => c());
  }, []);
  return null;
}
