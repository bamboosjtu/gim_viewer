import { buildPowerlineProject } from "@gim/powerline-core";
import { expect, it } from "vitest";
import { overviewFields } from "../overviewFields";

it("explains the raw code in a cached crossing overview separately from the FAM classification", () => {
  const project = buildPowerlineProject(
    [
      { path: "Cbm/project.cbm", text: "SUBSYSTEM=x.cbm" },
      {
        path: "Cbm/x.cbm",
        text: "ENTITYNAME=CROSS\nBASEFAMILY=x.fam\nCODE=201",
      },
      { path: "Cbm/x.fam", text: "铁路等级=铁路等级=一级\n接触网高=接触网高=" },
    ],
    { id: "test", name: "test", sha256: "abc", size: 1 },
  );
  const restored = JSON.parse(JSON.stringify(project)) as typeof project;
  const crossing = restored.objects.find((o) => o.kind === "cross")!;
  const fields = overviewFields(crossing, new Map(), restored);
  expect(fields).toContainEqual(["原始业务码", "201"]);
  expect(fields).toContainEqual(["业务码对照（表 D.1）", "房屋"]);
  expect(fields).toContainEqual(["跨越类型", "铁路"]);
});
