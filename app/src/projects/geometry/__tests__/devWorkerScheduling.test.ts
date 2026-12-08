import { afterEach, expect, it, vi } from "vitest";
import type { DevInput, DevOutput } from "../devWorkerProtocol";
import type { DevTemplate } from "../devTemplate";

afterEach(() => {
  vi.unstubAllGlobals();
});

const box =
  '<Device><Entities><Entity ID="1" Visible="true"><Cuboid L="300" W="300" H="300"/></Entity></Entities></Device>';
const plate =
  '<Device><Entities><Entity ID="1" Visible="true"><CircularFixedPlate L="80" W="80" T="5" CS="20" N="3" MH="0" D="4"/></Entity></Entities></Device>';
const translation = (x: number) =>
  [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1].join(",");

function repeatedRoot(branch: string, count: number) {
  return [
    "SUBDEVICES.NUM=" + count,
    ...Array.from(
      { length: count },
      (_, i) =>
        "SUBDEVICE" +
        i +
        "=" +
        branch +
        "\nTRANSFORMMATRIX" +
        i +
        "=" +
        translation(500 * i),
    ),
  ].join("\n");
}

async function workerHost(files: Map<string, string>) {
  const encoded = [...files.values()].map((text) =>
    new TextEncoder().encode(text),
  );
  const entries = [...files.keys()].map((path, id) => ({
    path,
    id,
    bytes: encoded[id].byteLength,
  }));
  const order: string[] = [];
  let start!: () => void;
  const readingLarge = new Promise<void>((resolve) => {
    start = resolve;
  });
  let id = 0;
  const replies = new Map<number, (output: DevOutput) => void>();
  const host = {
    onmessage: undefined as ((event: { data: DevInput }) => void) | undefined,
    postMessage(output: DevOutput, transfer: Transferable[]) {
      if (output.type === "read") {
        const bytes = new Uint8Array(
          output.ranges.reduce((n, r) => n + r.length, 0),
        );
        let offset = 0;
        for (const range of output.ranges) {
          if (entries[range.entryId].path === "large.dev") start();
          bytes.set(
            encoded[range.entryId].subarray(
              range.offset,
              range.offset + range.length,
            ),
            offset,
          );
          offset += range.length;
        }
        queueMicrotask(() =>
          host.onmessage!({
            data: { type: "bytes", id: output.id, data: bytes.buffer },
          }),
        );
        return;
      }
      if (output.type === "template") order.push(output.template.path);
      replies.get(output.id)?.(structuredClone(output, { transfer }));
      replies.delete(output.id);
    },
  };
  vi.stubGlobal("self", host);
  vi.stubGlobal("__GIM_DEV_TEMPLATE_BUILD__", "");
  vi.resetModules();
  await import("../dev.worker");
  host.onmessage!({ data: { type: "open", entries, sha: "sha" } });
  return {
    order,
    readingLarge,
    entries,
    build(path: string, lod: 0 | 1 | 2) {
      const request = ++id;
      return new Promise<DevTemplate>((resolve, reject) => {
        replies.set(request, (output) => {
          if (output.type === "template") resolve(output.template);
          else
            reject(
              Error(
                output.type === "error"
                  ? output.message
                  : "Unexpected worker response",
              ),
            );
        });
        host.onmessage!({ data: { type: "build", path, lod, id: request } });
      });
    },
  };
}

it("returns a later small DEV while a large root is suspended between real edges", async () => {
  const count = 64;
  const files = new Map([
    ["large.dev", repeatedRoot("row.dev", count)],
    [
      "row.dev",
      "SOLIDMODELS.NUM=1\nSOLIDMODEL0=row.phm\nTRANSFORMMATRIX0=" +
        translation(20),
    ],
    [
      "row.phm",
      "SOLIDS.NUM=3\nSOLIDS0=unit.mod\nSOLIDS1=absent.mod\nSOLIDS2=unit.mod\nTRANSFORMMATRIX2=" +
        translation(-5),
    ],
    ["small.dev", "SOLIDMODELS.NUM=1\nSOLIDMODEL0=unit.mod"],
    ["unit.mod", box],
  ]);
  const host = await workerHost(files);
  const large = host.build("large.dev", 2);
  await host.readingLarge;
  const small = host.build("small.dev", 2);
  const [full, short] = await Promise.all([large, small]);
  expect(host.order).toEqual(["small.dev", "large.dev"]);
  expect(short.parts.map((p) => p.assemblyPath)).toEqual(["solid:0"]);
  expect(full.missing).toBe(count);
  expect(full.meshes.size).toBe(1);
  expect(
    full.parts.map((part) => [part.assemblyPath, part.matrix[12]]),
  ).toEqual(
    Array.from({ length: count }, (_, i) => [
      ["sub:" + i + "/solid:0/solid:0", 500 * i + 20],
      ["sub:" + i + "/solid:0/solid:2", 500 * i + 15],
    ]).flat(),
  );
  const { DevTemplateCompiler } = await import("../devTemplate");
  const serial = await new DevTemplateCompiler(
    host.entries,
    {
      read: async (path) => files.get(path)!,
      readBinary: async () => new Uint8Array(),
      prefetch() {},
    },
    "sha",
  ).build("large.dev", 2);
  expect(full).toEqual(serial);
});

it("chooses one whole-root outline across all-small fragments and keeps the per-edge cycle guard", async () => {
  const files = new Map([
    ["large.dev", repeatedRoot("piece.dev", 48)],
    [
      "piece.dev",
      "SOLIDMODELS.NUM=1\nSOLIDMODEL0=small.mod\nSUBDEVICES.NUM=1\nSUBDEVICE0=large.dev",
    ],
    ["small.mod", plate],
  ]);
  const host = await workerHost(files);
  const full = await host.build("large.dev", 0);
  expect(full.parts.map((part) => part.assemblyPath)).toEqual([
    "sub:0/solid:0",
  ]);
  expect(full.omittedSmall).toBe(47);
  expect(full.missing).toBe(48);
  expect(full.diagnostics.every((row) => row.includes("装配引用成环"))).toBe(
    true,
  );
});
