import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const workspaceTemp = fileURLToPath(
  new URL("../tmp/tests/", import.meta.url),
);
mkdirSync(workspaceTemp, { recursive: true });
Object.assign(process.env, {
  TEMP: workspaceTemp,
  TMP: workspaceTemp,
  TMPDIR: workspaceTemp,
});

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [entry, ...args] = process.argv.slice(2);
  if (!entry) throw Error("A Node entrypoint is required");
  const child = spawnSync(process.execPath, [entry, ...args], {
    stdio: "inherit",
    windowsHide: true,
  });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
}
