import { booleanPostorder, MAX_BOOLEAN_WORK } from "./traversal.js";
import { composePlacement } from "../../affineMatrix.js";
export type BooleanOperation = "Union" | "Difference" | "Intersection";
export interface BooleanNode {
  readonly localToParent: readonly number[];
  readonly operation?: {
    readonly op: BooleanOperation;
    readonly entity1: number;
    readonly entity2: number;
  };
}
export interface OutlineLeaf {
  readonly id: number;
  readonly matrix: readonly number[];
}
export function* visibleGeometryRoots<T extends { visible: boolean }>(
  rows: Iterable<T>,
  slice?: { index: number; total: number },
) {
  let ordinal = 0;
  for (const row of rows)
    if (row.visible && (!slice || ordinal++ % slice.total === slice.index))
      yield row;
}

/** Each plan is scoped to an immutable source document and one detail request. Hidden declarations remain operands. */
export class BooleanGraph {
  private readonly outlines = new Map<number, OutlineLeaf[]>();
  readonly failures = new Map<number, string>();
  constructor(readonly node: (id: number) => BooleanNode | undefined) {}
  *outline(
    id: number,
    leaf: (id: number) => boolean,
    simplified: (op: BooleanOperation) => void,
  ): Generator<void, OutlineLeaf[], void> {
    const values: OutlineLeaf[][] = [];
    const visits = booleanPostorder(
      id,
      this.node,
      (key) => this.outlines.has(key),
      true,
    );
    let expanded = 0;
    for (let step = visits.next(); ; step = visits.next()) {
      if (step.done) {
        if (step.value) {
          this.failures.set(id, step.value);
          return [];
        }
        return values.pop()!;
      }
      const visit = step.value;
      if (!visit) {
        yield;
        continue;
      }
      if (visit.kind === "cached") {
        values.push(this.outlines.get(visit.id)!);
        continue;
      }
      if (visit.kind === "failed") {
        this.failures.set(visit.id, visit.reason);
        values.push([]);
        continue;
      }
      const { node } = visit;
      let pieces: OutlineLeaf[];
      if (node.operation) {
        const second = node.operation.op === "Union" ? values.pop()! : [],
          first = values.pop()!;
        expanded += first.length + second.length;
        if (expanded > MAX_BOOLEAN_WORK) {
          this.failures.set(id, "boolean-expansion-limit");
          return [];
        }
        pieces = first.concat(second).map((p) => ({
          id: p.id,
          matrix: composePlacement(node.localToParent, p.matrix),
        }));
        simplified(node.operation.op);
      } else
        pieces = leaf(visit.id)
          ? [{ id: visit.id, matrix: node.localToParent }]
          : [];
      this.outlines.set(visit.id, pieces);
      values.push(pieces);
      yield;
    }
  }
  /** Include the skipped cutter in source diagnostics without evaluating its geometry. */
  dependencies(root: number) {
    const seen = new Set<number>(),
      active = new Set<number>(),
      stack = [{ id: root, leave: false }];
    while (stack.length) {
      const { id, leave } = stack.pop()!;
      if (leave) {
        active.delete(id);
        continue;
      }
      if (active.has(id)) {
        this.failures.set(id, "cycle");
        continue;
      }
      if (seen.has(id)) continue;
      if (seen.size >= MAX_BOOLEAN_WORK) {
        this.failures.set(root, "boolean-traversal-limit");
        break;
      }
      seen.add(id);
      const n = this.node(id);
      if (!n) {
        this.failures.set(id, "missing-reference");
        continue;
      }
      if (!n.operation) continue;
      active.add(id);
      stack.push(
        { id, leave: true },
        { id: n.operation.entity2, leave: false },
        { id: n.operation.entity1, leave: false },
      );
    }
    return seen;
  }
}
export function outlinePartThresholdMm(kind: string): number {
  switch (kind) {
    case "CircularFixedPlate":
    case "BendingCylindrical":
    case "EllipticRing":
    case "Cylinder":
    case "Sphere":
    case "Ring":
    case "CircularGasket":
      return 100;
    case "Cuboid":
      return 50;
    default:
      return 0;
  }
}
