import { it, expect } from "vitest";
import { extractEngineeringSourceGraph } from "../../source/sourceGraph.js";
import { buildTestEngineeringSources } from "../../source/__tests__/fixtures.js";
import { projectEngineeringNavigation } from "../navigation.js";
import { inventoryNameTemplate } from "../inventoryTemplate.js";

async function navigation(other: string) {
  const files: Record<string, string> = {
    "project.cbm": "SUBSYSTEM0=s.cbm",
    "s.cbm":
      "ENTITYNAME=F3System\nSYSTEMNAME1=动力系统\nSUBSYSTEM0=a.cbm\nSUBSYSTEM3=b.cbm",
    "a.cbm": "ENTITYNAME=F4System\nOBJECTMODELPOINTER=w.dev\nBASEFAMILY=a.fam",
    "b.cbm": "ENTITYNAME=F4System\nOBJECTMODELPOINTER=w.dev\nBASEFAMILY=b.fam",
    "a.fam":
      "[工程信息]\n工程中名称=馈线\n三维设计模型编码=K1\n用途划分=控制缆\n起点位置=1号端子箱\n原回路号=＝R123",
    "b.fam": "[工程信息]\n工程中名称=馈线\n三维设计模型编码=K2\n" + other,
    "w.dev": "TYPE=Cable\nSYMBOLNAME=馈线",
  };
  const graph = await extractEngineeringSourceGraph({
    paths: Object.keys(files),
    readText: async (p) => files[p],
  });
  const { sources, snapshot } = buildTestEngineeringSources(
    "test",
    graph,
    [],
    [],
  );
  return { view: projectEngineeringNavigation(sources, snapshot), snapshot };
}
it("uses explicit medium and origin without merging repeated circuit numbers or copying groups into the source tree", async () => {
  const { view, snapshot } = await navigation(
    "用途划分=控制缆\n起点位置=2号端子箱\n原回路号=＝R123",
  );
  expect(snapshot.entities).toHaveLength(2);
  for (const v of [view.inventory!, view.composition]) {
    const leaf = [...v.nodes.values()].filter((n) => n.kind === "entity");
    expect(leaf).toHaveLength(2);
    expect(new Set(leaf.map((n) => n.title)).size).toBe(2);
    expect(new Set(leaf.map((n) => v.nodes.get(n.parent!)?.title))).toEqual(
      new Set(["起点 · 1号端子箱", "起点 · 2号端子箱"]),
    );
    expect(v.nodes.get(v.rootKey)?.entityCount).toBe(2);
  }
  const f4 = [...view.sourceNodes.values()].filter((n) => n.fLevel === "F4");
  expect(new Set(f4.map((n) => n.title)).size).toBe(2);
  expect(f4.every((n) => n.title.includes("馈线"))).toBe(true);
  for (const search of [view.compositionSearch, view.inventorySearch!])
    expect(search.filter((x) => x.searchText.includes("=r123"))).toHaveLength(
      2,
    );
});
it("keeps missing or conflicting usage on the ordinary template path", async () => {
  const { snapshot } = await navigation("用途划分=控制缆\n传输介质=光纤");
  expect(snapshot.entities.filter((x) => x.circuit)).toHaveLength(1);
  expect(inventoryNameTemplate("地线 · 007")).toBe("地线");
});
