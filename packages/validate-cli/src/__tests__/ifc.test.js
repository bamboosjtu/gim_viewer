import { test } from "node:test";
import assert from "node:assert/strict";
import { readIfcMetadata, evaluateIfcShape } from "../../dist/index.js";

test("unsupported IFC schema and malformed DATA never prove absence", () => {
  assert.throws(
    () => readIfcMetadata("FILE_SCHEMA(('IFC5'));", "a.ifc"),
    /schema/,
  );
  assert.throws(
    () => readIfcMetadata("FILE_SCHEMA(('IFC4'));", "a.ifc"),
    /entities/,
  );
});
const object = {
  modelId: "m",
  globalId: "G",
  sourcePath: "a.ifc",
  expressId: 42,
  representationRef: "#9",
};
function engine(rep, placed = []) {
  return {
    GetLine: () => ({ GlobalId: { value: "G" }, Representation: rep }),
    GetFlatMesh: () => ({
      geometries: { size: () => placed.length, get: (i) => placed[i] },
      delete() {},
    }),
    GetGeometry(_model, id) {
      if (id === 2) throw Error("part failed");
      return {
        GetVertexData() {},
        GetVertexDataSize() {},
        GetIndexData() {},
        GetIndexDataSize() {},
        delete() {},
      };
    },
    GetVertexArray: () =>
      new Float32Array([0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1]),
    GetIndexArray: () => new Uint32Array([0, 1, 2]),
  };
}
test("no source shape and unevaluated mesh are distinct", () => {
  const empty = evaluateIfcShape(
    engine(null),
    0,
    { ...object, representationRef: "$" },
    "src",
    {},
  );
  assert.equal(empty.availability, "empty");
  assert.equal(empty.emptyEvidence, "no-source-representation");
  const unknown = evaluateIfcShape(engine({ value: 9 }), 0, object, "src", {});
  assert.equal(unknown.availability, "unknown");
  assert.equal(unknown.emptyEvidence, undefined);
});
test("one failed mesh part leaves independent geometry partial", () => {
  const placed = (id) => ({
    geometryExpressID: id,
    flatTransformation: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    color: { x: 1, y: 1, z: 1, w: 1 },
  });
  const r = evaluateIfcShape(
    engine({ value: 9 }, [placed(1), placed(2)]),
    0,
    object,
    "src",
    {},
  );
  assert.equal(r.availability, "partial");
  assert.equal(r.parts.length, 1);
  assert.equal(r.range.coverage, "unknown");
});
