/**
 * Corrida R — para las pruebas de presupuesto de consultas: recorre el árbol de una página del portal como lo haría el
 * render de componentes del servidor, sin generar HTML. Los componentes asíncronos se esperan; los hermanos corren a la
 * vez (como en React); lo que está dentro de un <Suspense> cuenta como bloque secundario (runInBlock), así la prueba
 * separa el contenido principal de lo que llega después. Los componentes de cliente que usan hooks no se pueden llamar
 * fuera de React: se recorren solo sus hijos (no consultan la base).
 */
import { Fragment, Suspense, type ReactNode } from "react";
import { runInBlock } from "../lib/perf/request-perf";

const REACT_MEMO = Symbol.for("react.memo");
const REACT_FORWARD_REF = Symbol.for("react.forward_ref");
const REACT_LAZY = Symbol.for("react.lazy");

type El = { type: unknown; props: Record<string, unknown> & { children?: ReactNode } };

function isElement(n: unknown): n is El {
  return !!n && typeof n === "object" && "$$typeof" in n && "type" in n && "props" in n;
}

function isThenable(x: unknown): x is PromiseLike<unknown> {
  return !!x && (typeof x === "object" || typeof x === "function") && typeof (x as { then?: unknown }).then === "function";
}

export interface RenderErrors {
  errors: unknown[];
}

/** Recorre `node` entero. Los errores (notFound, redirect, fallas) se juntan en `out.errors`. */
export async function resolveTree(node: unknown, out: RenderErrors = { errors: [] }, depth = 0): Promise<RenderErrors> {
  if (depth > 400) throw new Error("resolveTree: árbol demasiado profundo");
  if (node === null || node === undefined || typeof node === "boolean" || typeof node === "string" || typeof node === "number") return out;
  if (isThenable(node)) {
    try {
      await resolveTree(await node, out, depth + 1);
    } catch (err) {
      out.errors.push(err);
    }
    return out;
  }
  if (Array.isArray(node)) {
    await Promise.all(node.map((n) => resolveTree(n, out, depth + 1)));
    return out;
  }
  if (typeof node === "object" && Symbol.iterator in (node as object) && !isElement(node)) {
    await Promise.all([...(node as Iterable<unknown>)].map((n) => resolveTree(n, out, depth + 1)));
    return out;
  }
  if (!isElement(node)) return out;
  const { type, props } = node;
  if (type === Suspense) return runInBlock("suspense", () => resolveTree(props.children, out, depth + 1));
  if (type === Fragment || typeof type === "string" || typeof type === "symbol") return resolveTree(props.children, out, depth + 1);
  if (typeof type === "object" && type) {
    const t = type as { $$typeof?: symbol; type?: unknown; render?: (p: unknown, r: unknown) => unknown };
    if (t.$$typeof === REACT_MEMO) return resolveTree({ ...node, type: t.type }, out, depth + 1);
    if (t.$$typeof === REACT_FORWARD_REF && t.render) return callComponent(() => t.render!(props, null), props, out, depth);
    if (t.$$typeof === REACT_LAZY) return out;
    // contexto (Provider/Consumer) u otro: sus hijos
    return resolveTree(props.children, out, depth + 1);
  }
  if (typeof type === "function") {
    if ((type as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent) return resolveTree(props.children, out, depth + 1);
    return callComponent(() => (type as (p: unknown) => unknown)(props), props, out, depth);
  }
  return out;
}

async function callComponent(call: () => unknown, props: Record<string, unknown>, out: RenderErrors, depth: number): Promise<RenderErrors> {
  let result: unknown;
  try {
    result = call();
  } catch (err) {
    // un componente de cliente con hooks (fuera de React no hay dispatcher): sus hijos
    if (isHookError(err)) return resolveTree(props.children, out, depth + 1);
    out.errors.push(err);
    return out;
  }
  if (isThenable(result)) {
    try {
      result = await result;
    } catch (err) {
      out.errors.push(err);
      return out;
    }
  }
  return resolveTree(result, out, depth + 1);
}

function isHookError(err: unknown): boolean {
  const m = err instanceof Error ? err.message : String(err);
  return /Invalid hook call|Cannot read properties of null \(reading 'use|dispatcher|useContext|useState|useRef|useEffect|usePathname|useRouter|useSearchParams|useLinkStatus|useTransition|useActionState|useFormStatus|useOptimistic/.test(m);
}
