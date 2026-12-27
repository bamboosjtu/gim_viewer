import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createEntryIndex, parseSourceDocument } from "@gim/gim-sdk/source";
import { readerVersion, protocolVersion } from "./process.js";

export async function readPrivateFile(dir, file, expectedSize, limit) {
  const path = join(dir, file);
  if ((await realpath(dir)) !== dir)
    throw new Error("Archive directory changed");
  const before = await lstat(path, { bigint: true });
  if (
    !before.isFile() ||
    before.size > BigInt(limit) ||
    (expectedSize !== undefined && before.size !== BigInt(expectedSize))
  )
    throw new Error("Invalid published file: " + file);
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const actual = await handle.stat({ bigint: true });
    if (
      !actual.isFile() ||
      actual.dev !== before.dev ||
      actual.ino !== before.ino ||
      actual.size !== before.size ||
      (await realpath(path)) !== path
    )
      throw new Error("Published file changed");
    const bytes = Buffer.alloc(Number(actual.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (!bytesRead) throw new Error("Truncated published file");
      offset += bytesRead;
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

function safeLogicalPath(path) {
  return (
    typeof path === "string" &&
    path.length > 0 &&
    !path.includes("\\") &&
    !path.includes("\0") &&
    !/^[a-z]:/i.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

export async function archiveFiles(dir, runId, receipt) {
  const raw = await readPrivateFile(
    dir,
    "manifest.json",
    undefined,
    128 * 1024 * 1024,
  );
  if (createHash("sha256").update(raw).digest("hex") !== receipt.sha256)
    throw new Error("Archive manifest digest mismatch");
  const m = JSON.parse(raw.toString("utf8"));
  if (
    m.schemaVersion !== 1 ||
    m.protocolVersion !== protocolVersion ||
    m.readerVersion !== readerVersion ||
    m.runId !== runId ||
    !/^[0-9a-f]{64}$/.test(m.input?.sha256) ||
    typeof m.input?.magic !== "string" ||
    !Array.isArray(m.entries) ||
    receipt.entryCount !== m.entryCount ||
    m.entries.length !== m.entryCount ||
    receipt.totalBytes !== m.totalBytes
  )
    throw new Error("Invalid archive manifest");
  const { entries, pages } = indexedEntries(m);
  const paths = [...entries.keys()],
    docs = new Map(),
    texts = new Map();
  // Pages may end early at a standalone member. Budget actual retained bytes,
  // not just the number of pages, to avoid reloading the same metadata for each entity.
  const readPage = pageReader(dir);
  let integrityError;
  async function readBytes(path) {
    const e = entries.get(path);
    if (!e) throw new Error("Unknown archive entry: " + path);
    try {
      if (e.offset !== undefined) {
        const page = await readPage(pages.get(e.storagePath));
        return Buffer.from(page.subarray(e.offset, e.offset + e.size));
      }
      return await readPrivateFile(dir, e.storagePath, e.size, e.size);
    } catch (error) {
      Object.assign(error, {
        runId,
        stage: "read",
        operation: "read-member",
        pathKind: "member",
        entryId: e.entryId,
        osCode: error.errno,
      });
      integrityError ??= error;
      throw error;
    }
  }
  function readText(path) {
    if (!texts.has(path))
      texts.set(
        path,
        readBytes(path).then((bytes) => {
          try {
            return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          } catch {
            return new TextDecoder("gb18030", { fatal: true }).decode(bytes);
          }
        }),
      );
    return texts.get(path);
  }
  function readDocument(path) {
    if (!docs.has(path))
      docs.set(
        path,
        readText(path).then((text) => parseSourceDocument(path, text)),
      );
    return docs.get(path);
  }
  return {
    input: m.input,
    paths,
    entryIndex: createEntryIndex(paths),
    readText,
    readDocument,
    readBytes,
    assertIntegrity() {
      if (integrityError) throw integrityError;
    },
  };
}

function indexedEntries(m) {
  const entries = new Map(),
    pages = new Map();
  let currentPage;
  let total = 0;
  for (const [index, e] of m.entries.entries()) {
    if (
      e.entryId !== index ||
      !safeLogicalPath(e.path) ||
      entries.has(e.path) ||
      !Number.isSafeInteger(e.size) ||
      e.size < 0
    )
      throw new Error("Invalid archive entry");
    if (e.offset === undefined) {
      if (e.storagePath !== "entry-" + index)
        throw Error("Invalid archive entry");
      currentPage = undefined;
    } else {
      if (e.storagePath === "page-" + index) {
        currentPage = { name: e.storagePath, size: 0 };
        pages.set(e.storagePath, currentPage);
      }
      if (
        !currentPage ||
        currentPage.name !== e.storagePath ||
        e.offset !== currentPage.size ||
        e.size > 65536 ||
        currentPage.size + e.size > 4 * 1024 * 1024
      )
        throw Error("Invalid archive entry page");
      currentPage.size += e.size;
    }
    entries.set(e.path, e);
    total += e.size;
  }
  if (!Number.isSafeInteger(total) || total !== m.totalBytes)
    throw new Error("Archive manifest byte count mismatch");
  return { entries, pages };
}

function pageReader(dir) {
  const recent = new Map();
  let retained = 0;
  const maxPageBytes = 256 * 1024 * 1024;
  function readPage(page) {
    let task = recent.get(page.name);
    if (task) recent.delete(page.name);
    else {
      task = readPrivateFile(dir, page.name, page.size, 4 * 1024 * 1024);
      retained += page.size;
    }
    recent.set(page.name, task);
    while (retained > maxPageBytes || recent.size > 512) {
      const oldest = recent.keys().next().value;
      recent.delete(oldest);
      retained -= pages.get(oldest).size;
    }
    return task;
  }
  return readPage;
}
