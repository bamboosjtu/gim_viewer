import { it, expect } from "vitest";
import { extractEngineeringSourceGraph } from "../../source/sourceGraph.js";
import { buildTestEngineeringSources } from "../../source/__tests__/fixtures.js";
import { engineeringQuery } from "../../projection/query.js";
import { engineeringInventory } from "../../adapters/engineeringInventory.js";
import { engineeringObjectEvidence } from "../../adapters/objectEvidence.js";
import { normalizeEngineeringModel } from "../normalize.js";

async function station(parent: string, child: string, declared = true) {
  const files: Record<string, string> = {
    "project.cbm":
      "ENTITYNAME=F4SYSTEM\nOBJECTMODELPOINTER=p.dev" +
      (declared ? "\nSUBDEVICE0=part.cbm" : ""),
    "part.cbm":
      "ENTITYNAME=PARTINDEX\nOBJECTMODELPOINTER=c.dev\nPARTNAME=&其他",
    "p.dev": parent + "\nSUBDEVICE4=c.dev\n实物ID=host",
    "c.dev": child,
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
  const q = engineeringQuery(snapshot);
  const parentId = graph.records[0].id,
    childId = graph.records[1].id;
  const member = q.memberships.get(childId)!,
    owner = q.memberships.get(parentId)!.ownerId!;
  return {
    parentId,
    childId,
    member,
    owner,
    q,
    snapshot,
    graph,
    inventory: engineeringInventory(snapshot, sources),
  };
}

const box = "TYPE=TerminalBox\nSYMBOLNAME=5号主变压器 A相 监测箱";
const rail =
  "TYPE=OTHERS\nSYMBOLNAME=5号主变压器 A相 监测箱 · 安装导轨\n工程中名称=5号主变压器 A相 监测箱 · 安装导轨\n上级实物ID=host\n设备编码=slot";
const bus = "TYPE=EnclosedBus\nSYMBOLNAME=进线桥";
const section =
  "TYPE=EnclosedBus\n设备类别=封闭母线\nSYMBOLNAME=母排分支箱\n实物ID=child\n上级实物ID=host";

it.each([
  ["Lamps", "场地照明灯", "灯头"],
  ["PowerBox", "动力箱", "安装轨"],
  ["MaintenanceBox", "检修箱", "箱体外壳"],
  ["GroundingMaterial", "接地材料", "接地端子"],
  ["CableTermination", "电缆终端", "安装接口"],
])(
  "keeps a local role under the physical %s host",
  async (type, host, part) => {
    const name = "6号主变 " + host;
    const { member, owner } = await station(
      "TYPE=" + type + "\nSYMBOLNAME=" + name,
      "TYPE=OTHERS\nSYMBOLNAME=" +
        name +
        " · " +
        part +
        "\n工程中名称=" +
        name +
        " · " +
        part,
    );
    expect(member.ownerId).toBe(owner);
    expect(member.interpretation.materialBoundary?.localName).toBe(part);
    expect(member.interpretation.purpose?.id).toBeUndefined();
    expect(member.interpretation.assembly?.role).toBeTruthy();
  },
);

it("scopes both names to a proven material parent without erasing source or upgrading checks", async () => {
  const { owner, childId, member, graph, inventory, q } = await station(
    box,
    rail,
  );
  expect(q.entities.size).toBe(1);
  expect(member.ownerId).toBe(owner);
  expect(member.interpretation).toMatchObject({
    sourceName: "5号主变压器 A相 监测箱 · 安装导轨",
    meaning: "part",
    membershipStatus: "candidate",
    assembly: { kind: "structure" },
    materialBoundary: { localName: "安装导轨", quantity: "unspecified" },
  });
  expect(member.interpretation.category).not.toBe("E01");
  expect(member.interpretation.purpose?.id).toBeUndefined();
  expect(member.interpretation.assembly?.phase).toBeUndefined();
  expect(graph.records[1].name).toContain("5号主变压器");
  expect(inventory.entities.find((x) => x.id === childId)).toMatchObject({
    level: "component",
    entityTypeId: null,
    ownerId: owner,
  });
});

it("keeps physical parent and a separate unconfirmed counting boundary for a typed child of the same material", async () => {
  const { q, member, owner, parentId } = await station(
    bus,
    section + "\n计量单位=套",
  );
  expect(member.parentPartId).toBe(parentId);
  expect(member.ownerId).not.toBe(owner);
  expect(q.attached(parentId)).toEqual([member]);
  expect(member.interpretation).toMatchObject({
    meaning: "object",
    independent: false,
    standardClass: { id: "material:enclosedbus" },
    materialBoundary: { sameType: true, quantity: "unspecified" },
  });
  expect(q.entities.get(member.ownerId!)).toMatchObject({
    boundaryEvidence: "same_material_assembly",
    boundaryStatus: "candidate",
  });
});

it("keeps the declared type when a same-type accessory explicitly shares quantity", async () => {
  const { member, owner, q } = await station(
    bus,
    section + "\n计量方式=随上级计量",
  );
  expect(q.entities.size).toBe(1);
  expect(member.ownerId).toBe(owner);
  expect(member.interpretation).toMatchObject({
    meaning: "part",
    membershipStatus: "candidate",
    standardClass: { id: "material:enclosedbus" },
    materialBoundary: { sameType: true, quantity: "included" },
  });
});
it.each([
  "OBJECTROLE=independent",
  "独立计量=是",
  "独立计量=否\n计量方式=单独计量",
  "上级实物ID=another",
])(
  "does not merge a separately measured, independent or disputed item (%s)",
  async (declaration) => {
    const { member, owner, q } = await station(box, rail + "\n" + declaration);
    expect(member.ownerId).not.toBe(owner);
    expect(q.entities.size).toBe(2);
    expect(member.interpretation.meaning).toBe("object");
  },
);
it("can follow a distinctive physical accessory without PARTINDEX but refuses to join on a similar prefix", async () => {
  const { owner, member } = await station(
    box,
    "TYPE=OTHERS\nSYMBOLNAME=5号主变压器 A相 监测箱 / 安装导轨",
    false,
  );
  expect(member.ownerId).toBe(owner);
  const different = await station(
    box,
    "TYPE=OTHERS\nSYMBOLNAME=5号主变压器 A相 监测箱备用 / 安装导轨",
    false,
  );
  expect(different.member.ownerId).not.toBe(different.owner);
});
it("does not turn a local transformer designation into a material accessory", async () => {
  const { owner, member, q } = await station(
    box,
    "TYPE=OilImmersedTransformer\nSYMBOLNAME=5号主变压器 A相 监测箱 · 2号主变压器\n工程中名称=5号主变压器 A相 监测箱 · 2号主变压器\nOBJECTROLE=独立",
  );
  expect(member.ownerId).not.toBe(owner);
  expect(q.entities.get(member.ownerId!)?.name).toBe("2号主变");
  expect(member.interpretation.standardClass?.id).toBe(
    "equipment:oilimmersedtransformer",
  );
});

it("preserves raw evidence and the local role when child IDs sort before the parent", async () => {
  const { graph } = await station(box, rail);
  const rows = engineeringObjectEvidence(graph, graph.records);
  const input = rows
    .map((r, i) => ({
      ...r,
      sourceId: i ? "a" : "z",
      assemblyParentId: i ? "z" : undefined,
      composition: r.composition?.map((e) => ({
        ...e,
        parentSourceIds: ["z"],
      })),
    }))
    .reverse();
  const original = structuredClone(input);
  const q = engineeringQuery(normalizeEngineeringModel("scope", input));
  expect(input).toEqual(original);
  expect(q.memberships.get("a")?.ownerId).toBe(q.memberships.get("z")?.ownerId);
  expect(
    q.memberships.get("a")?.interpretation.materialBoundary?.localName,
  ).toBe("安装导轨");
});

it("requires both a compatible material host and matching local name when only MODEL qualifies a terminal board", async () => {
  const child = "TYPE=OTHERS\nSYMBOLNAME=灯端子板\nMODEL=室外灯-X_灯端子板";
  const lamp = "TYPE=Lamps\nSYMBOLNAME=室外灯-x";
  const a = await station(lamp, child, false);
  expect(a.member.ownerId).toBe(a.owner);
  expect(a.member.interpretation).toMatchObject({
    membershipStatus: "candidate",
    assembly: { role: "端子板" },
  });
  for (const b of [
    await station(lamp, child.replace("室外灯", "室内灯"), false),
    await station(
      lamp,
      child.replace("SYMBOLNAME=灯端子板", "SYMBOLNAME=独立配件"),
      false,
    ),
    await station("TYPE=GroundingMaterial\nSYMBOLNAME=室外灯-X", child, false),
    await station(lamp, child + "\n独立计量=是", false),
  ])
    expect(b.member.ownerId).not.toBe(b.owner);
});

it("does not collapse co-metered same-type children without an actual part declaration", async () => {
  const { member, owner } = await station(
    bus,
    section + "\n是否独立计量=否",
    false,
  );
  expect(member.ownerId).not.toBe(owner);
  expect(member.interpretation.materialBoundary?.quantity).toBe("included");
});

it("handles the same accessory template in different enclosure placements independently", async () => {
  const files: Record<string, string> = {
    "project.cbm": "SUBSYSTEM0=p.cbm\nSUBSYSTEM1=p.cbm",
    "p.cbm": "ENTITYNAME=F4SYSTEM\nOBJECTMODELPOINTER=p.dev\nSUBDEVICE0=c.cbm",
    "c.cbm": "ENTITYNAME=PARTINDEX\nOBJECTMODELPOINTER=c.dev",
    "p.dev": box + "\nSUBDEVICE4=c.dev\n实物ID=host",
    "c.dev": rail + "\n相别=B",
  };
  const graph = await extractEngineeringSourceGraph({
    paths: Object.keys(files),
    readText: async (p) => files[p],
  });
  const { snapshot } = buildTestEngineeringSources("test", graph, [], []);
  const q = engineeringQuery(snapshot),
    placements = graph.records.filter((r) => r.source === "c.dev");
  expect(placements).toHaveLength(2);
  expect(
    new Set(placements.map((r) => q.memberships.get(r.id)?.ownerId)).size,
  ).toBe(2);
  for (const r of placements) {
    const member = q.memberships.get(r.id)!;
    expect(member.ownerId).toBe(q.memberships.get(r.parent)?.ownerId);
    expect(member.interpretation.assembly?.phase).toBe("B");
  }
});
