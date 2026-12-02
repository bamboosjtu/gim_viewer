import { expect, it, vi } from "vitest";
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
