"use client";
/**
 * Corrida M — "Consultar en SUNARP": copia la placa al portapapeles y abre el sitio oficial de la Consulta Vehicular en otra
 * pestaña (es un enlace: funciona aun si el portapapeles no está disponible). La persona pega la placa, resuelve el captcha
 * y vuelve con el modelo. El portal no consulta nada por ella.
 */
import { useState } from "react";
import { SUNARP_CONSULTA_URL } from "@/lib/portal/vehiculo/sunarp";

export function SunarpButton({ placa }: { placa: string }) {
  const [copiada, setCopiada] = useState(false);
  return (
    <a
      className="pt-btn vh-sunarp"
      href={SUNARP_CONSULTA_URL}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => {
        navigator.clipboard?.writeText(placa.replace(/-/g, "")).then(
          () => setCopiada(true),
          () => setCopiada(false),
        );
      }}
    >
      {copiada ? `Placa ${placa} copiada · abrir SUNARP` : "Consultar en SUNARP"}
    </a>
  );
}
