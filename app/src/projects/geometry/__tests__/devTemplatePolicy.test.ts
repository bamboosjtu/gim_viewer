import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GEOMETRY_CACHE_VERSION } from "@gim/contracts-native";
import { afterEach, expect, it, vi } from "vitest";
import { devTemplateFingerprint } from "../../../../scripts/devTemplateFingerprint";
import type { DevInput, DevOutput } from "../devWorkerProtocol";

const memory = vi.hoisted(
  () => new Map<string, { policy: string; value: unknown }>(),
);
vi.mock("../../semantic/cache", () => ({
  createSemanticCache: (scope: string) => ({
    load: (domain: string, policy: string) => {
      const record = memory.get(JSON.stringify([scope, domain]));
      return Promise.resolve(
        record?.policy === policy ? record.value : undefined,
      );
    },
    save: (domain: string, policy: string, value: unknown) => {
      memory.set(JSON.stringify([scope, domain]), { policy, value });
      return Promise.resolve();
    },
    flush: () => Promise.resolve(),
  }),
}));
vi.mock("../devTemplate", () => ({
  DevTemplateCompiler: class {
    build(path: string, lod: number) {
      return Promise.resolve({
        path,
        lod,
        parts: [],
        meshes: new Map(),
        bytes: 1,
        retryable: false,
      });
    }
  },
}));

async function openWorker(sha: string, fingerprint: string) {
  vi.resetModules();
  let reply: (output: DevOutput) => void;
  const worker = {
    onmessage: undefined as ((event: { data: DevInput }) => void) | undefined,
    postMessage: (output: DevOutput) => reply(output),
  };
  vi.stubGlobal("__GIM_DEV_TEMPLATE_BUILD__", fingerprint);
  vi.stubGlobal("self", worker);
  await import("../dev.worker");
  worker.onmessage!({ data: { type: "open", sha, entries: [] } });
  return (path: string, lod: 0 | 1 | 2) =>
    new Promise<boolean>((resolve, reject) => {
      reply = (output) => {
        if (output.type === "template") resolve(output.cached);
        else
          reject(new Error("Unexpected DEV Worker response: " + output.type));
      };
      worker.onmessage!({ data: { type: "build", id: 1, path, lod } });
    });
}

afterEach(() => {
  memory.clear();
  vi.unstubAllGlobals();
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
    [GEOMETRY_CACHE_VERSION, "mobile-dev-template-v1", first].join("|"),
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
