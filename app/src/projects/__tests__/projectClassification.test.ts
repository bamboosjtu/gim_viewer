import { describe, expect, it, vi } from "vitest";
import { classifyProject } from "../projectClassification";

function source(files: Record<string, string>) {
  const entries = Object.entries(files).map(([path, text], i) => ({
    id: i + 1,
    path,
    bytes: text.length,
  }));
  const read = vi.fn(async (entry: { path: string }) => files[entry.path]);
  return {
    classify: (magic?: string) => classifyProject(magic, entries, read),
    read,
  };
}

describe("mobile source routing", () => {
  it("gives a transmission header precedence without scanning file bodies", async () => {
    const model = source({ "elsewhere/project.cbm": "", "stray.ifc": "" });
    expect(await model.classify("GIMPKGT")).toEqual({
      kind: "transmission_line",
      rootEntry: "elsewhere/project.cbm",
    });
    expect(model.read).not.toHaveBeenCalled();
  });
  it.each(["GIMPKGS", "7z", "zip"])(
    "uses the sole resolved Device CBM in %s",
    async (magic) => {
      const model = source({
        "root.CBM": "entityname=dEvIcE\nobjectmodelpointer=dev\\BODY.Dev",
        "DEV/body.dev": "",
      });
      expect(await model.classify(magic)).toEqual({
        kind: "equipment",
        rootEntry: "root.CBM",
      });
    },
  );
  it("keeps ambiguous device pointers inspectable", async () => {
    const model = source({
      "a.cbm": "ENTITYNAME=Device\nOBJECTMODELPOINTER=body.dev",
      "one/body.dev": "",
      "two/body.dev": "",
    });
    expect((await model.classify("GIMPKGS")).kind).toBe("unknown");
  });
  it("retains shared children and requires one connected acyclic unwrapped device", async () => {
    const parts = {
      "D/root.dev": "SUBDEVICE0=b.dev\nSUBDEVICE1=b.dev",
      "D/b.dev": "SOLIDMODEL0=shape.phm",
      "P/shape.phm": "",
    };
    expect(await source(parts).classify("zip")).toEqual({
      kind: "equipment",
      rootEntry: "D/root.dev",
    });
    expect(
      (await source({ ...parts, "orphan.dev": "" }).classify("7z")).kind,
    ).toBe("unknown");
    expect(
      (
        await source({ ...parts, "loop.dev": "SUBDEVICE0=loop.dev" }).classify(
          "7z",
        )
      ).kind,
    ).toBe("unknown");
    expect(
      (
        await source({
          ...parts,
          "D/root.dev": "SUBDEVICE0=missing.dev",
        }).classify("7z")
      ).kind,
    ).toBe("unknown");
  });
  it("recognizes station and line evidence without loading IFC or STL", async () => {
    const lines = source({
      "Cbm/project.cbm": "",
      "Dev/a.dev": "",
      "Mod/a.stl": "",
    });
    expect((await lines.classify("zip")).kind).toBe("transmission_line");
    const station = source({
      "x/project.cbm": "",
      "y/b.cbm": "",
      "else/building.ifc": "",
    });
    expect((await station.classify("7z")).kind).toBe("substation");
    expect(station.read).not.toHaveBeenCalled();
    const hybrid = source({
      "Cbm/project.cbm": "TOWERS.NUM=2",
      "station.ifc": "",
    });
    expect((await hybrid.classify("zip")).kind).toBe("hybrid");
  });
});
