import { expect, it } from "vitest";
import { Matrix4, Vector3 } from "three";
import { alignIfcFrame, matrixFromIfcCoordinates } from "../ifcFrame";
import { SceneBinding } from "../sceneBinding";

it("uses the first model's actual origin and removes each later model's own frame", () => {
  const anchor = matrixFromIfcCoordinates([-5, -2, 7, 1, 0, 0, 0, 1, 0]);
  const later = matrixFromIfcCoordinates([3, 4, 8, 0, 0, -1, 0, 1, 0]);
  const source = new Vector3(50, 12, -9);
  const expected = source.clone().applyMatrix4(anchor);
  const aligned = source
    .clone()
    .applyMatrix4(later)
    .applyMatrix4(alignIfcFrame(anchor, later));
  expect(aligned.distanceTo(expected)).toBeLessThan(1e-10);
  expect(
    matrixFromIfcCoordinates([0, 0, 0, 1, 0, 0, 0, 1, 0]).equals(new Matrix4()),
  ).toBe(true);
  expect(() => matrixFromIfcCoordinates([0, 0, 0, 1, 0, 0, 1, 0, 0])).toThrow();
});

it("picks the correct IFC product when two sources use the same Express ID and GlobalId", () => {
  const binding = new SceneBinding({
    kind: "substation",
    roots: [],
    ifcPaths: [],
    diagnostics: [],
    membership: { entities: [], pending: [], memberships: [] },
    ownerRows: new Map(),
    bindings: ["a", "b"].map((modelId) => ({
      kind: "ifc",
      modelId,
      expressId: 23,
      globalId: "repeated",
      sourceId: modelId,
    })),
    sourceRows: new Map(
      ["a", "b"].map((sourceId) => [
        sourceId,
        { view: "source", title: sourceId, key: sourceId, sourceId },
      ]),
    ),
  });
  expect(
    binding.pick({ root: "b", assembly: "", modelId: "b", expressId: 23 })?.key,
  ).toBe("b");
  expect(
    binding.pick({ root: "a", assembly: "", modelId: "a", expressId: 23 })?.key,
  ).toBe("a");
});
