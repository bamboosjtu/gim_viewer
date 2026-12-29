import { expect, it } from "vitest";
import { extractEngineeringSourceGraph } from "../../source/sourceGraph.js";
import { buildTestEngineeringSources } from "../../source/__tests__/fixtures.js";
import { engineeringQuery } from "../../projection/query.js";

async function fixture(host: string, files: Record<string, string>) {
  const raw: Record<string, string> = {
    "project.cbm": "OBJECTMODELPOINTER=set.dev",
    "set.dev": host,
    ...files,
  };
  const g = await extractEngineeringSourceGraph({
    paths: Object.keys(raw),
    readText: async (p) => raw[p],
  });
  const { snapshot } = buildTestEngineeringSources("test", g, [], []);
  const q = engineeringQuery(snapshot);
  const member = (p: string) =>
    q.memberships.get(g.records.find((r) => r.source === p)!.id)!;
  return { q, member };
}

it.each(["GIS", "HGIS"])(
  "keeps %s common vessels and phase branches within the same real subtree",
  async (type) => {
    const { q, member } = await fixture(
      "TYPE=" +
        type +
        "\nSYMBOLNAME=组合电器\nSUBDEVICE0=cb.dev\nSUBDEVICE1=ct.dev\nSUBDEVICE2=free.dev",
      {
        "cb.dev":
          "TYPE=OTHERS\nSYMBOLNAME=三相共箱断路器\nSUBDEVICE0=drive.dev\nSUBDEVICE1=relay.dev",
        "drive.dev": "TYPE=OTHERS\nSYMBOLNAME=A相断路器操作机构箱",
        "relay.dev": "TYPE=DensityRelay\nSYMBOLNAME=密度继电器\n相序=B",
        "ct.dev": "TYPE=OTHERS\nSYMBOLNAME=电流互感器01c",
        "free.dev":
          "TYPE=ControlCabinet\nOBJECTROLE=independent\nSYMBOLNAME=独立汇控柜",
      },
    );
    const cb = member("cb.dev"),
      owner = member("set.dev").ownerId!;
    expect(q.members(owner)).toHaveLength(5);
    expect(q.tree(owner).nodes.get(cb.sourceId)?.children).toHaveLength(2);
    expect(cb.interpretation.assembly).toMatchObject({
      role: "断路器",
      phase: "ABC",
    });
    expect(member("drive.dev").interpretation.assembly).toMatchObject({
      role: "操作机构箱",
      phase: "A",
    });
    expect(member("relay.dev").interpretation.assembly).toMatchObject({
      role: "密度继电器",
      phase: "B",
      phaseBasis: "field",
    });
    expect(member("ct.dev").interpretation.assembly).toMatchObject({
      role: "电流互感器",
      phase: "C",
    });
    expect(member("free.dev").ownerId).not.toBe(owner);
    expect(member("free.dev").interpretation.assembly?.kind).toBe("enclosure");
    expect(member("free.dev").interpretation.assembly?.phase).toBeUndefined();
  },
);

it("assigns identical units by rack instance, preserving own phase and ignoring placeholder O", async () => {
  const { q, member } = await fixture(
    "TYPE=FrameCapacitor\nSYMBOLNAME=框架式电容器组\n相序=O\nSUBDEVICE0=a.dev\nSUBDEVICE1=b.dev",
    {
      "a.dev": "TYPE=Body\nSYMBOLNAME=A相电容器架\nSUBDEVICE0=u.dev",
      "b.dev":
        "TYPE=Body\nSYMBOLNAME=B相电容器架\nSUBDEVICE0=u.dev\nSUBDEVICE1=c.dev",
      "u.dev": "TYPE=CapacitorUnit\nSYMBOLNAME=电容器单元",
      "c.dev": "TYPE=CapacitorUnit\nSYMBOLNAME=电容器单元\n组内相序=C",
    },
  );
  const set = member("set.dev");
  expect(set.interpretation.assembly?.phase).toBeUndefined();
  const units = q
    .members(set.ownerId!)
    .filter((x) => x.interpretation.assembly?.role === "电容器单元");
  expect(units.map((x) => x.interpretation.assembly?.phase).sort()).toEqual([
    "A",
    "B",
    "C",
  ]);
  for (const unit of units.filter(
    (x) => x.interpretation.assembly?.phaseBasis === "parent",
  ))
    expect(unit.interpretation.assembly?.phaseSourceId).toBe(unit.parentPartId);
  expect(member("c.dev").interpretation.assembly?.phaseBasis).toBe("field");
});

it("shows a detached model suffix without inventing a frame parent", async () => {
  const { q, member } = await fixture(
    "TYPE=OTHERS\nSYMBOLNAME=10kV框架式电容器组模型11_支柱绝缘子\n工程中名称=1号电容器组",
    {},
  );
  const root = member("set.dev");
  expect(root.parentPartId).toBeUndefined();
  expect(q.entities.get(root.ownerId!)?.browseClass).toMatchObject({
    label: "支柱绝缘子",
    category: "E15",
  });
});
