import { sdkAliases } from "./workspace-sdk.mjs";
import { build } from "esbuild";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve, join } from "node:path";
const root = import.meta.dirname,
  crate = resolve(root, "../../crates/gim-archive-reader");
const manifest = join(crate, "Cargo.toml"),
  release = process.env.VALIDATE_RELEASE === "1";
// Compile the reviewed shards against the workbooks before bundling the runtime index.
execFileSync(
  process.env.PYTHON || "python",
  [
    resolve(root, "../validate-core/scripts/check_workbooks.py"),
    "--write-coverage",
  ],
  { stdio: "inherit" },
);
const args = ["build", "--locked", "--manifest-path", manifest];
if (release) args.push("--release");
execFileSync("cargo", args, { stdio: "inherit" });
const metadata = JSON.parse(
  execFileSync(
    "cargo",
    [
      "metadata",
      "--format-version",
      "1",
      "--no-deps",
      "--manifest-path",
      manifest,
    ],
    { encoding: "utf8" },
  ),
);
const binary =
  "gim-archive-reader" + (process.platform === "win32" ? ".exe" : "");
await mkdir(join(root, "dist"), { recursive: true });
await copyFile(
  join(metadata.target_directory, release ? "release" : "debug", binary),
  join(root, "dist", binary),
);
await build({
  absWorkingDir: root,
  entryPoints: ["src/index.js", "src/command.js"],
  define: {
    IFC_ENGINE_VERSION: JSON.stringify(
      JSON.parse(
        await readFile(join(root, "node_modules/web-ifc/package.json"), "utf8"),
      ).version,
    ),
    GIM_SDK_VERSION: JSON.stringify(
      JSON.parse(
        await readFile(resolve(root, "../gim-sdk/package.json"), "utf8"),
      ).version,
    ),
  },
  outdir: "dist",
  bundle: true,
  platform: "node",
  format: "esm",
  alias: sdkAliases,
  target: "node22",
  banner: {
    js: "import { createRequire as createNodeRequire } from 'node:module';const require=createNodeRequire(import.meta.url);",
  },
});

const ifc = join(root, "node_modules/web-ifc"),
  assets = join(root, "dist/ifc");
await mkdir(assets, { recursive: true });
await copyFile(
  join(ifc, "web-ifc-api-node.js"),
  join(assets, "web-ifc-api-node.cjs"),
);
await copyFile(
  join(ifc, "web-ifc-node.wasm"),
  join(assets, "web-ifc-node.wasm"),
);
await copyFile(join(ifc, "LICENSE.md"), join(assets, "LICENSE.md"));
