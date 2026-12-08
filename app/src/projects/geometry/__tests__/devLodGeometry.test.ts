import { expect, it } from "vitest";
import { compileDevSource } from "../devSource";
import { createDevCsgBackend } from "../../viewer/devCsgBackend";
import { DevTemplateCompiler } from "../devTemplate";
import { SemanticSourceReader } from "../../semantic/sourceReader";

const box = '<Cuboid L="300" W="300" H="300"/>';
const plate =
  '<CircularFixedPlate L="80" W="80" T="5" CS="20" N="3" MH="0" D="4"/>';
const entity = (id: number, body: string, visible = true) =>
  '<Entity ID="' + id + '" Visible="' + visible + '">' + body + "</Entity>";
const wrap = (rows: string) =>
  "<Device><Entities>" + rows + "</Entities></Device>";

it.each([0, 1])(
  "isolates a malformed MOD in assembly slot %i",
  async (badSlot) => {
    const leaves = ["good.mod", "good.mod"];
    leaves[badSlot] = "bad.mod";
    const files = new Map([
      ["root.dev", "SOLIDMODELS.NUM=1\nSOLIDMODEL0=body.phm"],
      ["body.phm", `SOLIDS.NUM=2\nSOLIDS0=${leaves[0]}\nSOLIDS1=${leaves[1]}`],
      ["good.mod", wrap(entity(1, box))],
      ["bad.mod", "<Device>"],
    ]);
    const compiler = new DevTemplateCompiler(
      Array.from(files, ([path, text], id) => ({
        path,
        id,
        bytes: text.length,
      })),
      {
        read: async (path) => files.get(path)!,
        prefetch() {},
        readBinary: async () => new Uint8Array(),
      },
      "sha",
    );
    const result = await compiler.build("root.dev", 0);
    expect(result.parts.map((part) => part.assemblyPath)).toEqual([
      `solid:0/solid:${1 - badSlot}`,
    ]);
    expect(result.missing).toBe(1);
    expect(result.diagnostics).toEqual([expect.stringMatching(/^bad\.mod /)]);
  },
);

it("shows the first operand in the distance and evaluates the actual Boolean difference in L2", () => {
  const xml = wrap(
    entity(1, box, false) +
      entity(2, box, false) +
      entity(3, '<Boolean Type="Difference" Entity1="1" Entity2="2"/>'),
  );
  for (const lod of [0, 1] as const) {
    const object = compileDevSource("a.mod", "sha", xml, lod).objects.find(
      (o) => o.entityId === 3,
    );
    expect(object?.geometry?.quality).toBe("preview-only");
  }
  const fine = compileDevSource(
    "a.mod",
    "sha",
    xml,
    2,
    createDevCsgBackend,
  ).objects.find((o) => o.entityId === 3);
  expect(fine?.availability).toBe("empty");
  expect(fine?.geometry).toBeUndefined();
});

it.each([1, 2] as const)(
  "reports partial MOD reads and memory deferrals during L%s compilation",
  async (lod) => {
    const files = new Map([
      ["root.dev", "SOLIDMODELS.NUM=2\nSOLIDMODEL0=a.mod\nSOLIDMODEL1=b.mod"],
      ["a.mod", wrap(entity(1, box))],
      ["b.mod", wrap(entity(2, box))],
    ]);
    let failedRead = true;
    const compiler = new DevTemplateCompiler(
      Array.from(files, ([path, text], id) => ({
        path,
        id,
        bytes: text.length,
      })),
      {
        read: async (path) => {
          if (path === "b.mod" && failedRead) throw Error("source read failed");
          return files.get(path)!;
        },
        prefetch() {},
        readBinary: async () => new Uint8Array(),
      },
      "sha",
    );
    const failed = await compiler.build("root.dev", lod);
    expect(failed.parts.map((part) => part.assemblyPath)).toEqual(["solid:0"]);
    expect(failed).toMatchObject({ missing: 1, retryable: true });
    failedRead = false;
    const limited = await compiler.build(
      "root.dev",
      lod,
      failed.bytes + 3 * 96,
    );
    expect(limited.parts.map((part) => part.assemblyPath)).toEqual(["solid:0"]);
    expect(limited).toMatchObject({ memoryDeferred: true, retryable: true });
    const complete = await compiler.build("root.dev", lod);
    expect(complete.parts.map((part) => part.assemblyPath)).toEqual([
      "solid:0",
      "solid:1",
    ]);
    expect(complete).toMatchObject({ missing: 0, retryable: false });
    expect(complete.memoryDeferred).toBeUndefined();
  },
);

it("keeps the largest available part in an all-small assembly and recovers all source parts in L2", async () => {
  async function compile(rows: string) {
    const files = new Map([
      ["x.dev", "SOLIDMODELS.NUM=1\nSOLIDMODEL0=body.phm"],
      ["body.phm", "SOLIDS.NUM=1\nSOLIDS0=x.mod"],
      ["x.mod", wrap(rows)],
    ]);
    const compiler = new DevTemplateCompiler(
      [...files.keys()].map((path, id) => ({
        id,
        path,
        bytes: files.get(path)!.length,
      })),
      {
        read: async (p) => files.get(p)!,
        prefetch: () => {},
        readBinary: async () => new Uint8Array(),
      },
      "sha",
    );
    return Promise.all(
      ([0, 1, 2] as const).map(async (lod) => {
        const result = await compiler.build("x.dev", lod);
        return [result.parts.length, result.omittedSmall ?? 0];
      }),
    );
  }
  expect(await compile(entity(1, box) + entity(2, plate))).toEqual([
    [1, 1],
    [1, 1],
    [2, 0],
  ]);
  expect(await compile(entity(1, plate) + entity(2, plate))).toEqual([
    [1, 1],
    [1, 1],
    [2, 0],
  ]);
});

it("batches declarations and leaves across siblings without changing placed addresses", async () => {
  const files = new Map([
    [
      "root.dev",
      "SUBDEVICES.NUM=3\nSUBDEVICE0=a.dev\nSUBDEVICE1=b.dev\nSUBDEVICE2=a.dev",
    ],
    ["a.dev", "SOLIDMODELS.NUM=1\nSOLIDMODEL0=a.phm"],
    ["b.dev", "SOLIDMODELS.NUM=1\nSOLIDMODEL0=b.phm"],
    ["a.phm", "SOLIDS.NUM=1\nSOLIDS0=a.mod"],
    ["b.phm", "SOLIDS.NUM=1\nSOLIDS0=b.mod"],
    ["a.mod", wrap(entity(1, box))],
    ["b.mod", wrap(entity(2, box))],
  ]);
  const bytes = [...files.values()].map((value) =>
    new TextEncoder().encode(value),
  );
  const entries = [...files.keys()].map((path, id) => ({
    path,
    id,
    bytes: bytes[id].length,
  }));
  const batches: string[][] = [];
  const reader = new SemanticSourceReader(entries, async (ranges) => {
    batches.push(ranges.map((r) => entries[r.entryId].path));
    const output = new Uint8Array(ranges.reduce((n, r) => n + r.length, 0));
    let next = 0;
    for (const r of ranges) {
      output.set(
        bytes[r.entryId].subarray(r.offset, r.offset + r.length),
        next,
      );
      next += r.length;
    }
    return output.buffer;
  });
  const compiler = new DevTemplateCompiler(entries, reader, "sha");
  const result = await compiler.build("root.dev", 0);
  expect(batches).toEqual([
    ["root.dev"],
    ["a.dev", "b.dev"],
    ["a.phm", "b.phm"],
    ["a.mod", "b.mod"],
  ]);
  expect(result.parts.map((p) => p.assemblyPath)).toEqual([
    "sub:0/solid:0/solid:0",
    "sub:1/solid:0/solid:0",
    "sub:2/solid:0/solid:0",
  ]);
  expect(result.missing).toBe(0);
});
