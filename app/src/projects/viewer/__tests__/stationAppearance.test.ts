import { expect, it } from "vitest";
import { DevTemplateCompiler } from "../../geometry/devTemplate";
import { beginStationColors } from "@gim/gim-primitives/geometry/stationPalette.js";
import { DevDrawGroup } from "../devDrawGroups";
import { compileDevSource } from "../../geometry/devSource";
import {
  Mesh,
  InstancedMesh,
  Color,
  Matrix4,
  MeshStandardMaterial,
} from "three";

it("renders both modes from the same cached template and keeps unknown child parts in source colour", async () => {
  const files = new Map([
    [
      "root.dev",
      "SYMBOLNAME=户外箱体\nSOLIDMODELS.NUM=1\nSOLIDMODEL0=a.phm\nSUBDEVICES.NUM=1\nSUBDEVICE0=child.dev",
    ],
    ["child.dev", "SYMBOLNAME=未知部件\nSOLIDMODELS.NUM=1\nSOLIDMODEL0=a.phm"],
    ["a.phm", "SOLIDS.NUM=1\nSOLIDS0=a.mod\nCOLOR0=255,0,0,75"],
    [
      "a.mod",
      '<Device><Entities><Entity ID="1" Visible="True"><Cuboid L="300" W="300" H="300"/></Entity></Entities></Device>',
    ],
  ]);
  const compiler = new DevTemplateCompiler(
    [...files].map(([path, s], id) => ({ path, bytes: s.length, id })),
    {
      read: async (path) => files.get(path)!,
      readBinary: async () => new Uint8Array(),
      prefetch() {},
    },
    "source",
  );
  const template = structuredClone(await compiler.build("root.dev", 2));
  expect(template.parts).toHaveLength(2);
  const root = {
    id: "r",
    sourceId: "r",
    sourceContextId: "r",
    devPath: "root.dev",
    name: "",
    placementMatrix: new Matrix4().toArray(),
  };
  try {
    for (const mode of ["standard", "original"] as const) {
      beginStationColors(mode);
      const draw = new DevDrawGroup(template, [root]);
      const styles = draw.object.children.map((m) => {
        const mesh = m as Mesh,
          material = mesh.material as MeshStandardMaterial,
          color = new Color().copy(material.color);
        if (mesh instanceof InstancedMesh) mesh.getColorAt(0, color);
        return [color.getHex(), material.opacity];
      });
      expect(styles).toEqual(
        mode === "standard"
          ? [
              [0x8a9597, 0.4],
              [0xff0000, 0.75],
            ]
          : [[0xff0000, 0.75]],
      );
      draw.dispose();
    }
  } finally {
    beginStationColors("original");
  }
});
it("retains named unknown and explicitly textured entities alongside standard-coloured parts in one MOD", () => {
  const xml =
    "<Device><Entities>" +
    ['Name="给水管道"', 'Name="未知零件"', 'Name="设备本体"']
      .map(
        (attr, i) =>
          `<Entity ID="${i + 1}" Visible="True" ${attr}><Cuboid L="300" W="300" H="300"/><Color R="255" G="0" B="0" A="100"/>${i === 2 ? '<Material><Texture Path="cabinet.png"/></Material>' : ""}</Entity>`,
      )
      .join("") +
    "</Entities></Device>";
  const result = compileDevSource("a.mod", "source", xml, 2);
  expect(result.objects.filter((row) => row.geometry)).toHaveLength(3);
  expect(result.paints?.get(1)).toMatchObject({ hex: 0x2271b3 });
  expect(result.paints?.get(2)).toBe(null);
  expect(result.paints?.get(3)).toBe(null);
});
