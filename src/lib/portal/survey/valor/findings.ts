/**
 * Corrida N — los 5 hallazgos principales para el "resumen de resultados" que se prometió a los clientes. Por reglas, a
 * partir de las métricas (sin modelo), en lenguaje llano y SIN nombres de clientes: solo se usan etiquetas de la
 * configuración y números. Con menos de `minSegmento` respuestas completas no hay hallazgos (muestra insuficiente).
 *
 * Candidatos, en este orden de prioridad (se toman los 5 primeros que tengan datos):
 *   1. lo que más pesa al elegir proveedor;          5. qué tendría que pasar para que nos compren más;
 *   2. la fortaleza a comunicar (o, si no hay, la    6. frente a la competencia (la fila con más "mejor" y la de más "peor");
 *      mejor nota);                                  7. parte de la compra (cuántos nos dan menos de la mitad);
 *   3. lo urgente de mejorar;                         8. lo que menos pesa.
 *   4. la recomendación (NPS) y por qué nos eligieron la primera vez;
 */
import type { ValorConfig } from "./config";
import { MENOS_DE_LA_MITAD, type ValorResults } from "./metrics";
import { sampleOk } from "./segments";

export interface Finding {
  titulo: string;
  texto: string;
}

const p0 = (n: number) => `${Math.round(n)}%`;
const nota1 = (n: number) => n.toLocaleString("es-PE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const signed = (n: number) => (Math.round(n) > 0 ? `+${Math.round(n)}` : `${Math.round(n)}`);

export function buildFindings(res: ValorResults, cfg: ValorConfig, max = 5): Finding[] {
  if (!sampleOk(res.n, cfg)) return [];
  const out: Finding[] = [];
  const push = (f: Finding | null) => {
    if (f && out.length < max) out.push(f);
  };
  const atrs = res.desempeno.atributos;

  // 1. lo que más pesa
  const top = res.scores.atributos[0];
  if (top && top.mas > 0) {
    const second = res.scores.atributos[1];
    push({
      titulo: `Lo que más pesa: ${lower(top.corto)}`,
      texto: `Al elegir a quién comprarle llantas, el ${p0(top.pctMas)} de los clientes pone «${lower(top.label)}» entre las tres cosas más importantes${second && second.mas > 0 ? `; le sigue «${lower(second.label)}» (${p0(second.pctMas)})` : ""}.`,
    });
  }

  // 2. fortaleza para comunicar
  const fortalezas = atrs.filter((a) => a.zona === "fortaleza").sort((a, b) => (b.nota ?? 0) - (a.nota ?? 0) || b.puntaje - a.puntaje);
  if (fortalezas[0]) {
    const f = fortalezas[0];
    push({ titulo: `Nuestra fortaleza: ${lower(f.corto)}`, texto: `Es importante para los clientes y nos ponen ${nota1(f.nota!)} de 5 en «${lower(f.label)}» (${f.notaN} notas): es lo que más conviene comunicar.` });
  } else {
    const best = atrs.filter((a) => a.zona !== null).sort((a, b) => (b.nota ?? 0) - (a.nota ?? 0))[0];
    if (best) push({ titulo: `Mejor evaluado: ${lower(best.corto)}`, texto: `La nota más alta que nos dan es ${nota1(best.nota!)} de 5, en «${lower(best.label)}» (${best.notaN} notas).` });
  }

  // 3. urgente mejorar
  const urgentes = atrs.filter((a) => a.zona === "urgente").sort((a, b) => b.puntaje - a.puntaje || (a.nota ?? 5) - (b.nota ?? 5));
  if (urgentes[0]) {
    const u = urgentes[0];
    push({ titulo: `Lo urgente: ${lower(u.corto)}`, texto: `«${u.label}» es importante para el ${p0(u.pctMas)} de los clientes, pero nos ponen ${nota1(u.nota!)} de 5 (${u.notaN} notas): es lo primero que hay que mejorar.` });
  }

  // 4. recomendación
  const nps = res.nps;
  if (nps.valor !== null && nps.n) {
    const primera = res.primeraVez.opciones.find((o) => o.n > 0 && o.id !== "otro");
    push({
      titulo: `Recomendación (NPS): ${signed(nps.valor)}`,
      texto: `El ${p0((nps.promotores / nps.n) * 100)} nos recomendaría con entusiasmo (9 o 10) y el ${p0((nps.detractores / nps.n) * 100)} no (6 o menos).${primera ? ` La razón más común por la que nos compraron la primera vez: «${lower(primera.label)}» (${p0(primera.pct)}).` : ""}`,
    });
  }

  // 5. para comprar más
  const mas = res.masCompra.opciones.find((o) => o.n > 0 && o.id !== "ya_todo" && o.id !== "otro");
  if (mas) {
    const ya = res.masCompra.opciones.find((o) => o.id === "ya_todo");
    push({ titulo: `Para que nos compren más: ${lower(mas.label)}`, texto: `Es lo que más piden (${p0(mas.pct)} de quienes respondieron)${ya && ya.n ? `; el ${p0(ya.pct)} dice que ya nos compra casi todo` : ""}.` });
  }

  // 6. competencia
  const filas = res.competencia.filas.filter((f) => f.n > 0);
  if (filas.length) {
    const mejor = [...filas].sort((a, b) => b.mejor / b.n - a.mejor / a.n)[0]!;
    const peor = [...filas].sort((a, b) => b.peor / b.n - a.peor / a.n)[0]!;
    const texto =
      peor.peor > 0 && peor.id !== mejor.id
        ? `Frente a sus otros proveedores, el ${p0((mejor.mejor / mejor.n) * 100)} nos ve mejor en ${lower(mejor.label)}; donde más nos ven peor es en ${lower(peor.label)} (${p0((peor.peor / peor.n) * 100)}).`
        : `Frente a sus otros proveedores, el ${p0((mejor.mejor / mejor.n) * 100)} nos ve mejor en ${lower(mejor.label)}.`;
    push({ titulo: "Frente a la competencia", texto });
  }

  // 7. parte de la compra
  const part = res.participacion;
  if (part.n) {
    const menos = part.opciones.filter((o) => MENOS_DE_LA_MITAD.has(o.id)).reduce((s, o) => s + o.n, 0);
    push({ titulo: "Parte de su compra", texto: `El ${p0((menos / part.n) * 100)} de los clientes nos compra menos de la mitad de sus llantas: hay espacio para crecer con los clientes que ya tenemos.` });
  }

  // 8. lo que menos pesa
  const last = res.scores.atributos[res.scores.atributos.length - 1];
  if (last && last.menos > 0) push({ titulo: `Lo que menos pesa: ${lower(last.corto)}`, texto: `«${last.label}» es lo que más clientes marcan como menos importante (${p0(last.pctMenos)}).` });

  return out;
}
