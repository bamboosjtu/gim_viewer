import { describe, expect, it } from "vitest";
import { buildLineGimGraphFromTexts } from "../lineCbmParserCore.js";
import { lineInventory } from "../lineInventory.js";
import {
  lineInventoryHandoff,
  restoreLineInventoryGraph,
} from "../lineInventoryGraph.js";
import { LineParserTextCache } from "../lineParserCache.js";
import { parseLineDev } from "../lineDevParser.js";
import { parseLineFam } from "../lineFamParser.js";
import { nodeAttributeFiles } from "../lineSourceBindings.js";
import { extractLineMapData } from "../lineMapData.js";
import { parseLineAttributesFromCache } from "../lineAttrParserCore.js";
import type { LineAttributeIndex } from "../lineAttributeTypes.js";

function fixture(text: Record<string, string>) {
  const files = Object.entries(text).map(([path, text]) => ({ path, text }));
  const cache = new LineParserTextCache(files);
  const graph = buildLineGimGraphFromTexts(files, cache);
  const reads: string[] = [];
  const reader = {
    resolve: (ref: string, owner: string) =>
      cache.resolveOriginalPath(ref, owner),
    modelFields: (path: string) => {
      reads.push(path);
      return cache.parse("dev", path, parseLineDev);
    },
    familyFields: (path: string) => cache.parse("fam", path, parseLineFam),
  };
  return { cache, graph, reader, reads };
}
const lineFiles = {
  "Cbm/project.cbm": "SUBSYSTEM=line.cbm",
  "Cbm/line.cbm":
    "ENTITYNAME=F3System\nGROUP0=a.cbm\nGROUP1=b.cbm\nGROUP2=span.cbm",
  "Cbm/a.cbm":
    "ENTITYNAME=F4System\nGROUPTYPE=TOWER\nTOWER0=body.cbm\nBASE0.BASE=base.cbm\nSTRING0.STRING=string.cbm\nBASEFAMILY=site.fam",
  "Cbm/b.cbm": "ENTITYNAME=F4System\nGROUPTYPE=TOWER\nTOWER0=body.cbm",
  "Cbm/body.cbm":
    "ENTITYNAME=Tower_Device\nBASEFAMILY=body.fam\nOBJECTMODELPOINTER=tower.dev\nATTACHMENT=unowned.fam",
  "Cbm/base.cbm":
    "ENTITYNAME=Tower_Device\nBASEFAMILY=base.fam\nOBJECTMODELPOINTER=base.dev",
  "Cbm/string.cbm":
    "ENTITYNAME=Tower_Device\nBASEFAMILY=string.fam\nOBJECTMODELPOINTER=string.dev",
  "Cbm/span.cbm":
    "ENTITYNAME=F4System\nGROUPTYPE=WIRE\nWIRETYPE=CONDUCTOR\nSUBDEVICE0=wire.cbm\nSUBDEVICE1=spacer.cbm\nSUBDEVICE2=damper.cbm\nSUBDEVICE3=spacer.cbm",
  "Cbm/wire.cbm": "ENTITYNAME=WIRE\nOBJECTMODELPOINTER=wire.dev",
  "Cbm/spacer.cbm": "ENTITYNAME=Wire_Device\nOBJECTMODELPOINTER=spacer.dev",
  "Cbm/damper.cbm": "ENTITYNAME=Wire_Device\nOBJECTMODELPOINTER=damper.dev",
  "Dev/tower.dev": "DEVICETYPE=TOWER\nBASEFAMILY=technical.fam",
  "Dev/base.dev": "DEVICETYPE=BASE",
  "Dev/string.dev": "DEVICETYPE=STRING\nSOLIDMODEL0=assembly.phm",
  "Dev/assembly.phm":
    "SOLIDMODEL0=fitting.dev\nSOLIDMODEL1=disc.dev\nSOLIDMODEL2=disc.dev",
  "Dev/disc.dev": "DEVICETYPE=INSULATOR",
  "Dev/fitting.dev": "DEVICETYPE=FITTINGS",
  "Dev/wire.dev": "DEVICETYPE=WIRE",
  "Dev/spacer.dev": "DEVICETYPE=SPACER",
  "Dev/damper.dev": "DEVICETYPE=DAMPER",
  "Library/spare.dev": "DEVICETYPE=BASE",
  "Fam/site.fam": "转角=LINEANGLE=1",
  "Fam/body.fam": "呼高=NOMINALHEIGHT=25\n杆塔编号=TOWERNUMBER=N7",
  "Fam/technical.fam": "呼高=NOMINALHEIGHT=65",
  "Fam/base.fam": "呼高=NOMINALHEIGHT=88",
  "Fam/string.fam": "呼高=NOMINALHEIGHT=99",
  "Fam/unowned.fam": "转角=LINEANGLE=0",
};

describe("source-based line inventory", () => {
  it("separates placed objects, component occurrences and shared physical templates without coordinates", async () => {
    const { graph, reader, reads } = fixture(lineFiles);
    const result = await lineInventory(graph, reader);
    expect(result.pending).toEqual([]);
    expect(result.complete).toBe(true);
    const ids = result.entities.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    const instances = result.entities.filter((e) => e.level === "instance");
    expect(instances.map((e) => e.entityTypeId).sort()).toEqual(
      [
        "BASE",
        "CONDUCTOR",
        "DAMPER",
        "SPACER",
        "SPACER",
        "STRING",
        "TOWER",
        "TOWER",
      ]
        .map((c) => "line:" + c)
        .sort(),
    );
    const string = instances.find((e) => e.entityTypeId === "line:STRING")!;
    const components = result.entities.filter((e) => e.level === "component");
    expect(components.map((e) => e.entityTypeId)).toEqual([
      "line:FITTINGS",
      "line:INSULATOR",
      "line:INSULATOR",
    ]);
    expect(
      components.every(
        (e) => e.ownerId === string.id && e.parentId === string.id,
      ),
    ).toBe(true);
    expect(result.relations).toContainEqual({
      kind: "instance-of",
      from: components[2].id,
      to: "template:dev/disc.dev",
    });
    expect(result.entities.filter((e) => e.level === "template")).toHaveLength(
      8,
    );
    expect(reads).toHaveLength(new Set(reads).size);
    expect(reads).not.toContain("Library/spare.dev");
    const from = (id: string) =>
      result.families
        .filter((f) => f.entityId === id)
        .map((f) => f.path)
        .sort();
    expect(from("tower:cbm/a.cbm")).toEqual(["Fam/body.fam", "Fam/site.fam"]);
    expect(from("tower:cbm/b.cbm")).toEqual(["Fam/body.fam"]);
    expect(from("template:dev/tower.dev")).toEqual(["Fam/technical.fam"]);
    expect(result.families.some((f) => f.path === "Fam/unowned.fam")).toBe(
      false,
    );
    const packed = JSON.parse(JSON.stringify(lineInventoryHandoff(graph)));
    const restored = restoreLineInventoryGraph(
      packed.sourceGraph,
      graph.filesByType.cbm,
    );
    expect(await lineInventory(restored, reader)).toEqual(result);
  });
  it("uses the owning FAM for each tower marker field, including when the site has its own FAM", () => {
    const { graph, cache } = fixture({
      ...lineFiles,
      "Cbm/a.cbm": lineFiles["Cbm/a.cbm"] + "\nBLHA=30,110,10",
    });
    const payloads = parseLineAttributesFromCache(graph, cache);
    const attrs: LineAttributeIndex = {
      famBySourcePath: new Map(),
      famByFileNameLower: new Map(),
      devBySourcePath: new Map(),
      devByFileNameLower: new Map(),
    };
    for (const row of payloads.famPayloads) {
      const byKey = attrs.famBySourcePath.get(row.source_path) ?? new Map();
      byKey.set(row.prop_key, [row]);
      attrs.famBySourcePath.set(row.source_path, byKey);
    }
    expect(
      nodeAttributeFiles(graph.nodesByPath.get("Cbm/body.cbm")!).families.map(
        (e) => e.path,
      ),
    ).toEqual(["Fam/body.fam"]);
    expect(extractLineMapData(graph, attrs).towers[0]).toMatchObject({
      towerNumber: "N7",
      towerHeight: "25",
      turnAngle: "1",
    });
  });
  it("retains source-addressed gaps for missing slots, conflicting roles, ambiguous references, cycles and disconnected CBM", async () => {
    const { graph, reader } = fixture({
      ...lineFiles,
      "Cbm/a.cbm": lineFiles["Cbm/a.cbm"] + "\nTOWERS.NUM=2\nBASE1=body.cbm",
      "Cbm/b.cbm": "ENTITYNAME=F4System\nGROUPTYPE=TOWER\nTOWER0=missing.cbm",
      "Dev/disc.dev":
        "DEVICETYPE=INSULATOR\nSOLIDMODEL0=string.dev\nSUBDEVICE0=duplicate.dev",
      "A/duplicate.dev": "DEVICETYPE=BASE",
      "B/duplicate.dev": "DEVICETYPE=BASE",
      "Cbm/orphan.cbm": "ENTITYNAME=Wire_Device",
    });
    const r = await lineInventory(graph, reader);
    expect(r.complete).toBe(false);
    for (const [source, field] of [
      ["Cbm/a.cbm", "TOWERS.NUM"],
      ["Cbm/b.cbm", "TOWER0"],
      ["Cbm/orphan.cbm", "CBM"],
      ["Dev/disc.dev", "SUBDEVICE0"],
      ["Dev/string.dev", "装配"],
    ])
      expect(r.pending).toContainEqual(
        expect.objectContaining({ field, sourceIds: [source] }),
      );
    expect(r.blockedEntityIds).toEqual(
      expect.arrayContaining(["tower:cbm/a.cbm", "tower:cbm/b.cbm"]),
    );
    expect(
      r.families.some(
        (f) => f.path === "Fam/body.fam" && f.entityId.startsWith("tower:"),
      ),
    ).toBe(false);
    expect(
      r.entities.some((e) => e.sourceIds.includes("A/duplicate.dev")),
    ).toBe(false);
  });
});

it("separates declared generic, missing, conflicting, unresolved and mismatched placements",async()=>{
 const {graph,reader}=fixture({...lineFiles,"Dev/spacer.dev":"DEVICETYPE=OTHERS","Dev/base.dev":"DEVICETYPE=OTHERS"});
 const r=await lineInventory(graph,reader);
 const generic=r.entities.filter(e=>e.recognitionStatus==="generic");
 expect(generic.filter(e=>e.level==="template")).toHaveLength(2);
 expect(generic.filter(e=>e.level==="instance")).toHaveLength(2);
 expect(r.entities.some(e=>e.recognitionStatus==="slot-mismatch")).toBe(true);
 expect(r.complete).toBe(false);
 for(const [dev,status] of [["NAME=x","missing-type"],["DEVICETYPE=OTHERS\nDEVICETYPE=DAMPER","type-conflict"]]){
  const a=fixture({...lineFiles,"Dev/spacer.dev":dev});
  expect((await lineInventory(a.graph,a.reader)).entities.some(e=>e.recognitionStatus===status)).toBe(true);
 }
 const lost=fixture({...lineFiles,"Cbm/spacer.cbm":"ENTITYNAME=Wire_Device\nOBJECTMODELPOINTER=absent.dev"});
 expect((await lineInventory(lost.graph,lost.reader)).entities.some(e=>e.recognitionStatus==="unresolved-reference")).toBe(true);
});
