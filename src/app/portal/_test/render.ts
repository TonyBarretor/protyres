/**
 * Corrida R — para las pruebas de pantallas: pinta en HTML un árbol con componentes asíncronos dentro de <Suspense> (los
 * bloques secundarios que ahora llegan después: mejores flotas, te falta para avanzar, ventas y Match de la ficha) y espera
 * a que todos terminen, como el render del servidor. Devuelve lo mismo que renderToStaticMarkup: sin las marcas de los
 * Suspense ni los separadores de texto que agrega el render por partes.
 */
import type { ReactNode } from "react";
import { prerenderToNodeStream } from "react-dom/static";

export async function renderServer(node: ReactNode): Promise<string> {
  const { prelude } = await prerenderToNodeStream(node);
  let html = "";
  for await (const chunk of prelude) html += typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8");
  return html.replace(/<!--\/?\$[?!]?-->/g, "").replace(/<!-- -->/g, "");
}
