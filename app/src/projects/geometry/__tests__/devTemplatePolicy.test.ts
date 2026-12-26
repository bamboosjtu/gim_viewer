import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GEOMETRY_CACHE_VERSION } from "@gim/contracts-native";
import { afterEach, expect, it, vi } from "vitest";
import { devTemplateFingerprint } from "../../../../scripts/devTemplateFingerprint";
import type { DevInput, DevOutput } from "../devWorkerProtocol";
import { devTemplateTransfers, type DevTemplate } from "../devTemplate";

const { memory, stage, transfers, compile, transactions } = vi.hoisted(() => ({
  memory: new Map<string, { policy: string; value: unknown }>(),
  stage: vi.fn<() => Promise<boolean>>(),
  transfers: vi.fn<(list: Transferable[]) => void>(),
  compile: vi.fn<(path: string, lod: number) => void>(),
  transactions: {
    writing: undefined as Promise<boolean> | undefined,
    events: [] as string[],
  },
}));
vi.mock("../../semantic/cache", () => ({
  createSemanticCache: (scope: string) => ({
    domains: async (prefix: string) =>
      new Set(
        [...memory.keys()].flatMap((key) => {
          const [source, domain] = JSON.parse(key) as [string, string];
          return source === scope && domain.startsWith(prefix) ? [domain] : [];
        }),
      ),
    load: async (domain: string, policy: string) => {
      transactions.events.push("read:" + domain);
      await transactions.writing;
      const record = memory.get(JSON.stringify([scope, domain]));
      transactions.events.push("loaded:" + domain);
      return record?.policy === policy
        ? structuredClone(record.value)
        : undefined;
    },
    startWrite: async (domain: string, policy: string, value: unknown) => {
      transactions.events.push("write:" + domain);
      const snapshot = structuredClone(value);
      const committed = (stage() ?? Promise.resolve(true)).then((success) => {
        if (success)
          memory.set(JSON.stringify([scope, domain]), {
            policy,
            value: snapshot,
          });
        transactions.writing = undefined;
        return success;
      });
      transactions.writing = committed;
      return { committed };
    },
  }),
}));
vi.mock("../devTemplate", async (original) => ({
  ...(await original<typeof import("../devTemplate")>()),
  DevTemplateCompiler: class {
    retainedLeafBuffers = new WeakSet<ArrayBuffer>();
    start(path: string, lod: number) {
      return { steps: this.build(path, lod), retainedBytes: () => 0 };
    }
    async *build(path: string, lod: number) {
      yield;
      compile(path, lod);
      const positions = new Float32Array([1, 0, 0]);
      return {
        path,
        lod,
        parts: [],
        meshes: new Map([
          ["part", { positions, normals: new Float32Array([0, 0, 1]) }],
        ]),
        bytes: 24,
        retryable: false,
      };
    }
  },
}));

async function openWorker(
  sha: string,
  fingerprint: string,
  matrixLayout?: import("@gim/gim-sdk/parser").MatrixLayout,
) {
  vi.resetModules();
  let next = 0;
  const pending = new Map<number, (output: DevOutput) => void>();
  const worker = {
    onmessage: undefined as ((event: { data: DevInput }) => void) | undefined,
    postMessage: (output: DevOutput, transfer: Transferable[]) => {
      transfers(transfer);
      pending.get(output.id)?.(structuredClone(output, { transfer }));
      pending.delete(output.id);
    },
  };
  vi.stubGlobal("__GIM_DEV_TEMPLATE_BUILD__", fingerprint);
  vi.stubGlobal("self", worker);
  await import("../dev.worker");
  worker.onmessage!({ data: { type: "open", sha, entries: [], matrixLayout } });
  return (path: string, lod: 0 | 1 | 2) =>
    new Promise<boolean>((resolve, reject) => {
      const id = ++next;
      pending.set(id, (output) => {
        if (output.type === "template") resolve(output.cached);
        else
          reject(
            new Error(
              output.type === "error"
                ? output.message
                : "Unexpected DEV Worker response: " + output.type,
            ),
          );
      });
      worker.onmessage!({ data: { type: "build", id, path, lod } });
    });
}

afterEach(() => {
  memory.clear();
  stage.mockReset();
  transfers.mockClear();
  compile.mockClear();
  transactions.events.length = 0;
  transactions.writing = undefined;
  vi.unstubAllGlobals();
});

it("serves a cold L0 during an IndexedDB write and admits a warm read before the queued write", async () => {
  const prime = await openWorker("sha", "release");
  expect(await prime("warm.dev", 0)).toBe(false);
  const build = await openWorker("sha", "release");
  let finish!: (committed: boolean) => void;
  stage.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  expect(await build("large.dev", 0)).toBe(false);
  const warm = build("warm.dev", 0);
  await vi.waitFor(() =>
    expect(transactions.events).toContain('read:["dev","warm.dev",0]'),
  );
  expect(await build("small.dev", 0)).toBe(false);
  expect(transfers.mock.lastCall?.[0]).toEqual([]);
  expect(transactions.events).not.toContain('read:["dev","small.dev",0]');
  expect(transactions.events).not.toContain('write:["dev","small.dev",0]');
  finish(true);
  expect(await warm).toBe(true);
  await vi.waitFor(() =>
    expect(transactions.events).toContain('write:["dev","small.dev",0]'),
  );
  expect(
    transactions.events.indexOf('loaded:["dev","warm.dev",0]'),
  ).toBeLessThan(transactions.events.indexOf('write:["dev","small.dev",0]'));
  expect(await build("small.dev", 0)).toBe(true);
  expect(
    compile.mock.calls.filter(([path]) => path === "small.dev"),
  ).toHaveLength(1);
});

it("transfers exclusive geometry after staging and compiles an explicit L2 while the write is pending", async () => {
  let finish!: (committed: boolean) => void;
  stage.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const build = await openWorker("sha", "release");
  expect(await build("A.dev", 0)).toBe(false);
  expect(memory.size).toBe(0);
  const transferred = transfers.mock.lastCall![0] as ArrayBuffer[];
  expect(transferred.map((buffer) => buffer.byteLength)).toEqual([0, 0]);
  expect(await build("B.dev", 2)).toBe(false);
  expect(compile).toHaveBeenCalledWith("B.dev", 2);
  expect(memory.size).toBe(0);
  finish(true);
  expect(await build("A.dev", 0)).toBe(true);
  expect(
    (transfers.mock.lastCall![0] as ArrayBuffer[]).map(
      (buffer) => buffer.byteLength,
    ),
  ).toEqual([0, 0]);
});

it("reuses the same built compiler and invalidates actual core or mobile LOD changes", async () => {
  const dir = await mkdtemp(join(process.env.TEMP!, "dev-compile-"));
  const core = join(dir, "core.ts"),
    entry = join(dir, "compiler.ts"),
    ui = join(dir, "screen.ts");
  await writeFile(core, "export const radius = 2;");
  await writeFile(
    entry,
    "import { radius } from './core'; export const dimensions = [radius, 1];",
  );
  const first = await devTemplateFingerprint(entry);
  const read = await openWorker("sha", first);
  expect(await read("A.dev", 0)).toBe(false);
  expect(await read("A.dev", 1)).toBe(false);
  expect(await read("a.dev", 0)).toBe(false);
  expect(memory.size).toBe(2);
  expect(await read("A.dev", 1)).toBe(false);
  expect(await read("A.dev", 1)).toBe(true);
  expect(await read("A.dev", 2)).toBe(false);
  expect(await read("A.dev", 2)).toBe(false);
  expect(memory.size).toBe(3);
  expect([...memory.values()][0].policy).toBe(
    [
      GEOMETRY_CACHE_VERSION,
      "mobile-dev-template-v1",
      first,
      "auto-matrix-v1",
      "project-column-major",
    ].join("|"),
  );

  await writeFile(ui, "export const label = 'new label';");
  const same = await devTemplateFingerprint(entry);
  expect(same).toBe(first);
  expect(await (await openWorker("sha", same))("A.dev", 0)).toBe(true);
  expect(await (await openWorker("other-source", same))("A.dev", 0)).toBe(
    false,
  );
  await writeFile(core, "export const radius = 3;");
  const newCore = await devTemplateFingerprint(entry);
  expect(await (await openWorker("sha", newCore))("A.dev", 0)).toBe(false);
  await writeFile(
    entry,
    "import { radius } from './core'; export const dimensions = [radius, 4];",
  );
  const newLod = await devTemplateFingerprint(entry);
  expect(await (await openWorker("sha", newLod))("A.dev", 0)).toBe(false);
  expect(await (await openWorker("sha", newLod))("A.dev", 0)).toBe(true);
});

it("isolates automatic template reuse by the inherited matrix layout", async () => {
  const initial = await openWorker("sha", "release", "project-column-major");
  expect(await initial("A.dev", 0)).toBe(false);
  const changed = await openWorker("sha", "release", "a3-21-example");
  expect(await changed("A.dev", 0)).toBe(false);
  const repeated = await openWorker("sha", "release", "a3-21-example");
  expect(await repeated("A.dev", 0)).toBe(true);
});

it("keeps hot-reloaded development workers out of the persistent production cache", async () => {
  const build = await openWorker("sha", "release-fingerprint");
  expect(await build("A.dev", 0)).toBe(false);
  const dev = await openWorker("sha", "");
  expect(await dev("A.dev", 0)).toBe(false);
  expect(await dev("A.dev", 0)).toBe(false);
  expect(
    await (
      await openWorker("sha", "release-fingerprint")
    )("A.dev", 0),
  ).toBe(true);
});

it("moves a backing buffer once and keeps a cached leaf usable", () => {
  const shared = new Float32Array([1, 2, 3]);
  const owned = new Float32Array([4, 5, 6, 7, 8, 9]);
  const template: DevTemplate = {
    path: "A.dev",
    lod: 1,
    parts: [],
    meshes: new Map([
      ["a", { positions: shared, normals: owned.subarray(0, 3) }],
      ["b", { positions: owned.subarray(3), normals: shared }],
    ]),
    diagnostics: [],
    missing: 0,
    bytes: 36,
    retryable: false,
    visited: 2,
  };
  const transfer = devTemplateTransfers(template, new WeakSet([shared.buffer]));
  expect(transfer).toEqual([owned.buffer]);
  const received = structuredClone(template, { transfer });
  expect(owned.byteLength).toBe(0);
  expect([...shared]).toEqual([1, 2, 3]);
  expect([...received.meshes.get("a")!.normals]).toEqual([4, 5, 6]);
  expect(received.meshes.get("b")!.positions.buffer).toBe(
    received.meshes.get("a")!.normals.buffer,
  );
});
