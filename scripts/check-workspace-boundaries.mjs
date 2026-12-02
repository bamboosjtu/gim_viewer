import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = fileURLToPath(new URL("..", import.meta.url)),
  load = (p) => JSON.parse(readFileSync(p, "utf8"));
// Both hosts own a pinned TypeScript installation. CI selects the one it installed.
const host = process.argv[2] ?? "desktop";
if (!["app", "desktop"].includes(host))
  throw Error("Expected app or desktop toolchain");
const ts = createRequire(resolve(root, host, "package.json"))("typescript");
const packages = new Map(
  readdirSync(resolve(root, "packages")).map((dir) => {
    const path = resolve(root, "packages", dir);
    const manifest = load(resolve(path, "package.json"));
    return [manifest.name, { path, manifest }];
  }),
);
function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const p = resolve(dir, entry.name);
    if (entry.isDirectory()) yield* sources(p);
    else if (/\.[cm]?[tj]sx?$/.test(p)) yield p;
  }
}
function exported(exports, suffix) {
  if (typeof exports === "string") return suffix === ".";
  return Object.keys(exports ?? {}).some(
    (key) =>
      key === suffix ||
      (key.endsWith("*") && suffix.startsWith(key.slice(0, -1))),
  );
}
const errors = [];
function checkSource(file, owner, android) {
  const dir = owner.path,
    deps = {
      ...owner.manifest.dependencies,
      ...owner.manifest.devDependencies,
    };
  const ast = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const fail = (message) => errors.push(relative(root, file) + ": " + message);
  function visit(node) {
    const spec = ts.isImportTypeNode(node)
      ? node.argument.literal
      : (node.moduleSpecifier ??
        (ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword
          ? node.arguments[0]
          : undefined));
    if (spec && ts.isStringLiteral(spec)) {
      const value = spec.text;
      if (value.startsWith(".")) {
        const target = resolve(dirname(file), value);
        if (
          !target.startsWith(dir + sep) &&
          !(
            file ===
              resolve(
                root,
                "packages/gim-sdk/src/semantic/__tests__/recognitionParity.test.ts",
              ) &&
            target ===
              resolve(
                root,
                "tools/gim_element/tests/contracts/recognition_cases.json",
              )
          ) &&
          !target.startsWith(resolve(root, "contracts") + sep)
        )
          fail("relative import outside owning package " + value);
      } else if (value.startsWith("@gim/")) {
        const name = value.split("/").slice(0, 2).join("/"),
          pkg = packages.get(name);
        if (
          !Object.hasOwn(deps, name) ||
          !pkg ||
          !exported(pkg.manifest.exports, "." + value.slice(name.length)) ||
          value.includes("/../")
        )
          fail("undeclared or private package export " + value);
      } else if (
        android &&
        /^(?:three|web-ifc|@thatopen|@desktop)(?:\/|$)/.test(value) &&
        !(
          [resolve(dir, "src/spike"), resolve(dir, "src/projects/viewer")].some(
            (layer) => file.startsWith(layer + sep),
          ) && /^(?:three|web-ifc|@thatopen\/fragments)(?:\/|$)/.test(value)
        )
      )
        fail("desktop rendering dependency " + value);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
}
const app = resolve(root, "app");
for (const file of sources(resolve(app, "src")))
  checkSource(
    file,
    { path: app, manifest: load(resolve(app, "package.json")) },
    true,
  );
for (const owner of packages.values()) {
  const src = resolve(owner.path, "src");
  for (const file of existsSync(src)
    ? sources(src)
    : [resolve(owner.path, "index.ts")])
    checkSource(file, owner, false);
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else console.log("Android and shared package imports passed.");
