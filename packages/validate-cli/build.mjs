import { build } from "esbuild";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve, join } from "node:path";
const root = import.meta.dirname,
  crate = resolve(root, "../../crates/gim-archive-reader");
const manifest = join(crate, "Cargo.toml"),
  release = process.env.VALIDATE_RELEASE === "1";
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
  conditions: ["gim-source"],
  target: "node22",
  banner: {
    js: "import { createRequire as createNodeRequire } from 'node:module';const require=createNodeRequire(import.meta.url);",
  },
});
