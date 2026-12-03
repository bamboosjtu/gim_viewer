import * as THREE from "three";
import {
  ADDITION,
  INTERSECTION,
  SUBTRACTION,
  Brush,
  Evaluator,
} from "three-bvh-csg";
import type { MeshData, SyncBooleanBackend } from "@gim/gim-sdk/geometry";
function brush(mesh: MeshData) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3));
  g.setAttribute(
    "uv",
    new THREE.BufferAttribute(
      mesh.uvs ?? new Float32Array((mesh.positions.length / 3) * 2),
      2,
    ),
  );
  if (mesh.indices)
    g.setIndex(new THREE.BufferAttribute(mesh.indices.slice(), 1));
  return new Brush(g);
}
function copyAttribute(
  attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
) {
  const data = new Float32Array(attr.count * attr.itemSize);
  for (let i = 0; i < attr.count; i++)
    for (let j = 0; j < attr.itemSize; j++)
      data[i * attr.itemSize + j] = attr.getComponent(i, j);
  return data;
}
const operations = {
  union: ADDITION,
  intersection: INTERSECTION,
  difference: SUBTRACTION,
};
export function createDevCsgBackend(): SyncBooleanBackend {
  const evaluator = new Evaluator();
  return {
    backendId: "three-bvh-csg",
    version: "0.0.18",
    evaluate({ operation, operands }) {
      const a = brush(operands[0]),
        b = brush(operands[1]);
      let output: THREE.BufferGeometry | undefined;
      try {
        output = evaluator.evaluate(a, b, operations[operation]).geometry;
        if (!(output.index?.count ?? output.getAttribute("position").count))
          return { status: "empty", diagnostics: [] };
        const mesh: MeshData = {
          positions: copyAttribute(output.getAttribute("position")),
          normals: copyAttribute(output.getAttribute("normal")),
          uvs: output.hasAttribute("uv")
            ? copyAttribute(output.getAttribute("uv"))
            : undefined,
          indices: output.index
            ? Uint32Array.from(output.index.array)
            : undefined,
        };
        return { status: "success", mesh, diagnostics: [] };
      } finally {
        a.geometry.dispose();
        b.geometry.dispose();
        output?.dispose();
      }
    },
  };
}
