"use client";
/** Corrida S, parte 4 — al abrir la Agenda desde un aviso, la tarea del aviso queda a la vista. */
import { useEffect } from "react";

export function ScrollFoco() {
  useEffect(() => {
    document.getElementById("foco")?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, []);
  return null;
}
