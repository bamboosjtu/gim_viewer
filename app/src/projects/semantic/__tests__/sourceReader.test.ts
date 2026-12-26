import { expect, it, vi } from "vitest";
import { buildMobileModel } from "../model";
import { SemanticSourceReader } from "../sourceReader";

const entries = [
  { id: 1, path: "root.cbm", bytes: 1 },
  { id: 2, path: "unit.dev", bytes: 3 },
];
it("groups actual reference hints once and decodes each entry at its own boundary", async () => {
  const transfer = vi.fn(async () => new TextEncoder().encode("A站").buffer);
  const reader = new SemanticSourceReader(entries, transfer);
  reader.prefetch(["root.cbm", "unit.dev", "root.cbm"]);
  await expect(reader.read("unit.dev")).resolves.toBe("站");
  await expect(reader.read("root.cbm")).resolves.toBe("A");
  expect(transfer).toHaveBeenCalledTimes(1);
  expect(reader.counts).toEqual({ batches: 1, bytes: 4 });
});
it("recovers healthy entries after one failed grouped read", async () => {
  const reader = new SemanticSourceReader(entries, async (ranges) => {
    if (ranges.some((r) => r.entryId === 1)) throw Error("missing source");
    return new TextEncoder().encode("DEV").buffer;
  });
  const results = await Promise.allSettled(
    entries.map((e) => reader.read(e.path)),
  );
  expect(results[0].status).toBe("rejected");
  expect(results[1]).toEqual({ status: "fulfilled", value: "DEV" });
});

it("rejects all outstanding reads after an unexpected batch setup error and allows a retry", async () => {
  let fail = true;
  const broken = {
    id: 1,
    path: "root.cbm",
    get bytes() {
      if (fail) throw Error("invalid source metadata");
      return 1;
    },
  };
  const reader = new SemanticSourceReader(
    [broken, entries[1]],
    async () => new TextEncoder().encode("A").buffer,
  );
  const result = await Promise.allSettled([
    reader.read(broken.path),
    reader.read(entries[1].path),
  ]);
  expect(result).toEqual([
    { status: "rejected", reason: Error("invalid source metadata") },
    { status: "rejected", reason: Error("invalid source metadata") },
  ]);
  fail = false;
  await expect(reader.read(broken.path)).resolves.toBe("A");
});

it("refills referenced FAM windows in source order without duplicating shared files", async () => {
  const names = Array.from({ length: 513 }, (_, i) => "f" + i + ".fam");
  const text = [
    "ENTITYNAME=F4System\nOBJECTMODELPOINTER=unit.dev",
    [
      "SYMBOLNAME=unit",
      ...[...names, names[0]].map((n, i) => "BASEFAMILY" + i + "=" + n),
    ].join("\n"),
    ...names.map((_, i) => "K" + i + "=V" + i),
  ];
  const entries = ["project.cbm", "unit.dev", ...names].map((path, i) => ({
    id: i + 1,
    path,
    bytes: text[i].length,
  }));
  const batches: number[][] = [];
  const r = new SemanticSourceReader(entries, async (ranges) => {
    if (ranges[0].entryId > 2) batches.push(ranges.map((x) => x.entryId));
    return new TextEncoder().encode(
      ranges.map((x) => text[x.entryId - 1]).join(""),
    ).buffer;
  });
  const input = {
    entries,
    kind: "substation",
    rootEntry: entries[0].path,
    sourceSha256: "a".repeat(64),
    signal: new AbortController().signal,
    readText: r.read,
    prefetchDocuments: r.prefetch,
  };
  const result = await buildMobileModel(input);
  expect(result.summary.counts.entities).toBeGreaterThan(0);
  expect(batches.flat()).toEqual(names.map((_, i) => i + 3));
  expect(batches.map((b) => b.length)).toEqual([256, 256, 1]);
});

it("stops the grouped retry loop when the session is cancelled", async () => {
  const controller = new AbortController();
  const transfer = vi.fn(async () => {
    controller.abort();
    throw new DOMException("closed", "AbortError");
  });
  const r = new SemanticSourceReader(entries, transfer, controller.signal);
  const outcomes = await Promise.allSettled(entries.map((e) => r.read(e.path)));
  expect(
    outcomes.every(
      (x) => x.status === "rejected" && x.reason.name === "AbortError",
    ),
  ).toBe(true);
  expect(transfer).toHaveBeenCalledTimes(1);
});

it("bounds ordered windows by bytes and leaves large or unrelated files on demand", async () => {
  const size = 256 * 1024;
  const entries = Array.from({ length: 19 }, (_, id) => ({
    id,
    path: id + ".fam",
    bytes: id === 0 ? size + 1 : size,
  }));
  const paths = entries.slice(0, 18).map((e) => e.path);
  const batches: number[][] = [];
  const r = new SemanticSourceReader(entries, async (ranges) => {
    batches.push(ranges.map((x) => x.entryId));
    return new ArrayBuffer(ranges.reduce((total, r) => total + r.length, 0));
  });
  const next = r.prefetch(paths, 0);
  expect(next).toBe(17);
  await r.read(paths[16]);
  expect(r.prefetch(paths, next)).toBe(18);
  await r.read(paths[17]);
  expect(batches).toEqual([entries.slice(1, 17).map((e) => e.id), [17]]);
  await r.read(paths[0]);
  expect(batches.at(-1)).toEqual([0]);
});

it("cancels during isolated retries and ignores a late successful transfer", async () => {
  const controller = new AbortController();
  const transfer = vi.fn(async (ranges: { length: number }[]) => {
    if (ranges.length > 1) throw Error("group failed");
    controller.abort();
    return new ArrayBuffer(ranges[0].length);
  });
  const r = new SemanticSourceReader(entries, transfer, controller.signal);
  const results = await Promise.allSettled(entries.map((e) => r.read(e.path)));
  expect(results.map((x) => x.status === "rejected" && x.reason.name)).toEqual([
    "AbortError",
    "AbortError",
  ]);
  expect(transfer).toHaveBeenCalledTimes(2);
  expect(r.counts).toEqual({ batches: 0, bytes: 0 });
});
