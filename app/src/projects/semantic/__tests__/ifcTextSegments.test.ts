import { expect, it, vi } from "vitest";
import { readLargeIfc } from "../ifcTextSegments";
import { SemanticSourceReader } from "../sourceReader";

const encoder = new TextEncoder();

it("streams even a multi-GiB declaration and only defers a read that cannot fit the reported memory", async () => {
  const read = vi.fn().mockRejectedValue(new Error("range read reached"));
  await expect(
    readLargeIfc(5 * 1024 ** 3, read, 4 * 1024 * 1024),
  ).rejects.toThrow("range read reached");
  expect(read).toHaveBeenCalledOnce();
  await expect(
    readLargeIfc(5 * 1024 ** 3, read, 4 * 1024 * 1024, undefined, 1024),
  ).rejects.toThrow("内存不足");
  expect(read).toHaveBeenCalledOnce();
});

it("keeps complete STEP declarations across literal, delimiter, Unicode and nested argument boundaries", async () => {
  const statements = [
    "ISO-10303-21;",
    "\nDATA;",
    "\n/* a ; / ' \" * ; */ #12=IFCWALL('a'';中(#1)',(\";()\",((#2))),$);",
    "\n#20=IFCANNOTATION('b','\n;#14=IFCWALL(1);');",
    "\nENDSEC;",
    "\nEND-ISO-10303-21;",
    "\n",
  ];
  const bytes = encoder.encode(statements.join(""));
  const read = async (offset: number, length: number) =>
    bytes.subarray(offset, offset + length);
  const source = await readLargeIfc(bytes.length, read, 1);
  expect(source.segments).toEqual(statements);
  expect(source.sourceBytes).toBe(bytes.length);
});

it("replays from byte zero only for decoding errors, including an invalid UTF-8 sequence at EOF", async () => {
  const bytes = Uint8Array.of(65, 59, 65, 66, 0xb5, 0xe7);
  const read = vi.fn(async (offset: number, length: number) =>
    bytes.subarray(offset, offset + length),
  );
  const data = await readLargeIfc(bytes.length, read, 2);
  expect(data.segments.join("")).toBe("A;AB电");
  expect(read.mock.calls.map(([offset]) => offset)).toEqual([0, 2, 4, 0, 2, 4]);
  const ioFailure = vi.fn(async () => {
    throw new TypeError("IPC failed");
  });
  await expect(readLargeIfc(10, ioFailure, 2)).rejects.toThrow("IPC failed");
  expect(ioFailure).toHaveBeenCalledTimes(1);
});

it("isolates a stale in-flight block before requesting any later range", async () => {
  const controller = new AbortController();
  const read = vi.fn(async () => {
    controller.abort();
    return Uint8Array.of(65);
  });
  await expect(
    readLargeIfc(5, read, 1, controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(read).toHaveBeenCalledTimes(1);
});

it("routes entries before allocation, shares overlapping IFC reads and permits one declaration larger than the IPC batch", async () => {
  const batch = 4 * 1024 * 1024;
  const text = "#1=IFCWALL('" + "x".repeat(batch) + "');";
  const bytes = encoder.encode(text);
  const transfer = vi.fn(
    async (ranges: { offset: number; length: number }[]) => {
      const [r] = ranges;
      return bytes.slice(r.offset, r.offset + r.length).buffer;
    },
  );
  const reader = new SemanticSourceReader(
    [
      { id: 1, path: "large.ifc", bytes: bytes.length },
      { id: 2, path: "small.ifc", bytes: batch },
    ],
    transfer,
  );
  expect(reader.readIfcSegments("small.ifc")).toBeUndefined();
  expect(transfer).not.toHaveBeenCalled();
  const first = reader.readIfcSegments("large.ifc");
  expect(reader.readIfcSegments("large.ifc")).toBe(first);
  expect((await first)?.segments).toEqual([text]);
  expect(transfer.mock.calls.map(([ranges]) => ranges[0].length)).toEqual([
    batch,
    bytes.length - batch,
  ]);
});
