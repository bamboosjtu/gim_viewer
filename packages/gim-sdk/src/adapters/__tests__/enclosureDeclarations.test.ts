import { expect, it } from "vitest";
import { extractEngineeringSourceGraph } from "../../source/sourceGraph.js";
import type { IfcSpatialObject } from "../../source/ifcSpatialTypes.js";
import { buildTestEngineeringSources } from "../../source/__tests__/fixtures.js";
import { engineeringQuery } from "../../projection/query.js";

function product(
  id: number,
  ifcType = "IFCBUILDINGELEMENTPROXY",
): IfcSpatialObject {
  return {
    key: "p" + id,
    modelId: "ifc",
    sourcePath: "site.ifc",
    expressId: id,
    globalId: "target",
    ifcType,
    name: "Model-01",
    geometryStatus: "unrepresented",
    parentObjectKey: null,
    childObjectKeys: [],
    relationshipCount: 0,
    hostObjectKey: null,
    spatialKey: null,
    spatialKeys: [],
    spatialContainment: null,
  };
}
async function data(level = "F4SYSTEM", items = [product(1)], alsoDev = false) {
  const entries: Record<string, string> = {
    "project.cbm":
      "ENTITYNAME=" +
      level +
      "\nIFCFILE=site.ifc\nIFCGUID=target\nBASEFAMILY=shell.fam" +
      (alsoDev ? "\nOBJECTMODELPOINTER=shell.dev" : ""),
    "site.ifc": "",
    "shell.fam": "[参数]\nTYPE=PrefabricatedCabin",
    "shell.dev": "TYPE=PrefabricatedCabin",
  };
  const g = await extractEngineeringSourceGraph({
    paths: Object.keys(entries),
    readText: async (p) => entries[p],
  });
  const { snapshot, sources } = buildTestEngineeringSources("x", g, items, []);
  const q = engineeringQuery(snapshot);
  return {
    sources,
    members: sources.ifcRecords.map(
      (x) => q.memberships.get(x.id)!.interpretation,
    ),
  };
}
it("uses an unambiguous F4 family for a generic IFC cabin without changing the raw record", async () => {
  const { members, sources } = await data();
  expect(members[0].standardClass?.id).toBe("equipment:prefabricatedcabin");
  expect(members[0].assembly?.kind).toBe("enclosure");
  expect(
    sources.ifcRecords[0].properties.some(
      (p) => p.value === "PrefabricatedCabin",
    ),
  ).toBe(false);
});
it("rejects organization-only, ambiguous and joint representations as cabin type evidence", async () => {
  for (const r of [
    await data("F3SYSTEM"),
    await data("F4SYSTEM", [product(1), product(2)]),
    await data("F4SYSTEM", [product(1, "IFCWALL")]),
    await data("F4SYSTEM", [product(1)], true),
  ]) {
    expect(
      r.members.every(
        (m) => m.standardClass?.id !== "equipment:prefabricatedcabin",
      ),
    ).toBe(true);
  }
});
