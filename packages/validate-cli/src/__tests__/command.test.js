import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const command = fileURLToPath(
  new URL("../../dist/command.js", import.meta.url),
);
const run = (...args) =>
  spawnSync(process.execPath, [command, ...args], {
    encoding: "utf8",
    windowsHide: true,
  });
test("offline CLI exposes help and returns 2 for invalid invocation", () => {
  assert.match(run("--help").stdout, /--scope/);
  assert.equal(run("--version").status, 0);
  for (const args of [
    [],
    ["input.gim", "--format", "xml"],
    ["input.gim", "--scope", "missing-profile"],
  ]) {
    const r = run(...args);
    assert.equal(r.status, 2);
    assert.equal(r.stdout, "");
    assert.ok(r.stderr.trim());
  }
});
