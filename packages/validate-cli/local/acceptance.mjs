import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readdir, readFile, realpath } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { join, resolve } from "node:path";
import { readProjectSnapshot, makeReport } from "../dist/index.js";

const args = process.argv.slice(2),
  mode = args[0];
const tmp = await realpath(new URL("../../../tmp/", import.meta.url));
if (mode === "child") {
  await readProjectSnapshot(args[1], {}, { tempRoot: args[2] });
} else {
  if (args.length !== 2)
    throw new Error("Pass local workspace GIM paths for line and substation");
  for (const [i, input] of args.entries()) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(input)) hash.update(chunk);
    const snapshot = await readProjectSnapshot(
      input,
      { defaults: { stage: "construction", modelType: "product" } },
      { tempRoot: tmp },
    );
    assert.equal(snapshot.input.sha256, hash.digest("hex"));
    assert.equal(snapshot.input.magic, i === 0 ? "GIMPKGT" : "GIMPKGS");
    assert.ok(
      snapshot.entities.length &&
        snapshot.scopeCoverage.length &&
        snapshot.attributes.length,
    );
    const report = makeReport(snapshot, {
      scope: snapshot.context.discipline + "-basic",
    });
    assert.equal(report.assessment, "attribute-presence");
    assert.ok(report.summary.checkedRuleCount > 0);
    assert.equal(
      report.summary.candidateEntityCount,
      snapshot.entities.filter((e) => e.level === "instance").length,
    );
    console.log(
      JSON.stringify({
        sha256: snapshot.input.sha256,
        magic: snapshot.input.magic,
        entities: snapshot.entities.length,
        attributes: snapshot.attributes.length,
        checked: report.summary.checkedRuleCount,
        diagnostics: snapshot.diagnostics.length,
        scopes: snapshot.scopeCoverage.length,
      }),
    );
  }
  const tempRoot = await mkdtemp(join(tmp, "validate-owner-"));
  const child = spawn(
    process.execPath,
    [process.argv[1], "child", resolve(args[1]), tempRoot],
    {
      windowsHide: true,
      stdio: "ignore",
      env: { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp },
    },
  );
  const exit = once(child, "close");
  let readerPid;
  try {
    for (let i = 0; i < 500 && !readerPid; i++) {
      const root = join(tempRoot, "gim-validate-cli-v1");
      try {
        for (const dir of await readdir(root)) {
          const value = Number(
            await readFile(join(root, dir, "reader.pid"), "utf8"),
          );
          if (value > 0) {
            readerPid = value;
            break;
          }
        }
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
      if (!readerPid) await delay(10);
    }
    assert.ok(readerPid, "reader started");
    child.kill("SIGKILL");
    await exit;
    const alive = () => {
      try {
        process.kill(readerPid, 0);
        return true;
      } catch (e) {
        if (e.code === "ESRCH") return false;
        throw e;
      }
    };
    for (let i = 0; i < 100 && alive(); i++) await delay(50);
    assert.ok(!alive(), "Rust must stop when its owner dies");
    await readProjectSnapshot(args[0], {}, { tempRoot });
    assert.deepEqual(await readdir(join(tempRoot, "gim-validate-cli-v1")), []);
    console.log("Owner death, reader termination and recovery verified");
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
  }
}
