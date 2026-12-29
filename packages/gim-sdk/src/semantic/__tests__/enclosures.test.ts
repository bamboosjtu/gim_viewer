import { expect, it } from "vitest";
import { extractEngineeringSourceGraph } from "../../source/sourceGraph.js";
import { buildTestEngineeringSources } from "../../source/__tests__/fixtures.js";
import { engineeringQuery } from "../../projection/query.js";
import { projectEngineeringNavigation } from "../../projection/navigation.js";

async function station(files: Record<string, string>) {
  const raw: Record<string, string> = {
    "project.cbm": "ENTITYNAME=F4SYSTEM\nOBJECTMODELPOINTER=root.dev",
    ...files,
  };
  const graph = await extractEngineeringSourceGraph({
    paths: Object.keys(raw),
    readText: async (p) => raw[p],
  });
  const { sources, snapshot } = buildTestEngineeringSources(
    "test",
    graph,
    [],
    [],
  );
  const q = engineeringQuery(snapshot);
  const byFile = (name: string) =>
    graph.records
      .filter((x) => x.source === name)
      .map((x) => q.memberships.get(x.id)!);
  return { graph, q, byFile, snapshot, sources };
}

it("keeps a cabin, nested cabinet placements and local device subtrees balanced", async () => {
  const { q, byFile, sources, snapshot } = await station({
    "root.dev":
      "TYPE=PrefabricatedCabin\nSYMBOLNAME=预制舱\nSUBDEVICE0=rack.dev\nSUBDEVICE1=pad.dev",
    "rack.dev":
      "TYPE=Body\nSYMBOLNAME=安装架\nSUBDEVICE3=cab.dev\nSUBDEVICE9=cab.dev",
    "cab.dev":
      "TYPE=SecondaryCabinet\nSYMBOLNAME=保护屏\nSUBDEVICE1=unit.dev\nSUBDEVICE2=rail.dev",
    "unit.dev": "TYPE=Devices\nSYMBOLNAME=线路保护装置\nSUBDEVICE0=shell.dev",
    "shell.dev": "TYPE=Body\nSYMBOLNAME=外壳",
    "rail.dev": "TYPE=CivilInterface\nSYMBOLNAME=底座槽钢接口",
    "pad.dev": "TYPE=OTHERS\nSYMBOLNAME=舱底板",
  });
  const root = byFile("root.dev")[0],
    rack = byFile("rack.dev")[0],
    cabs = byFile("cab.dev");
  expect(q.entities.get(root.ownerId!)?.category).toBe("E20");
  expect(rack.ownerId).toBe(root.ownerId);
  expect(new Set(cabs.map((m) => m.ownerId)).size).toBe(2);
  expect(q.attached(rack.sourceId)).toHaveLength(2);
  const nav = projectEngineeringNavigation(sources, snapshot);
  for (const cab of cabs) {
    expect(cab.ownerId).not.toBe(root.ownerId);
    expect(cab.parentPartId).toBe(rack.sourceId);
    expect(q.tree(cab.ownerId!).nodes.size).toBe(4);
    const child = byFile("unit.dev").find(
      (x) => x.parentPartId === cab.sourceId,
    )!;
    expect(child.ownerId).toBe(cab.ownerId);
    expect(child.interpretation.assembly).toMatchObject({
      role: "保护装置",
      kind: "device",
      discipline: "电气二次",
    });
    expect(
      byFile("shell.dev").find((x) => x.parentPartId === child.sourceId)
        ?.ownerId,
    ).toBe(cab.ownerId);
    expect(nav.inventory?.rowsByEntity.has(cab.ownerId!)).toBe(true);
    expect(nav.composition.rowsByEntity.has(cab.ownerId!)).toBe(true);
    expect(nav.sourceRows.has(cab.sourceId)).toBe(true);
  }
  expect(
    new Set(cabs.map((c) => q.entities.get(c.ownerId!)?.placementLabel)).size,
  ).toBe(2);
  const entries = cabs.map((c) =>
    nav.inventory!.nodes.get(nav.inventory!.rowsByEntity.get(c.ownerId!)![0])!,
  );
  expect(entries[0].title).not.toEqual(entries[1].title);
  expect(entries[0].parent).toEqual(entries[1].parent);
  expect(
    byFile("rail.dev").every(
      (m) => m.interpretation.assembly?.kind === "interface",
    ),
  ).toBe(true);
});

it("distinguishes a network appliance from an actual civil wall and keeps an explicit internal device local", async () => {
  const { byFile } = await station({
    "root.dev":
      "TYPE=SecondaryCabinet\nSYMBOLNAME=通信屏\nSUBDEVICE0=fire.dev\nSUBDEVICE1=wall.dev\nSUBDEVICE2=breaker.dev",
    "fire.dev": "TYPE=Devices\nSYMBOLNAME=防火墙\n装置名称=防火墙",
    "wall.dev": "TYPE=FireWall\nSYMBOLNAME=防火墙",
    "breaker.dev":
      "TYPE=ACTankBreaker\n设备编码=CB-1\nOBJECTROLE=内部部件\nSYMBOLNAME=断路器",
  });
  const cab = byFile("root.dev")[0],
    fw = byFile("fire.dev")[0],
    wall = byFile("wall.dev")[0];
  expect(fw.ownerId).toBe(cab.ownerId);
  expect(fw.interpretation.componentType?.id).toBe("devices");
  expect(fw.interpretation.assembly).toMatchObject({
    discipline: "网络安全",
    kind: "device",
  });
  expect(wall.ownerId).not.toBe(cab.ownerId);
  expect(wall.interpretation.standardClass?.id).toBe("construction:firewall");
  expect(byFile("breaker.dev")[0].ownerId).toBe(cab.ownerId);
});

it("identifies a coded functional device separately, without promoting controls and enclosure parts", async () => {
  const { q, byFile } = await station({
    "root.dev":
      "TYPE=HVSwitchCabinet\nSYMBOLNAME=出线开关柜\nSUBDEVICE0=cb.dev\nSUBDEVICE1=panel.dev\nSUBDEVICE2=case.dev",
    "cb.dev":
      "TYPE=ACTankBreaker\nSYMBOLNAME=断路器\n设备编码=CB-1\nSUBDEVICE0=d.dev",
    "d.dev": "TYPE=DensityRelay\nSYMBOLNAME=密度继电器",
    "panel.dev": "TYPE=DevicesInCubicle\nSYMBOLNAME=保护测控装置\n设备编码=R1",
    "case.dev": "TYPE=Cabinet\nSYMBOLNAME=柜体",
  });
  const root = byFile("root.dev")[0],
    cb = byFile("cb.dev")[0];
  expect(cb.ownerId).not.toBe(root.ownerId);
  expect(q.attached(root.sourceId).map((x) => x.sourceId)).toEqual([
    cb.sourceId,
  ]);
  expect(byFile("d.dev")[0].ownerId).toBe(cb.ownerId);
  expect(byFile("case.dev")[0].ownerId).toBe(root.ownerId);
  expect(byFile("panel.dev")[0].ownerId).toBe(root.ownerId);
  expect(byFile("panel.dev")[0].interpretation.assembly?.role).toBe(
    "保护测控装置",
  );
});

it("uses the more specific instance and model names for a generic switch cabinet declaration", async () => {
  const { byFile, q } = await station({
    "root.dev":
      "TYPE=OTHERS\nSYMBOLNAME=二次柜600X600\n工程中名称=1号二次屏柜\n类型=开关柜",
  });
  const root = byFile("root.dev")[0];
  expect(q.entities.get(root.ownerId!)?.browseClass?.category).toBe("E17");
  expect(root.interpretation.assembly?.kind).toBe("enclosure");
});

it("keeps a weakly labelled panel and its carrier together without swallowing a free-standing unit", async () => {
  const { q, byFile } = await station({
    "root.dev":
      "TYPE=OTHERS\nSYMBOLNAME=通信屏柜\nSUBDEVICE0=tray.dev\nSUBDEVICE1=free.dev",
    "tray.dev": "TYPE=OTHERS\nSYMBOLNAME=安装轨\nSUBDEVICE1=device.dev",
    "device.dev": "TYPE=Devices\nSYMBOLNAME=交换机",
    "free.dev": "TYPE=OTHERS\nSYMBOLNAME=独立设备\nOBJECTROLE=independent",
  });
  const owner = byFile("root.dev")[0].ownerId!;
  expect(q.tree(owner).nodes.size).toBe(3);
  expect(byFile("device.dev")[0].interpretation.assembly?.role).toBe("交换机");
  expect(byFile("free.dev")[0].ownerId).not.toBe(owner);
});
