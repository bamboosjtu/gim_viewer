import { expect, it, vi } from "vitest";
import { createIfcModelId } from "@gim/gim-sdk/source";
import { collectMobileIfc } from "../ifcSources";

it("keeps source-scoped identity and containment while isolating an unreadable sibling", async () => {
  const path = "models/plant.ifc";
  const read = vi.fn(async (entry: string) =>
    entry === path
      ? [
          "#12=IFCBUILDINGSTOREY('Floor$',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);",
          "#24=IFCDOOR('aB$',$,'D1',$,$,$,#51,$,2.,1.);",
          "#30=IFCRELCONTAINEDINSPATIALSTRUCTURE('Rel',$,$,$,(#24),#12);",
        ].join("\n")
      : undefined,
  );
  const result = await collectMobileIfc(["unreadable.ifc", path], read);
  expect(result.models[0].parseError).toBeTruthy();
  expect(result.models[1]).toMatchObject({
    objectCount: 1,
    spatialEntityCount: 1,
  });
  const [object] = result.objects;
  expect(object).toMatchObject({
    modelId: createIfcModelId(path),
    expressId: 24,
    globalId: "aB$",
    sourceName: "D1",
    sourcePath: path,
    spatialKeys: [result.nodes[0].key],
  });
  expect(result.nodes[0].directObjectKeys).toEqual([object.key]);
  expect(read).toHaveBeenCalledTimes(2);
});

it("preserves valid empty DATA and reports malformed or ambiguous inputs", async () => {
  const read = vi.fn(async (path: string) =>
    path === "empty.ifc"
      ? "ISO-10303-21; HEADER; ENDSEC; DATA; ENDSEC; END-ISO-10303-21;"
      : "unreadable STEP records",
  );
  const { models } = await collectMobileIfc(
    ["empty.ifc", "bad.ifc", "A.ifc", "a.ifc"],
    read,
  );
  expect(models[0].parseError).toBeUndefined();
  expect(models.slice(1).every((row) => !!row.parseError)).toBe(true);
  expect(read).toHaveBeenCalledTimes(2);
});

it("does not publish a previous session after an asynchronous read", async () => {
  const controller = new AbortController();
  const read = vi.fn(async () => {
    controller.abort();
    return "#1=IFCWALL($);";
  });
  await expect(
    collectMobileIfc(["one.ifc", "two.ifc"], read, controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(read).toHaveBeenCalledTimes(1);
});

it("uses the segmented scanner for a large IFC and the original text path for a small sibling", async () => {
  const parts = [
    "#1=IFCWALL('A',$,'墙',$,$,$,$,$);",
    "#3=IFCBUILDINGSTOREY('B',$,'楼层',$,$,$,$,$,.ELEMENT.,0.);",
    "#5=IFCRELCONTAINEDINSPATIALSTRUCTURE('R',$,$,$,(#1),#3);",
  ];
  const empty = [
    "ISO-10303-21; HEADER; ENDSEC; DATA;",
    " \n ENDSEC; END-ISO-10303-21;",
  ];
  const fixtures: Record<string, string[]> = {
    "wall.ifc": parts,
    "empty.ifc": empty,
  };
  const read = vi.fn(async () => "#4=IFCWINDOW('W',$,'窗',$,$,$,$,$);");
  const paths = ["wall.ifc", "window.ifc", "empty.ifc"];
  const baseline = await collectMobileIfc(
    paths,
    async (path) => fixtures[path]?.join("") ?? read(),
  );
  read.mockClear();
  const segmented = await collectMobileIfc(paths, read, undefined, (path) =>
    fixtures[path]
      ? Promise.resolve({
          segments: fixtures[path],
          sourceBytes: new TextEncoder().encode(fixtures[path].join("")).length,
        })
      : undefined,
  );
  expect(segmented).toEqual(baseline);
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith("window.ifc");
});
