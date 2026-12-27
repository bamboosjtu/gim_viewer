import { expect, it, vi } from "vitest";
import { Matrix4, Raycaster, Vector3, Scene } from "three";
import type { SourceGeometryOccurrence } from "@gim/gim-sdk/geometry";
import type { DevTemplate } from "../../geometry/devTemplate";
import { DevDrawGroup } from "../devDrawGroups";
import { SceneBinding, sameFineTarget } from "../sceneBinding";
import { BatchedMesh, Box3, Mesh, PerspectiveCamera, Group } from "three";

const identity = new Matrix4().toArray();
const mesh = {
  positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
};
function root(id: string, matrix = new Matrix4()): SourceGeometryOccurrence {
  return {
    id,
    sourceId: id,
    sourceContextId: id,
    devPath: "x.dev",
    name: id,
    placementMatrix: matrix.toArray(),
  };
}
it("keeps every indexed and unindexed part and its picking address when sharing GPU storage", () => {
  const parts = [0, 1, 2, 3].map((i) => ({
    meshKey: String(i),
    assemblyPath: "solid:" + i,
    matrix: new Matrix4().makeTranslation(i * 4, 0, 0).toArray(),
    color: 0x8899aa + i,
  }));
  const template: DevTemplate = {
    path: "x.dev",
    lod: 0,
    parts,
    meshes: new Map(
      parts.map((part, i) => [
        part.meshKey,
        i < 2 ? mesh : { ...mesh, indices: new Uint32Array([0, 1, 2]) },
      ]),
    ),
    bytes: 300,
    retryable: false,
    visited: 4,
    diagnostics: [],
    missing: 0,
  };
  const group = new DevDrawGroup(template, [root("source")], 4096);
  expect(group.meshCount).toBe(2);
  expect(
    group.object.children.every((object) => object instanceof BatchedMesh),
  ).toBe(true);
  group.object.position.y = 10;
  group.object.updateMatrixWorld(true);
  const ray = (i: number) =>
    new Raycaster(new Vector3(i * 4 + 0.25, 10.25, 4), new Vector3(0, 0, -1));
  for (let i = 0; i < parts.length; i++)
    expect(group.pick(ray(i))?.identity).toEqual({
      root: "source",
      assembly: "solid:" + i,
    });
  const selected = (id: { assembly: string }) => id.assembly === "solid:2";
  group.update(selected, true);
  expect(group.pick(ray(1))).toBeUndefined();
  expect(group.pick(ray(2))?.identity.assembly).toBe("solid:2");
  const bounds = new Box3();
  group.selectedBounds(selected, bounds);
  expect(bounds.min.toArray()).toEqual([8, 10, 0]);
  expect(bounds.max.toArray()).toEqual([10, 12, 0]);
  group.dispose();
  const ordinary = new DevDrawGroup(template, [root("source")], 1);
  expect(ordinary.meshCount).toBe(4);
  ordinary.dispose();
});
it("picks a visible instance by occurrence, including a reflected placement", () => {
  const template: DevTemplate = {
    path: "x.dev",
    lod: 0,
    parts: [
      { meshKey: "leaf", assemblyPath: "sub:6/solid:0", matrix: identity },
    ],
    meshes: new Map([["leaf", mesh]]),
    bytes: 72,
    retryable: false,
    visited: 1,
    diagnostics: [],
    missing: 0,
  };
  const mirrored = new Matrix4().makeScale(-1, 1, 1).setPosition(10, 0, 0);
  const group = new DevDrawGroup(template, [
    root("a"),
    root("b", new Matrix4().makeTranslation(4, 0, 0)),
    root("c", mirrored),
  ]);
  const scene = new Scene();
  scene.add(group.object);
  scene.updateMatrixWorld(true);
  const ray = (x: number) =>
    new Raycaster(new Vector3(x, 0.35, 4), new Vector3(0, 0, -1));
  expect(group.meshCount).toBe(1);
  expect(group.object.children[0]).toBeInstanceOf(BatchedMesh);
  expect(group.pick(ray(4.35))?.identity.root).toBe("b");
  expect(group.pick(ray(9.65))?.identity).toEqual({
    root: "c",
    assembly: "sub:6/solid:0",
  });
  group.update((id) => id.root === "c", true);
  expect(group.pick(ray(4.35))).toBeUndefined();
  expect(group.pick(ray(9.65))?.identity.root).toBe("c");
  group.dispose();
  expect(scene.children).toHaveLength(0);
});
it.each([false, true])(
  "preserves winding, corner normals and cache arrays for mirrored geometry (indexed=%s)",
  (indexed) => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 1, 0, 2, 0]);
    const normals = new Float32Array([-1, 0, 1, -1, 0, 1, -1, 0, 1]);
    const original = {
      positions,
      normals,
      indices: indexed ? new Uint32Array([0, 1, 2]) : undefined,
    };
    const placement = new Matrix4().makeScale(-2, 3, 4).setPosition(5, 1, 2);
    const group = new DevDrawGroup(
      {
        path: "x.dev",
        lod: 0,
        parts: [{ meshKey: "p", assemblyPath: "leaf", matrix: identity }],
        meshes: new Map([["p", original]]),
        bytes: 72,
        retryable: false,
        visited: 1,
        diagnostics: [],
        missing: 0,
      },
      [root("r", placement)],
    );
    const draw = group.object.children[0] as Mesh;
    expect(draw.matrix.determinant()).toBeGreaterThan(0);
    const corners = [0, 1, 2].map((i) => {
      const j = draw.geometry.index?.getX(i) ?? i;
      expect(
        new Vector3()
          .fromBufferAttribute(draw.geometry.getAttribute("normal"), j)
          .toArray(),
      ).toEqual([1, 0, 1]);
      return new Vector3()
        .fromBufferAttribute(draw.geometry.getAttribute("position"), j)
        .applyMatrix4(draw.matrix)
        .toArray();
    });
    expect(corners).toEqual([
      [5, 1, 2],
      [5, 7, 2],
      [3, 1, 6],
    ]);
    expect(positions[3]).toBe(1);
    expect(normals[0]).toBe(-1);
    if (original.indices) expect([...original.indices]).toEqual([0, 1, 2]);
    group.dispose();
  },
);
it("resolves a child against the exact assembly address with no sibling aliasing", () => {
  const plan = new SceneBinding({
    kind: "equipment",
    roots: [],
    ifcPaths: [],
    diagnostics: [],
    bindings: [
      {
        kind: "dev",
        devPath: "x.dev",
        rootOccurrence: "root",
        assemblyPath: "sub:6",
        sourceId: "root/sub:6",
      },
    ],
    membership: { entities: [], pending: [], memberships: [] },
    ownerRows: new Map(),
    sourceRows: new Map([
      [
        "root/sub:6",
        {
          view: "assembly",
          key: "root/sub:6",
          title: "A",
          sourceId: "root/sub:6",
        },
      ],
    ]),
  });
  expect(
    plan.pick({ root: "root", assembly: "sub:6/solid:0/solid:0" })?.key,
  ).toBe("root/sub:6");
  expect(
    plan.pick({ root: "root", assembly: "sub:16/solid:0" }),
  ).toBeUndefined();
});

it("retains explicit L2 across a source row and a pick of the same IFC object while distinguishing models and siblings", () => {
  const row = {
    view: "source",
    key: "source-row",
    title: "wall",
    sourceId: "source",
  } as const;
  const owner = {
    view: "inventory",
    key: "owner-row",
    title: "assembly",
    entityId: "owner",
  } as const;
  const bindings = [
    {
      kind: "ifc" as const,
      sourceId: "source",
      modelId: "one",
      globalId: "g",
      expressId: 764,
    },
    {
      kind: "ifc" as const,
      sourceId: "other",
      modelId: "two",
      globalId: "h",
      expressId: 764,
    },
  ];
  const plan = new SceneBinding({
    kind: "substation",
    roots: [],
    ifcPaths: [],
    diagnostics: [],
    bindings,
    ownerRows: new Map([["owner", owner]]),
    sourceRows: new Map([["source", row]]),
    membership: {
      entities: [{ id: "owner" }],
      pending: [],
      memberships: bindings.map((b) => ({
        sourceId: b.sourceId,
        ownerId: "owner",
      })),
    },
  });
  const target = plan.fineTarget(row)!;
  const pick = { root: "764", assembly: "0", modelId: "one", expressId: 764 };
  expect(plan.pick(pick)).toEqual(owner);
  expect(sameFineTarget(target, plan.fineTarget(owner, pick))).toBe(true);
  expect(plan.fineTarget(owner)).toBeUndefined();
  expect(
    sameFineTarget(target, plan.fineTarget(owner, { ...pick, modelId: "two" })),
  ).toBe(false);
  expect(
    sameFineTarget(target, plan.fineTarget(owner, { ...pick, expressId: 765 })),
  ).toBe(false);
});

it("reuses fully visible batches without carrying a partial draw list or losing isolation", () => {
  const groups = new DevDrawGroup(
    {
      meshes: new Map([
        ["one", mesh],
        ["two", mesh],
      ]),
      clusters: [0, 1].map((i) => ({
        meshKey: i ? "two" : "one",
        color: 0x123456,
        instance: true,
        placements: [
          {
            identity: { root: String(i), assembly: "a" },
            matrix: new Matrix4().makeTranslation(i * 8, 0, 0),
          },
        ],
      })),
    },
    [],
    4096,
  );
  const batch = groups.object.children[0] as BatchedMesh;
  const scene = new Scene();
  scene.add(groups.object);
  const camera = new PerspectiveCamera(60, 1, 0.1, 500);
  const reads = vi.spyOn(batch, "getMatrixAt");
  // Read the same instance IDs consumed by the Three multi-draw shader.
  const visible = () => {
    const draw = batch as unknown as {
      _multiDrawCount: number;
      _indirectTexture: { image: { data: Uint32Array } };
    };
    return Array.from(
      draw._indirectTexture.image.data.slice(0, draw._multiDrawCount),
    );
  };
  const drawAt = (z: number) => {
    camera.position.set(0, 0, z);
    camera.updateMatrixWorld();
    scene.updateMatrixWorld();
    reads.mockClear();
    batch.onBeforeRender(
      {} as never,
      scene,
      camera,
      batch.geometry,
      batch.material,
      new Group(),
    );
    return visible();
  };
  expect(drawAt(4)).toEqual([0]);
  expect(drawAt(40)).toEqual([0, 1]);
  expect(drawAt(35)).toEqual([0, 1]);
  expect(reads).not.toHaveBeenCalled();
  groups.update((id) => id.root === "1", true);
  expect(drawAt(35)).toEqual([1]);
  groups.update(() => false, false);
  expect(drawAt(35)).toEqual([0, 1]);
  expect(drawAt(4)).toEqual([0]);
  expect(reads).toHaveBeenCalled();
  groups.object.position.x = -8;
  expect(drawAt(4)).toEqual([1]);
  expect(drawAt(40)).toEqual([0, 1]);
  expect(drawAt(42)).toEqual([0, 1]);
  expect(reads).not.toHaveBeenCalled();
  groups.dispose();
});
