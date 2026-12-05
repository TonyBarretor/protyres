/**
 * Corrida R (arranque en frío): el grafo de imports ESTÁTICOS de un módulo de la app, para comprobar en las pruebas qué
 * paquetes carga una ruta al arrancar su función. Solo lo usan las pruebas (import-graph.test.ts); no entra en el build.
 *
 * Cuenta `import x from`, `import "x"`, `export … from` y `export * from`. No cuenta lo que no se ejecuta al cargar el
 * módulo: `import type`, `export type`, imports cuyos nombres son todos `type`, ni `import()` dinámico (lo que se carga en
 * el punto de uso). Resuelve `@/` (src/) y rutas relativas a .ts/.tsx/index; lo demás es un paquete (por su nombre).
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const EXTS = [".ts", ".tsx", "/index.ts", "/index.tsx"];

/** Nombre del paquete de un import desnudo ("@react-pdf/renderer/lib/x" -> "@react-pdf/renderer"). */
export function packageName(spec: string): string {
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** Los especificadores que se cargan al evaluar el archivo (ver arriba qué no cuenta). */
export function staticImports(file: string, source = fs.readFileSync(file, "utf8")): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const c = st.importClause;
      if (c?.isTypeOnly) continue;
      const onlyTypeNames = c && !c.name && c.namedBindings && ts.isNamedImports(c.namedBindings) && c.namedBindings.elements.length > 0 && c.namedBindings.elements.every((e) => e.isTypeOnly);
      if (onlyTypeNames) continue;
      out.push(st.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
      if (st.isTypeOnly) continue;
      const onlyTypeNames = st.exportClause && ts.isNamedExports(st.exportClause) && st.exportClause.elements.length > 0 && st.exportClause.elements.every((e) => e.isTypeOnly);
      if (onlyTypeNames) continue;
      out.push(st.moduleSpecifier.text);
    }
  }
  return out;
}

function resolveLocal(from: string, spec: string, srcDir: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(srcDir, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null;
  if (/\.(tsx?|css|json)$/.test(base) && fs.existsSync(base)) return base;
  for (const e of EXTS) if (fs.existsSync(base + e)) return base + e;
  return base; // .css u otro recurso: se registra tal cual y no se sigue
}

export interface ImportGraph {
  /** Archivo -> por qué archivo se llegó a él (para mostrar la cadena). */
  parent: Map<string, string | null>;
  /** Paquete -> archivo que lo importa estáticamente (el primero que se encontró). */
  packages: Map<string, string>;
}

/** Recorre los imports estáticos desde `entries` (rutas absolutas). `srcDir`: la carpeta de `@/`. */
export function importGraph(entries: string[], srcDir: string): ImportGraph {
  const parent = new Map<string, string | null>();
  const packages = new Map<string, string>();
  const queue = [...entries];
  for (const e of entries) parent.set(e, null);
  while (queue.length) {
    const file = queue.shift()!;
    if (!/\.tsx?$/.test(file) || !fs.existsSync(file)) continue;
    for (const spec of staticImports(file)) {
      const local = resolveLocal(file, spec, srcDir);
      if (local === null) {
        if (spec.startsWith("node:")) continue;
        const pkg = packageName(spec);
        if (!packages.has(pkg)) packages.set(pkg, file);
        continue;
      }
      if (parent.has(local)) continue;
      parent.set(local, file);
      queue.push(local);
    }
  }
  return { parent, packages };
}

/** La cadena de archivos desde una entrada hasta `file` (para el mensaje de la prueba). */
export function chain(g: ImportGraph, file: string, root: string): string[] {
  const out: string[] = [];
  for (let f: string | null | undefined = file; f; f = g.parent.get(f)) out.unshift(path.relative(root, f));
  return out;
}
