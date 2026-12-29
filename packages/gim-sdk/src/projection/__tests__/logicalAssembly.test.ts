import { expect, it } from "vitest";
import { LogicalAssemblyIndex } from "../logicalAssembly.js";
import { engineeringQuery } from "../query.js";
import { extractEngineeringSourceGraph } from "../../source/sourceGraph.js";
import { buildTestEngineeringSources } from "../../source/__tests__/fixtures.js";

async function setup() {
  const files: Record<string, string> = {
    "project.cbm": "OBJECTMODELPOINTER=gis.dev",
    "gis.dev":
      "TYPE=HGIS\nSYMBOLNAME=成套设备\n三维设计模型编码=SET\nSUBDEVICE0=breaker.dev\nSUBDEVICE1=other.dev",
    "breaker.dev":
      "TYPE=OTHERS\nSYMBOLNAME=联络断路器\n三维设计模型编码=R1\n实物ID=DUP\n对象GUID=G1\nSUBDEVICE0=relay.dev",
    "other.dev":
      "TYPE=OTHERS\nSYMBOLNAME=联络断路器\n三维设计模型编码=R2\n实物ID=DUP\n对象GUID=G2",
    "relay.dev": "TYPE=DensityRelay\nSYMBOLNAME=A相密度继电器",
  };
  const g = await extractEngineeringSourceGraph({
    paths: Object.keys(files),
    readText: async (p) => files[p],
  });
  const q = engineeringQuery(
    buildTestEngineeringSources("station", g, [], []).snapshot,
  );
  const id = (p: string) => g.records.find((r) => r.source === p)!.id;
  const node = (
    gridId: string,
    parameters: { name: string; value: string }[] = [],
  ) => ({
    tag: "ConductingEquipment",
    name: "联络断路器",
    desc: "",
    gridId,
    attributes: {},
    children: [],
    parameters,
  });
  const equipment = node("R1"),
    duplicate = node("", [{ name: "实物ID", value: "DUP" }]);
  const exact = node("", [
    ...duplicate.parameters,
    { name: "GIM对象GUID", value: "g2" },
  ]);
  const conflict = node("R2", [{ name: "GIM对象GUID", value: "G1" }]);
  const group = { ...node(""), groupGridId: "SET" },
    virtual = { ...node("R1"), virtual: true };
  const b1 = {
    ...node("B1"),
    tag: "Bay",
    children: [equipment, group, virtual],
  };
  const b2 = {
    ...node("B2"),
    tag: "Bay",
    children: [duplicate, exact, conflict, node("R1-suffix")],
  };
  const placeholder = { ...node("R1"), virtual: true, groupGridId: "SET" };
  const b3 = {
    ...node("B3"),
    tag: "Bay",
    children: [placeholder, { ...placeholder }],
  };
  const index = new LogicalAssemblyIndex(q, g.records, {
    ...node(""),
    tag: "Substation",
    children: [b1, b2, b3],
  });
  return {
    index,
    id,
    duplicate,
    exact,
    conflict,
    group,
    virtual,
    b1,
    b2,
    equipment,
    b3,
    placeholder,
  };
}

it("keeps Bay membership distinct from physical location in both directions", async () => {
  const { index, id, b1, b2, equipment } = await setup();
  expect(index.targets(b1).map((l) => l.sourceId)).toEqual([
    id("breaker.dev"),
    id("gis.dev"),
  ]);
  expect(index.forSource(id("breaker.dev"))[0]).toMatchObject({
    node: equipment,
    bay: b1,
    via: "direct",
  });
  expect(index.forSource(id("relay.dev"))[0]).toMatchObject({
    node: equipment,
    bay: b1,
    via: "parent",
  });
  expect(index.targets(b2).some((l) => l.sourceId === id("relay.dev"))).toBe(
    false,
  );
});

it("links the Bay of repeated virtual group references once, never the virtual symbol", async () => {
  const { index, id, b3, placeholder } = await setup();
  expect(index.targets(placeholder)).toHaveLength(0);
  expect(index.targets(b3)).toHaveLength(1);
  expect(index.targets(b3)[0]).toMatchObject({
    via: "group",
    sourceId: id("gis.dev"),
    node: b3,
  });
  expect(index.forSource(id("gis.dev")).some((link) => link.node === b3)).toBe(
    true,
  );
});

it("retains ambiguous alternatives and refuses conflicting, virtual or prefix matches", async () => {
  const { index, id, duplicate, exact, conflict, group, virtual } =
    await setup();
  expect(index.targets(duplicate)).toHaveLength(2);
  expect(index.targets(duplicate).every((l) => l.ambiguous)).toBe(true);
  expect(index.targets(exact).map((l) => l.sourceId)).toEqual([
    id("other.dev"),
  ]);
  expect(index.targets(group)[0]).toMatchObject({
    via: "group",
    sourceId: id("gis.dev"),
  });
  for (const n of [conflict, virtual]) {
    expect(index.targets(n)).toHaveLength(0);
    expect(index.blocksFallback(n)).toBe(true);
  }
  expect(index.targets("R1-suffix")).toHaveLength(0);
});
