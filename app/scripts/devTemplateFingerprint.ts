import { createHash } from "node:crypto";
import { build } from "esbuild";

/** Hash executable compiler code and its reachable dependencies once per Android build. */
export async function devTemplateFingerprint(
  entryPoint: string,
): Promise<string> {
  const result = await build({
    entryPoints: [entryPoint],
    bundle: true,
    treeShaking: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "chrome74",
    minify: true,
    legalComments: "none",
  });
  return createHash("sha256")
    .update(result.outputFiles[0].contents)
    .digest("hex");
}
