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
    ["input.gim", "--stage", "as-built"],
    ["input.gim", "--stage", "preliminary", "--model", "product"],
    ["input.gim", "--scope", "missing-profile"],
  ]) {
    const r = run(...args);
    assert.equal(r.status, 2);
    assert.equal(r.stdout, "");
    assert.ok(r.stderr.trim());
  }
});

test("unsupported dimensions never start a partial or alternate validation", () => {
  for (const args of [["geometry"], ["attribute", "geometry"], ["semantic"]]) {
    const result = run("absent.gim", ...args.flatMap((name) => ["--dimension", name]));
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /仅支持属性存在性检查|未知校验维度/);
  }
});

test("stage determines model depth before opening a project", () => {
  assert.match(run("absent.gim", "--stage", "as-built").stderr, /设计阶段/);
  assert.match(run("absent.gim", "--stage", "construction", "--model", "generic").stderr, /模型深度/);
});
