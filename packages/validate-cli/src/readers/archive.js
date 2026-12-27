import {
  mkdtemp,
  realpath,
  lstat,
  rm,
  mkdir,
  writeFile,
  readdir,
  rename,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { extractProcess } from "./process.js";
import { archiveFiles, readPrivateFile } from "./files.js";

function live(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}
async function reap(root) {
  for (const e of await readdir(root, { withFileTypes: true })) {
    if (!e.isDirectory() || !/^(?:run-|gc-)[a-z0-9]{6}$/i.test(e.name))
      continue;
    const dir = join(root, e.name);
    try {
      const lease = JSON.parse(
        (await readPrivateFile(dir, "owner.json", undefined, 2048)).toString(
          "utf8",
        ),
      );
      if (
        lease.kind !== "validate-cli-v1" ||
        live(lease.pid) ||
        (await realpath(dir)) !== dir
      )
        continue;
      let child;
      try {
        child = Number(
          (await readPrivateFile(dir, "reader.pid", undefined, 32)).toString(
            "utf8",
          ),
        );
      } catch (error) {
        if (error.code !== "ENOENT") continue;
      }
      if (child !== undefined && live(child)) continue;
      const claimed = join(root, e.name.replace(/^run-/, "gc-"));
      if (dir !== claimed) await rename(dir, claimed);
      if ((await realpath(claimed)) === claimed)
        await rm(claimed, { recursive: true, force: true });
    } catch {
      /* Ignore foreign, locked or concurrently released directories. */
    }
  }
}
async function privateRun(options) {
  const parent = await realpath(options.tempRoot ?? tmpdir());
  const root = join(parent, "gim-validate-cli-v1");
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory() || (await realpath(root)) !== root)
    throw new Error("Invalid archive temporary root");
  await reap(root);
  return mkdtemp(join(root, "run-"));
}
function failure(error, runId, operation, pathKind) {
  return Object.assign(error, {
    runId,
    stage: "work",
    operation,
    pathKind,
    osCode: error.errno,
  });
}
export async function withArchive(input, consume, options = {}) {
  const runId = randomUUID();
  const dir = await privateRun(options).catch((e) => {
    throw failure(e, runId, "prepare-run", "work");
  });
  let failed = false;
  try {
    await writeFile(
      join(dir, "owner.json"),
      JSON.stringify({ kind: "validate-cli-v1", pid: process.pid, runId }),
      { flag: "wx", mode: 0o600 },
    ).catch((e) => {
      throw failure(e, runId, "create-owner", "owner");
    });
    const executable =
      "gim-archive-reader" + (process.platform === "win32" ? ".exe" : "");
    const binary =
      options.binary ??
      fileURLToPath(new URL("./" + executable, import.meta.url));
    const receipt = await extractProcess(
      binary,
      resolve(input),
      dir,
      runId,
      options,
    );
    options.signal?.throwIfAborted();
    const reader = await archiveFiles(dir, runId, receipt).catch((error) => {
      throw Object.assign(error, {
        runId,
        stage: "manifest",
        operation: "verify-manifest",
        pathKind: "manifest",
      });
    });
    const value = await consume(reader, runId);
    reader.assertIntegrity();
    options.signal?.throwIfAborted();
    return value;
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      if ((await realpath(dir)) === dir)
        await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      // Keep the original operation if cleanup also failed.
      if (!failed) throw failure(error, runId, "release-run", "work");
    }
  }
}
