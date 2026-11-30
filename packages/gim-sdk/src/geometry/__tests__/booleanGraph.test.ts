import {
  DetailedBooleanEvaluation,
  type GeometryBooleanBackend,
} from "../algorithms/boolean/evaluate.js";
import { expect, it } from "vitest";
import { identityPlacement } from "../affineMatrix.js";
import {
  BooleanGraph,
  visibleGeometryRoots,
  outlinePartThresholdMm,
  type BooleanNode,
  type BooleanOperation,
} from "../algorithms/boolean/graph.js";
const t = (x: number) => [...identityPlacement.slice(0, 12), x, 0, 0, 1];
function collect<T>(gen: Generator<void, T, void>) {
  let value = gen.next();
  while (!value.done) value = gen.next();
  return value.value;
}
it.each(["Union", "Difference", "Intersection"] as const)(
  "retains ordered hidden leaves and placed outline for %s",
  (op) => {
    const nodes = new Map<number, BooleanNode>([
      [1, { localToParent: t(1) }],
      [2, { localToParent: t(3) }],
      [3, { localToParent: t(7), operation: { op, entity1: 1, entity2: 2 } }],
    ]);
    const graph = new BooleanGraph((id) => nodes.get(id)),
      ops: BooleanOperation[] = [];
    expect(
      collect(
        graph.outline(
          3,
          () => true,
          (o) => ops.push(o),
        ),
      ).map((p) => [p.id, p.matrix[12]]),
    ).toEqual(
      op === "Union"
        ? [
            [1, 8],
            [2, 10],
          ]
        : [[1, 8]],
    );
    expect([...graph.dependencies(3)]).toEqual([3, 1, 2]);
    expect(ops).toEqual([op]);
    expect(
      [
        ...visibleGeometryRoots([
          { id: 1, visible: false },
          { id: 3, visible: true },
        ]),
      ].map((x) => x.id),
    ).toEqual([3]);
  },
);
it("records a cycle and missing skipped cutter with bounded traversal", () => {
  const graph = new BooleanGraph((id) =>
    id === 1
      ? {
          localToParent: t(0),
          operation: { op: "Difference", entity1: 1, entity2: 8 },
        }
      : undefined,
  );
  expect(
    collect(
      graph.outline(
        1,
        () => true,
        () => {},
      ),
    ),
  ).toEqual([]);
  graph.dependencies(1);
  expect([...graph.failures]).toEqual([
    [1, "cycle"],
    [8, "missing-reference"],
  ]);
  expect(outlinePartThresholdMm("Wire")).toBe(0);
});

it("evaluates ordered placed operands with the injected backend and caches the result", async () => {
  const nodes = new Map<number, BooleanNode>([
    [1, { localToParent: t(1) }],
    [2, { localToParent: t(2) }],
    [
      3,
      {
        localToParent: t(3),
        operation: { op: "Difference", entity1: 1, entity2: 2 },
      },
    ],
  ]);
  const mesh = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  };
  let calls = 0;
  const backend: GeometryBooleanBackend = {
    backendId: "test",
    version: "1",
    async evaluate({ operation, operands }) {
      calls++;
      expect(operation).toBe("difference");
      expect(operands.map((operand) => operand.positions[0])).toEqual([1, 2]);
      return { status: "success", mesh: operands[0], diagnostics: [] };
    },
  };
  const graph = new BooleanGraph((id) => nodes.get(id));
  const leaf = () => ({ status: "success" as const, mesh, diagnostics: [] });
  const evaluation = new DetailedBooleanEvaluation(
    graph,
    leaf,
    backend,
    "source",
    "detail",
  );
  const outcome = await evaluation.evaluate(3);
  expect(outcome.status).toBe("success");
  if (outcome.status === "success") expect(outcome.mesh.positions[0]).toBe(4);
  expect(await evaluation.evaluate(3)).toBe(outcome);
  expect(calls).toBe(1);
  const unsupported = new DetailedBooleanEvaluation(
    graph,
    leaf,
    undefined,
    "source",
    "detail",
  );
  expect(collect(unsupported.steps(3))).toMatchObject({
    status: "failed",
    diagnostics: [{ code: "boolean-backend-unavailable" }],
  });
});

it("yields while descending and isolates a root that reaches the traversal limit", async () => {
  const graph = new BooleanGraph((id) =>
    id === 0
      ? { localToParent: t(0) }
      : {
          localToParent: t(1),
          operation: { op: "Difference", entity1: id - 1, entity2: 0 },
        },
  );
  const outline = graph.outline(
    4096,
    () => true,
    () => {},
  );
  expect(outline.next().done).toBe(false);
  expect(collect(outline)[0].matrix[12]).toBe(4096);
  const evaluation = new DetailedBooleanEvaluation(
    graph,
    () => ({ status: "empty", diagnostics: [] }),
    undefined,
    "deep",
    "detail",
  );
  expect(await evaluation.evaluate(4096)).toMatchObject({ status: "empty" });
  const fresh = new BooleanGraph(graph.node);
  expect(
    collect(
      fresh.outline(
        9000,
        () => true,
        () => {},
      ),
    ),
  ).toEqual([]);
  expect(fresh.failures.get(9000)).toBe("boolean-traversal-limit");
  expect(
    collect(
      fresh.outline(
        1,
        () => true,
        () => {},
      ),
    )[0].matrix[12],
  ).toBe(1);
  const limited = new DetailedBooleanEvaluation(
    fresh,
    () => ({ status: "empty", diagnostics: [] }),
    undefined,
    "deep",
    "detail",
  );
  expect(await limited.evaluate(9000)).toMatchObject({
    status: "failed",
    diagnostics: [{ code: "boolean-traversal-limit" }],
  });
  expect(collect(limited.steps(1))).toMatchObject({ status: "empty" });
});

it("reuses a shared leaf without losing either ordered Union occurrence", () => {
  const graph = new BooleanGraph((id) =>
    id === 0
      ? { localToParent: t(2) }
      : {
          localToParent: t(3),
          operation: { op: "Union", entity1: 0, entity2: 0 },
        },
  );
  let leaves = 0;
  const pieces = collect(
    graph.outline(
      1,
      () => {
        leaves++;
        return true;
      },
      () => {},
    ),
  );
  expect(leaves).toBe(1);
  expect(pieces.map((piece) => [piece.id, piece.matrix[12]])).toEqual([
    [0, 5],
    [0, 5],
  ]);
});
