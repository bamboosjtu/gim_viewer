import { expect, it } from "vitest";
import { extractEngineeringSourceGraph } from "../../source/sourceGraph.js";
import { buildTestEngineeringSources } from "../../source/__tests__/fixtures.js";
import { engineeringInventory } from "../../adapters/engineeringInventory.js";
import { engineeringQuery } from "../../projection/query.js";
import { projectEngineeringNavigation } from "../../projection/navigation.js";
import { bestBrowseClass } from "../browseClassification.js";

it.each([
  ["支架侧架:支架侧架:104", "支架构件"],
  ["普通沟盖板", "沟盖板"],
  ["铸铁篦子", "排水设施"],
  ["消防器材箱", "消防设施"],
])("chooses a specific class for a named proxy %s", (name, label) => {
  expect(
    bestBrowseClass({ category: "U-OBJECT" }, { name, isFacility: true }).label,
  ).toBe(label);
});

async function station(
  host: string,
  part: string,
  child = "SUBDEVICE0=b.dev",
  decl = "",
) {
  const files: Record<string, string> = {
    "project.cbm":
      "ENTITYNAME=F4SYSTEM\nOBJECTMODELPOINTER=a.dev\nSUBDEVICE0=b.cbm",
    "a.dev": host + "\n" + child,
    "b.cbm":
      "ENTITYNAME=PARTINDEX\nOBJECTMODELPOINTER=b.dev\nPARTNAME=&其他\n" + decl,
    "b.dev": part,
  };
  const graph = await extractEngineeringSourceGraph({
    paths: Object.keys(files),
    readText: async (p) => files[p],
  });
  const { sources, snapshot } = buildTestEngineeringSources(
    "pilot",
    graph,
    [],
    [],
  );
  const q = engineeringQuery(snapshot);
  const root = graph.records[0].id;
  const owner = q.memberships.get(root)!.ownerId!;
  const target = graph.records[1]?.id ?? graph.attributeRecords![0].id;
  return {
    graph,
    snapshot,
    sources,
    q,
    root,
    owner,
    target,
    member: q.memberships.get(target)!,
    inventory: engineeringInventory(snapshot, sources),
  };
}

it("offers a useful best match without making it an authoritative inventory type", async () => {
  const { snapshot, sources, inventory } = await station(
    "TYPE=OTHERS\nSYMBOLNAME=站内接地网",
    "TYPE=OTHERS",
  );
  const entity = snapshot.entities[0];
  expect(entity.browseClass).toMatchObject({
    category: "M06",
    label: "接地材料",
  });
  const view = projectEngineeringNavigation(sources, snapshot);
  expect(view.inventory!.rowsByEntity.has(entity.id)).toBe(true);
  expect(view.composition.rowsByEntity.has(entity.id)).toBe(true);
  expect(inventory.entities[0].entityTypeId).toBeNull();
});
it("ranks name and context together, and uses a broad family for anonymous geometry", () => {
  const object = { category: "U-OBJECT" };
  expect(
    bestBrowseClass(object, {
      name: "室外消防泵",
      system: "灭火系统",
      type: ["C02", "建筑构件"],
      isFacility: true,
    }),
  ).toMatchObject({ category: "C06", label: "消防设施" });
  expect(
    bestBrowseClass(object, { name: "代理构件", isFacility: true }),
  ).toMatchObject({ label: "建筑构件", basis: "form" });
});
it("keeps a provisional subtree reachable without extra validation instances", async () => {
  const { sources, snapshot, inventory } = await station(
    "TYPE=SecondaryCabinet",
    "TYPE=HVBushing",
  );
  const view = projectEngineeringNavigation(sources, snapshot);
  const pending = snapshot.pending[0];
  expect(view.inventory!.rowsByEntity.has(pending.id)).toBe(true);
  expect(view.composition.rowsByEntity.has(pending.id)).toBe(true);
  expect(inventory.entities.filter((e) => e.level === "instance")).toHaveLength(
    1,
  );
  expect(snapshot.entities).toHaveLength(1);
});

it("keeps the declared lamp assembly browsable without issuing a false standard type", async () => {
  const { owner, member, target, inventory } = await station(
    "TYPE=Lamps",
    "TYPE=JunctionBox",
  );
  expect(member).toMatchObject({
    ownerId: owner,
    interpretation: { meaning: "part", membershipStatus: "candidate" },
  });
  expect(
    inventory.entities.find((x) => x.id === target)?.entityTypeId,
  ).toBeNull();
});

it.each(["OilImmersedTransformer", "ConverterTransformer"])(
  "confirms an explicit bushing under %s, with or without geometry",
  async (type) => {
    for (const child of ["SUBDEVICE0=b.dev", ""]) {
      const { owner, member, target, inventory, root } = await station(
        "TYPE=" + type,
        "TYPE=HVBushing",
        child,
      );
      expect(member).toMatchObject({
        ownerId: owner,
        parentPartId: root,
        interpretation: { membershipStatus: "confirmed", meaning: "part" },
      });
      expect(inventory.entities.find((e) => e.id === target)).toMatchObject({
        entityTypeId: "component:hv_bushing",
        ownerId: owner,
      });
    }
  },
);
it.each(["SecondaryCabinet", "HVSwitchCabinet", "LightningArrester"])(
  "keeps a physical link to an incompatible %s without confirming ownership",
  async (type) => {
    const { q, owner, member, root, target, inventory } = await station(
      "TYPE=" + type,
      "TYPE=HVBushing",
    );
    expect(member.parentPartId).toBe(root);
    expect(member.interpretation.membershipStatus).not.toBe("confirmed");
    expect(q.tree(owner).nodes.has(target)).toBe(false);
    expect(q.attached(root).map((x) => x.sourceId)).toEqual([target]);
    expect(
      inventory.entities.find((e) => e.id === target)?.entityTypeId,
    ).toBeNull();
  },
);
it("retains a declared subtree under a weak parent without inventing types", async () => {
  const { q, owner, member, target, root } = await station(
    "TYPE=OTHERS\nSYMBOLNAME=主变",
    "TYPE=OTHERS\nSYMBOLNAME=高压套管A",
  );
  expect(member).toMatchObject({
    ownerId: owner,
    parentPartId: root,
    interpretation: { membershipStatus: "candidate", meaning: "part" },
  });
  expect(q.tree(owner).nodes.get(root)?.children).toContain(target);
  expect(member.interpretation.componentType?.status).not.toBe("confirmed");
});
it("uses both aligned declarations even if a generic subassembly has its own grid code", async () => {
  const { owner, member } = await station(
    "TYPE=OTHERS",
    "TYPE=OTHERS\nSYMBOLNAME=高压套管B\nGRIDIDENTIFICATIONSYSTEMCODE=plant-unit-terminal",
  );
  expect(member).toMatchObject({
    ownerId: owner,
    interpretation: {
      membershipStatus: "candidate",
      basis: "declared_assembly_member",
    },
  });
});
it("keeps explicit independent identity separate even under an oil transformer", async () => {
  const { member, owner } = await station(
    "TYPE=OilImmersedTransformer",
    "TYPE=ControlCabinet\nOBJECTROLE=independent",
  );
  expect(member.ownerId).not.toBe(owner);
  expect(member.disposition).toBe("whole_member");
});
it("preserves both placements of a shared template and reports the ambiguous declaration separately", async () => {
  const { graph, inventory, snapshot } = await station(
    "TYPE=OilImmersedTransformer",
    "TYPE=HVBushing",
    "SUBDEVICE0=b.dev\nSUBDEVICE1=b.dev",
  );
  expect(graph.records).toHaveLength(3);
  expect(new Set(snapshot.memberships.map((m) => m.sourceId)).size).toBe(3);
  expect(
    inventory.entities.filter((e) => e.entityTypeId === "component:hv_bushing"),
  ).toHaveLength(0);
  expect(inventory.gaps).toContainEqual(
    expect.objectContaining({ reason: "ambiguous-component" }),
  );
});
it("distinguishes sibling systems and uses the project family without synthesizing records", async () => {
  const files: Record<string, string> = {
    "project.cbm":
      "ENTITYNAME=F1SYSTEM\nBASEFAMILY=project.fam\nSUBSYSTEM0=discipline.cbm",
    "project.fam": "[工程信息]\n工程名称=PROJECTNAME=示例工程",
    "discipline.cbm":
      "ENTITYNAME=F2SYSTEM\nSYSCLASSIFYNAME=A\nSUBSYSTEM0=s1.cbm\nSUBSYSTEM1=s2.cbm",
    "s1.cbm": "ENTITYNAME=F3SYSTEM\nSYSTEMNAME1=照明\nSYSTEMNAME2=一层",
    "s2.cbm": "ENTITYNAME=F3SYSTEM\nSYSTEMNAME1=插座\nSYSTEMNAME2=一层",
  };
  const graph = await extractEngineeringSourceGraph({
    paths: Object.keys(files),
    readText: async (p) => files[p],
  });
  const { sources, snapshot } = buildTestEngineeringSources(
    "pilot",
    graph,
    [],
    [],
  );
  const titles = [
    ...projectEngineeringNavigation(sources, snapshot).sourceNodes.values(),
  ].map((n) => n.title);
  expect(titles).toEqual(
    expect.arrayContaining([
      "F1 示例工程",
      "F2 电气专业〔A〕",
      "F3 照明 / 一层",
      "F3 插座 / 一层",
    ]),
  );
  expect(snapshot.memberships).toHaveLength(0);
});
