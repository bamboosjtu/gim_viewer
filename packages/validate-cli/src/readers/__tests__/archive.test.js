import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, realpath, lstat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { archiveFiles, extractProcess } from "../../../dist/index.js";
const binary = fileURLToPath(
  new URL(
    "../../../dist/gim-archive-reader" +
      (process.platform === "win32" ? ".exe" : ""),
    import.meta.url,
  ),
);
const input = { sha256: "a".repeat(64), magic: "GIMPKGS" };
async function fixture(mutator = () => {}) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "validate-manifest-")),
  );
  const entries = ["A/model.ifc", "B/model.ifc"].map((path, entryId) => ({
    path,
    entryId,
    storagePath: "entry-" + entryId,
    size: 1,
  }));
  const manifest = {
    schemaVersion: 1,
    protocolVersion: 1,
    readerVersion: "0.1.0",
    runId: "test",
    input,
    entryCount: 2,
    totalBytes: 2,
    entries,
  };
  mutator(manifest);
  const raw = Buffer.from(JSON.stringify(manifest));
  await writeFile(join(dir, "manifest.json"), raw);
  return {
    dir,
    receipt: {
      sha256: createHash("sha256").update(raw).digest("hex"),
      entryCount: 2,
      totalBytes: 2,
    },
  };
}
test("published manifest keeps both candidates and validates physical sizes", async () => {
  const { dir, receipt } = await fixture();
  const reader = await archiveFiles(dir, "test", receipt);
  assert.deepEqual(
    reader.entryIndex.basenameCandidates("model.ifc"),
    reader.paths,
  );
  await writeFile(join(dir, "entry-0"), "x");
  assert.equal(await reader.readText("A/model.ifc"), "x");
  await writeFile(join(dir, "entry-1"), "long");
  await assert.rejects(
    reader.readBytes("B/model.ifc"),
    /Invalid published file/,
  );
});
test("rejects altered digest and unsafe storage mapping", async () => {
  const { dir, receipt } = await fixture(
    (m) => (m.entries[0].storagePath = "../entry-0"),
  );
  await assert.rejects(archiveFiles(dir, "test", receipt), /entry/);
  await assert.rejects(
    archiveFiles(dir, "test", { ...receipt, sha256: "0".repeat(64) }),
    /digest/,
  );
});
test("spawn failure, handshake expiry, and pre-cancel never publish", async () => {
  const dir = await mkdtemp(join(tmpdir(), "validate-spawn-"));
  await assert.rejects(
    extractProcess(join(dir, "missing.exe"), "absent", dir, "test"),
  );
  await assert.rejects(
    extractProcess(binary, "absent", dir, "test", { startTimeout: 0 }),
  );
  await assert.rejects(
    extractProcess(binary, "absent", dir, "test", {
      signal: AbortSignal.abort(),
    }),
  );
  await assert.rejects(lstat(join(dir, "manifest.json")), { code: "ENOENT" });
});
test("Rust exits on control EOF even while waiting for start", async () => {
  const dir = await mkdtemp(join(tmpdir(), "validate-eof-"));
  const proc = spawn(
    binary,
    [
      "extract",
      "--input",
      "absent",
      "--work-dir",
      dir,
      "--run-id",
      "test",
      "--protocol-version",
      "1",
    ],
    { windowsHide: true },
  );
  const closed = once(proc, "close");
  const lines = createInterface({ input: proc.stdout });
  try {
    const [line] = await once(lines, "line");
    assert.equal(JSON.parse(line).type, "ready");
    proc.stdin.end();
    assert.equal((await closed)[0], 2);
  } finally {
    proc.kill();
    lines.close();
  }
});

test("reader keeps stage, system error, category and exit status without source path disclosure", async()=>{
  const parent=await realpath(await mkdtemp(join(tmpdir(),"读档 空格-")));
  const src=join(parent,"not-present.gim");
  await assert.rejects(extractProcess(binary,src,parent,"native-stage"),err=>{
    assert.equal(err.code,"IO");assert.equal(err.operation,"open-input");
    assert.equal(err.pathKind,"input");assert.equal(err.stage,"extract");
    assert.equal(err.runId,"native-stage");assert.equal(err.entriesWritten,0);
    assert.ok(Number.isInteger(err.osCode));assert.equal(err.exitCode,2);
    assert.ok(!err.message.includes(parent));return true;
  });
  await assert.rejects(extractProcess(binary,src,parent,"collision"),{operation:"create-pid",pathKind:"pid",exitCode:2});
  await assert.rejects(lstat(join(parent,"manifest.json")), {code:"ENOENT"});
});
test("packed members preserve boundaries and reject overlapping offsets",async()=>{
 const packed=({entries})=>entries.forEach((e,i)=>Object.assign(e,{storagePath:"page-0",offset:i}));
 const {dir,receipt}=await fixture(packed);
 await writeFile(join(dir,"page-0"),"xy");
 const a=await archiveFiles(dir,"test",receipt);
 assert.equal(await a.readText("B/model.ifc"),"y");
 assert.equal(await a.readText("A/model.ifc"),"x");
 const bad=await fixture(rows=>{packed(rows);rows.entries[1].offset=0;});
 await assert.rejects(archiveFiles(bad.dir,"test",bad.receipt),/page/);
});
