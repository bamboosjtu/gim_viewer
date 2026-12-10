import { describe, expect, it, vi } from "vitest";
import { buildMobileModel } from "../model";
import type { MobileModelInput, MobileSemanticCache } from "../modelTypes";

function reader(
  files: Record<string, string>,
  kind: string,
  rootEntry: string,
): MobileModelInput {
  return {
    kind,
    rootEntry,
    sourceSha256: "a".repeat(64),
    signal: new AbortController().signal,
    entries: Object.keys(files).map((path, i) => ({
      id: i + 1,
      path,
      bytes: files[path].length,
    })),
    readText: vi.fn(async (path: string) => {
      if (!(path in files)) throw Error("unavailable " + path);
      return files[path];
    }),
  };
}
function memoryCache() {
  const rows = new Map<string, { identity: string; value: unknown }>();
  const cache: MobileSemanticCache = {
    load: async (d, id) => {
      const r = rows.get(d);
      return r?.identity === id ? structuredClone(r.value) : undefined;
    },
    save: async (d, id, value) => {
      rows.set(d, { identity: id, value: structuredClone(value) });
    },
  };
  return { cache, rows };
}

describe("Android semantic queries", () => {
  it("returns stable assembly slots and reads only the chosen part's original family fields", async () => {
    const input = reader(
      {
        "device.cbm": "ENTITYNAME=Device\nOBJECTMODELPOINTER=a.dev",
        "a.dev":
          "SYMBOLNAME=Root\nSUBDEVICES.NUM=3\nSUBDEVICE1=b.dev\nSUBDEVICE2=b.dev",
        "b.dev": "SYMBOLNAME=Part\nBASEFAMILY=b.fam",
        "b.fam": "Phase=相序=A",
      },
      "equipment",
      "device.cbm",
    );
    const { cache } = memoryCache(),
      model = await buildMobileModel(input, cache);
    expect(input.readText).not.toHaveBeenCalledWith("b.fam");
    const [a, b] = model.children("assembly", model.roots("assembly")[0].key);
    expect([a.key, b.key]).toEqual(["device.cbm/sub:1", "device.cbm/sub:2"]);
    expect(model.ancestors("assembly", b.key)).toEqual(["device.cbm"]);
    expect(model.search("assembly", "part", 1)).toEqual([a]);
    const detail = await model.detail("assembly", b.key);
    expect(detail.fields).toContainEqual({
      label: "相序",
      value: "A",
      path: "b.fam",
      line: 1,
    });
    expect(detail.links[0].key).toBe("device.cbm");
    const calls = vi.mocked(input.readText).mock.calls.length;
    const restored = await buildMobileModel(input, cache);
    expect(restored.summary).toEqual(model.summary);
    expect(input.readText).toHaveBeenCalledTimes(calls);
  });
  it("keeps the healthy sibling when an assembly cycles or references a missing target", async () => {
    const input = reader(
      {
        "a.dev":
          "SUBDEVICES.NUM=3\nSUBDEVICE0=a.dev\nSUBDEVICE1=missing.dev\nSUBDEVICE2=good.dev",
        "good.dev": "SYMBOLNAME=Good",
      },
      "equipment",
      "a.dev",
    );
    const m = await buildMobileModel(input);
    expect(m.summary.partial).toBe(true);
    expect(m.search("assembly", "Good", 3)[0].key).toBe("a.dev/sub:2");
    expect(m.children("assembly", "a.dev/sub:0")).toEqual([]);
  });
  it("restores station projection Maps and rebuilds a missing navigation domain without source reads", async () => {
    const input = reader(
        {
          "project.cbm": "ENTITYNAME=F4System\nOBJECTMODELPOINTER=unit.dev",
          "unit.dev": "SYMBOLNAME=设备\nBASEFAMILY=u.fam",
          "u.fam": "Projectname=工程中名称=设备一",
        },
        "substation",
        "project.cbm",
      ),
      { cache, rows } = memoryCache();
    const model = await buildMobileModel(input, cache);
    expect(model.reusablePhysical).toBe(true);
    const views = ["inventory", "composition", "source"] as const;
    for (const view of views) expect(model.roots(view)).toHaveLength(1);
    expect(Array.from(rows.keys())).toEqual([
      "source",
      "entities",
      "navigation",
    ]);
    const calls = vi.mocked(input.readText).mock.calls.length;
    rows.delete("navigation");
    const warm = await buildMobileModel(input, cache);
    expect(warm.reusablePhysical).toBe(true);
    expect(warm.summary).toEqual(model.summary);
    expect(input.readText).toHaveBeenCalledTimes(calls);
    for (const view of views)
      expect(warm.children(view, warm.roots(view)[0].key)).toEqual(
        model.children(view, model.roots(view)[0].key),
      );
  });
  it("retries a station's unreadable DEV before reusing its physical plan", async () => {
    const input = reader(
      {
        "project.cbm": "ENTITYNAME=F4System\nOBJECTMODELPOINTER=unit.dev",
        "unit.dev": "SYMBOLNAME=设备",
      },
      "substation",
      "project.cbm",
    );
    const read = input.readText;
    const { cache } = memoryCache();
    const partial = await buildMobileModel(
      {
        ...input,
        readText: async (path) => {
          if (path === "unit.dev") throw Error("read temporarily unavailable");
          return read(path);
        },
      },
      cache,
    );
    expect(partial.reusablePhysical).toBe(false);
    expect((await buildMobileModel(input, cache)).reusablePhysical).toBe(true);
  });
  it("publishes stable physical roots before FAM reads and before warm recognition restores", async () => {
    const input = reader(
      {
        "project.cbm": "ENTITYNAME=F4System\nOBJECTMODELPOINTER=unit.dev",
        "unit.dev": "SYMBOLNAME=设备\nBASEFAMILY=u.fam",
        "u.fam": "Projectname=工程中名称=设备一",
        "nested/site.ifc": "ISO-10303-21;\nDATA;\nENDSEC;\nEND-ISO-10303-21;",
      },
      "substation",
      "project.cbm",
    );
    const read = input.readText;
    let allowFamilies!: () => void;
    const waiting = new Promise<void>((resolve) => {
      allowFamilies = resolve;
    });
    input.readText = vi.fn(async (path) => {
      if (path === "u.fam") await waiting;
      return read(path);
    });
    const publishPhysical = vi.fn();
    const { cache } = memoryCache();
    const cold = buildMobileModel({ ...input, publishPhysical }, cache);
    await vi.waitFor(() => expect(publishPhysical).toHaveBeenCalledOnce());
    const physical: import("../scenePlan").MobilePhysicalPlan =
      publishPhysical.mock.calls[0][0];
    expect(physical.ifcPaths).toEqual(["nested/site.ifc"]);
    expect(physical.roots).toHaveLength(1);
    expect(read).not.toHaveBeenCalledWith("nested/site.ifc");
    allowFamilies();
    const result = await cold;
    const finalRoot = result.scene!().roots[0];
    expect(physical.roots[0]).toMatchObject({
      id: finalRoot.id,
      sourceId: finalRoot.sourceId,
      devPath: "unit.dev",
      placementMatrix: finalRoot.placementMatrix,
    });
    const calls = vi.mocked(input.readText).mock.calls.length;
    let allowEntities!: () => void;
    const entities = new Promise<void>((resolve) => {
      allowEntities = resolve;
    });
    const warmPublish = vi.fn();
    const warm = buildMobileModel(
      { ...input, publishPhysical: warmPublish },
      {
        ...cache,
        load: async (domain, identity) => {
          if (domain === "entities") await entities;
          return cache.load(domain, identity);
        },
      },
    );
    await vi.waitFor(() => expect(warmPublish).toHaveBeenCalledOnce());
    expect(warmPublish.mock.calls[0][0]).toEqual(physical);
    allowEntities();
    expect((await warm).summary).toEqual(result.summary);
    expect(input.readText).toHaveBeenCalledTimes(calls);
  });
});
