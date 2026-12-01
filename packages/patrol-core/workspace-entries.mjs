import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const manifest = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
);
export const patrolAliases = Object.fromEntries(
  Object.entries(manifest.exports)
    .reverse()
    .map(([key, entry]) => [
      manifest.name + key.slice(1),
      fileURLToPath(
        new URL(
          entry.import.replace("./dist/", "./src/").replace(/\.js$/, ".ts"),
          import.meta.url,
        ),
      ),
    ]),
);
