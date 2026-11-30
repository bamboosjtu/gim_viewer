// Source aliases belong to workspace builds. Published exports use only dist artifacts.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const manifest = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
);
export const workspaceEntries = Object.fromEntries(
  Object.entries(manifest.exports).map(([key, entry]) => [
    key,
    entry.import.replace("./dist/", "./src/").replace(/\.js$/, ".ts"),
  ]),
);
export const sdkAliases = Object.fromEntries(
  Object.entries(workspaceEntries)
    .reverse()
    .map(([key, path]) => [
      manifest.name + key.slice(1),
      fileURLToPath(new URL(path, import.meta.url)),
    ]),
);
