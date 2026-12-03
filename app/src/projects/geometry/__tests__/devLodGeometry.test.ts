import { expect, it } from "vitest";
import { compileDevSource } from "../devSource";
import { createDevCsgBackend } from "../../viewer/devCsgBackend";
import { DevTemplateCompiler } from "../devTemplate";

const box = '<Cuboid L="300" W="300" H="300"/>';
const plate =
  '<CircularFixedPlate L="80" W="80" T="5" CS="20" N="3" MH="0" D="4"/>';
const entity = (id: number, body: string, visible = true) =>
  '<Entity ID="' + id + '" Visible="' + visible + '">' + body + "</Entity>";
const wrap = (rows: string) =>
  "<Device><Entities>" + rows + "</Entities></Device>";

it("shows the first operand in the distance and evaluates the actual Boolean difference in L2", () => {
  const xml = wrap(
    entity(1, box, false) +
      entity(2, box, false) +
      entity(3, '<Boolean Type="Difference" Entity1="1" Entity2="2"/>'),
  );
  for (const lod of [0, 1] as const) {
    const object = compileDevSource("a.mod", "sha", xml, lod).objects.find(
      (o) => o.entityId === 3,
    );
    expect(object?.geometry?.quality).toBe("preview-only");
  }
  const fine = compileDevSource(
    "a.mod",
    "sha",
    xml,
    2,
    createDevCsgBackend,
  ).objects.find((o) => o.entityId === 3);
  expect(fine?.availability).toBe("empty");
  expect(fine?.geometry).toBeUndefined();
});

it("keeps the largest available part in an all-small assembly and recovers all source parts in L2", async () => {
  async function compile(rows: string) {
    const files = new Map([
      ["x.dev", "SOLIDMODELS.NUM=1\nSOLIDMODEL0=body.phm"],
      ["body.phm", "SOLIDS.NUM=1\nSOLIDS0=x.mod"],
      ["x.mod", wrap(rows)],
    ]);
    const compiler = new DevTemplateCompiler(
      [...files.keys()].map((path, id) => ({
        id,
        path,
        bytes: files.get(path)!.length,
      })),
      {
        read: async (p) => files.get(p)!,
        prefetch: () => {},
        readBinary: async () => new Uint8Array(),
      },
      "sha",
    );
    return Promise.all(
      ([0, 1, 2] as const).map(async (lod) => {
        const result = await compiler.build("x.dev", lod);
        return [result.parts.length, result.omittedSmall ?? 0];
      }),
    );
  }
  expect(await compile(entity(1, box) + entity(2, plate))).toEqual([
    [1, 1],
    [1, 1],
    [2, 0],
  ]);
  expect(await compile(entity(1, plate) + entity(2, plate))).toEqual([
    [1, 1],
    [1, 1],
    [2, 0],
  ]);
});
