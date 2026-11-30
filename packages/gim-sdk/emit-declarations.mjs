import ts from "typescript";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

function relocatePrimitiveImports(name, content, dest, out) {
  const prefix = "@gim/gim-primitives/";
  if (!content.includes(prefix)) return content;
  const ast = ts.createSourceFile(name, content, ts.ScriptTarget.Latest, true);
  const edits = [];
  function visit(node) {
    const spec =
      ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
        ? node.argument.literal
        : ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
          ? node.moduleSpecifier
          : undefined;
    if (spec && ts.isStringLiteral(spec) && spec.text.startsWith(prefix)) {
      const target = relative(
        dirname(dest),
        join(out, "primitives", spec.text.slice(prefix.length)),
      )
        .split(sep)
        .join("/");
      edits.push([
        spec.getStart(ast),
        spec.end,
        JSON.stringify(target.startsWith(".") ? target : "./" + target),
      ]);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  for (const [start, end, text] of edits.reverse())
    content = content.slice(0, start) + text + content.slice(end);
  return content;
}

// Mirror the module graph for every JS entry. Private dependency declarations live inside dist.
export function emitDeclarations(root, out, files) {
  const primitiveRoot = realpathSync.native(
    join(root, "node_modules/@gim/gim-primitives/src"),
  );
  const source = join(root, "src");
  const config = ts.readConfigFile(
    join(root, "tsconfig.json"),
    ts.sys.readFile,
  );
  const { options } = ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    root,
  );
  Object.assign(options, {
    declaration: true,
    emitDeclarationOnly: true,
    noEmit: false,
    noEmitOnError: true,
    paths: {
      "@gim/gim-primitives/*": [primitiveRoot.replaceAll("\\", "/") + "/*"],
    },
  });
  const primitivePackage = JSON.parse(
    ts.sys.readFile(join(primitiveRoot, "../package.json")),
  );
  const primitiveEntries = Object.values(primitivePackage.exports).map((path) =>
    resolve(primitiveRoot, "..", path),
  );
  const program = ts.createProgram([...files, ...primitiveEntries], options);
  const result = program.emit(
    undefined,
    (name, content, _bom, _error, sources) => {
      if (!name.endsWith(".d.ts") || sources?.length !== 1) return;
      const original = realpathSync.native(sources[0].fileName);
      const isPrimitive = original.startsWith(primitiveRoot + sep);
      const rel = relative(isPrimitive ? primitiveRoot : source, original);
      if (rel.startsWith(".."))
        throw Error("Unexpected declaration owner: " + original);
      const dest = resolve(
        out,
        isPrimitive ? "primitives" : ".",
        rel.replace(/\.ts$/, ".d.ts"),
      );
      const relocated = relocatePrimitiveImports(name, content, dest, out);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, relocated);
    },
  );
  if (result.emitSkipped || result.diagnostics.length)
    throw Error(
      ts.formatDiagnostics(result.diagnostics, {
        getCanonicalFileName: (x) => x,
        getCurrentDirectory: () => root,
        getNewLine: () => "\n",
      }),
    );
}
