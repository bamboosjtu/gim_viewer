import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { build } from "esbuild";
const root = dirname(fileURLToPath(import.meta.url)),
  repo = resolve(root, "../..");
const target = resolve(
  repo,
  "tmp/gim-sdk-consumer",
  `${Date.now()}-${process.pid}`,
);
const installed = join(target, "node_modules/@gim/gim-sdk");
mkdirSync(target, { recursive: true });
writeFileSync(
  join(target, "package.json"),
  JSON.stringify({ private: true, type: "module" }),
);
const npmEnvironment = {
  ...process.env,
  npm_config_cache: join(target, "npm-cache"),
  TEMP: target,
  TMP: target,
  TMPDIR: target,
};
function runNpm(args, cwd) {
  const cli =
    process.env.npm_execpath ??
    (process.platform === "win32"
      ? join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")
      : undefined);
  const result = spawnSync(
    cli ? process.execPath : "npm",
    cli ? [cli, ...args] : args,
    { cwd, encoding: "utf8", windowsHide: true, env: npmEnvironment },
  );
  if (result.error || result.status !== 0)
    throw Error(result.error?.message ?? result.stderr + result.stdout);
  return result.stdout;
}
// Test exactly the archive that npm would distribute.
const packed = JSON.parse(
  runNpm(["pack", "--json", "--pack-destination", target], root),
)[0];
runNpm(
  [
    "install",
    "--offline",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "./" + packed.filename,
  ],
  target,
);
const manifest = JSON.parse(
  readFileSync(join(installed, "dist/build-manifest.json"), "utf8"),
);
const packageMetadata = JSON.parse(
  readFileSync(join(installed, "package.json"), "utf8"),
);
for (const [key, entry] of Object.entries(packageMetadata.exports)) {
  if ("gim-source" in entry)
    throw Error("Workspace condition leaked into tarball");
  for (const path of Object.values(entry)) readFileSync(join(installed, path));
  const specifier = packageMetadata.name + key.slice(1);
  const probe = spawnSync(
    process.execPath,
    [
      "--conditions=gim-source",
      "--input-type=module",
      "-e",
      "await import(" + JSON.stringify(specifier) + ")",
    ],
    { cwd: target, encoding: "utf8" },
  );
  if (probe.status !== 0) throw Error(probe.stderr);
}
const publicEntries = [
  ".",
  "./parser",
  "./source",
  "./semantic",
  "./geometry",
  "./engineering",
  "./projection",
  "./source-adapter",
];
if (
  JSON.stringify(Object.keys(packageMetadata.exports).sort()) !==
  JSON.stringify(publicEntries.sort())
)
  throw Error("Expected exactly the public SDK entry points");
if (
  manifest.version !== packageMetadata.version ||
  Object.keys(manifest.capabilities ?? {}).length !== 7
)
  throw Error(
    "SDK build manifest is stale or lacks capability verification. Run the SDK build first.",
  );
if (manifest.runtimeExternals.length)
  throw Error("SDK consumer needs external runtime dependencies");
// Bundle only the test host's XML reader. Its SDK imports resolve in the
// isolated project, through the installed package's public exports.
await build({
  entryPoints: [join(root, "node-xml-mod-consumer.mjs")],
  outfile: join(target, "node-xml-mod-consumer.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
  external: ["@gim/gim-sdk/*"],
});
cpSync(
  join(root, "geometry-consumer.mjs"),
  join(target, "geometry-consumer.mjs"),
);
mkdirSync(join(target, "tests"), { recursive: true });
cpSync(
  join(root, "tests/profileAssemblyFixtures.mjs"),
  join(target, "tests/profileAssemblyFixtures.mjs"),
);
cpSync(join(root, "stl-consumer.mjs"), join(target, "stl-consumer.mjs"));
cpSync(
  join(root, "neutral-geometry-consumer.mjs"),
  join(target, "neutral-geometry-consumer.mjs"),
);
writeFileSync(
  join(target, "consumer.mjs"),
  `
import assert from 'node:assert/strict';
import './geometry-consumer.mjs';
import './stl-consumer.mjs';
import './neutral-geometry-consumer.mjs';
import * as sdk from '@gim/gim-sdk';
import * as parser from '@gim/gim-sdk/parser';
import * as source from '@gim/gim-sdk/source';
import * as semantic from '@gim/gim-sdk/semantic';
import * as geometry from '@gim/gim-sdk/geometry';
import * as engineering from '@gim/gim-sdk/engineering';
import * as projection from '@gim/gim-sdk/projection';
import * as sourceAdapter from '@gim/gim-sdk/source-adapter';
await assert.rejects(import('@gim/gim-sdk/engineering/classify.js'),{code:'ERR_PACKAGE_PATH_NOT_EXPORTED'});
assert.equal(globalThis.window,undefined);
const entrypoints={parser,source,semantic,geometry,engineering,projection,sourceAdapter};
assert.deepEqual(Object.keys(sdk).sort(),Object.keys(entrypoints).sort());
for(const [name,api] of Object.entries(entrypoints))assert.deepEqual({...sdk[name]},{...api});
assert.equal(typeof parser.parseFamDocument,'function');
assert.equal(typeof source.createEntryResolver,'function');
assert.equal(typeof source.parseFamSectionsWithDiagnostics,'function');
assert.ok(source.ENGINEERING_EVIDENCE_FIELDS.length);
assert.equal(typeof geometry.isUsableAffineMatrix,'function');
assert.equal(typeof projection.projectEngineeringComposition,'function');
assert.equal(typeof semantic.assertEngineeringPartition,'function');
const text={'project.cbm':'OBJECTMODELPOINTER=unit.dev','unit.dev':'TYPE=GIS\\nSUBDEVICE0=part.dev','part.dev':'TYPE=CircuitBreaker'};
const graph=await source.extractEngineeringSourceGraph({paths:Object.keys(text),readText:async path=>text[path]});
const sources=source.collectEngineeringSources(graph,[],[]);
const snapshot=sourceAdapter.normalizeEngineeringSources('consumer',sources);
assert.equal(snapshot.entities.length,1);assert.equal(snapshot.memberships.length,2);
const rootRecord=source.engineeringSourceRecords(graph,[])[0];
const evidence=sourceAdapter.toObjectEvidence(rootRecord);
const neutral=semantic.normalizeEngineeringModel('neutral-consumer',[evidence]);
assert.equal(neutral.entities[0].category,snapshot.entities[0].category);
const physical=geometry.collectSourceGeometryOccurrences(graph);
assert.equal(physical.occurrences.length,1);
const addresses=graph.records.map(row=>({kind:'dev',sourceId:row.id,rootOccurrence:row.devOccurrence.rootSourceId,assemblyPath:row.devOccurrence.assemblyPath,devPath:row.source}));
const addressIndex=new geometry.RepresentationAddressIndex(addresses);
const binding=new engineering.EngineeringRepresentationIndex(snapshot,addresses);
assert.equal(addressIndex.sourcesForDev(physical.occurrences[0].sourceId).length,2);
assert.equal(binding.resolveDev(physical.occurrences[0].sourceId).status,'bound');
const view=projection.projectEngineeringNavigation(sources,snapshot);
assert.equal(view.inventory.rowsByEntity.size,1);assert.equal(view.composition.rowsByEntity.size,1);assert.equal(view.sourceRows.size,2);
assert.equal(projection.engineeringQuery(snapshot).tree(snapshot.entities[0].id).nodes.size,2);
const controller=new AbortController();controller.abort();
await assert.rejects(source.extractEngineeringSourceGraph({paths:Object.keys(text),readText:async path=>text[path]},{signal:controller.signal}),error=>error.name==='AbortError');
console.log(JSON.stringify({contract:'gim-sdk-consumer-v1',capabilities:5,entrypoints:8,entities:1,members:2,physicalRoots:1,views:3,windowAvailable:false}));
`,
);
const typeTest = publicEntries
  .map(
    (entry, i) =>
      `import * as cap${i} from "${entry === "." ? "@gim/gim-sdk" : "@gim/gim-sdk/" + entry.slice(2)}"; export type Surface${i}=typeof cap${i};`,
  )
  .join("\n");
writeFileSync(
  join(target, "consumer.ts"),
  typeTest +
    "\nimport {normalizeEngineeringModel} from '@gim/gim-sdk/semantic'; export const normalize=normalizeEngineeringModel;\n// @ts-expect-error Internal modules are outside package exports.\nimport type {} from '@gim/gim-sdk/dist/index.js';",
);
for (const [module, moduleResolution] of [
  ["NodeNext", "NodeNext"],
  ["ESNext", "Bundler"],
]) {
  writeFileSync(
    join(target, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: "ES2022",
        module,
        moduleResolution,
        types: [],
      },
      files: ["consumer.ts"],
    }),
  );
  const result = spawnSync(
    process.execPath,
    [
      join(root, "node_modules/typescript/bin/tsc"),
      "-p",
      "tsconfig.json",
      "--listFiles",
    ],
    { cwd: target, encoding: "utf8" },
  );
  if (result.error || result.status !== 0)
    throw Error(
      moduleResolution +
        " consumer: " +
        (result.error?.message ?? result.stdout + result.stderr),
    );
  const modules = result.stdout
    .split(/\r?\n/)
    .filter(
      (line) =>
        line &&
        !line.replaceAll("\\", "/").includes("/node_modules/typescript/lib/"),
    );
  for (const path of modules) {
    const file = resolve(target, path);
    if (file === join(target, "consumer.ts")) continue;
    if (
      !file.startsWith(join(installed, "dist") + sep) ||
      !file.endsWith(".d.ts")
    )
      throw Error("Consumer escaped the shipped declaration graph: " + path);
  }
}
const child = spawnSync(process.execPath, ["consumer.mjs"], {
  cwd: target,
  encoding: "utf8",
  windowsHide: true,
  env: { ...process.env, TEMP: target, TMP: target, TMPDIR: target },
});
if (child.error) throw child.error;
process.stdout.write(child.stdout);
process.stderr.write(child.stderr);
if (child.status !== 0) process.exitCode = child.status ?? 1;
