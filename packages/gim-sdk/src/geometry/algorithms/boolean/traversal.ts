import type { BooleanNode } from "./graph.js";

// Bounds apply independently to each visible root, including expansions of shared operands.
export const MAX_BOOLEAN_WORK = 262144;
const MAX_BOOLEAN_DEPTH = 8192;
type Visit =
  | { kind: "cached"; id: number }
  | { kind: "failed"; id: number; reason: string }
  | { kind: "node"; id: number; node: BooleanNode };
export function* booleanPostorder(
  root: number,
  lookup: (id: number) => BooleanNode | undefined,
  cached: (id: number) => boolean,
  outline: boolean,
  invalid?: (node: BooleanNode) => boolean,
): Generator<Visit | undefined, string | undefined, void> {
  type Frame = { id: number; node?: BooleanNode };
  const stack: Frame[] = [{ id: root }],
    active = new Set<number>();
  let work = 0;
  while (stack.length) {
    const { id, node } = stack.pop()!;
    if (node) {
      active.delete(id);
      yield { kind: "node", id, node };
      continue;
    }
    if (++work > MAX_BOOLEAN_WORK || active.size > MAX_BOOLEAN_DEPTH)
      return "boolean-traversal-limit";
    if (work % 64 === 0) yield;
    if (cached(id)) {
      yield { kind: "cached", id };
      continue;
    }
    const entry = lookup(id);
    if (!entry) {
      yield { kind: "failed", id, reason: "missing-reference" };
      continue;
    }
    if (active.has(id)) {
      yield { kind: "failed", id, reason: "cycle" };
      continue;
    }
    if (invalid?.(entry)) {
      yield { kind: "failed", id, reason: "invalid-source-matrix" };
      continue;
    }
    const op = entry.operation;
    if (!op) {
      yield { kind: "node", id, node: entry };
      continue;
    }
    active.add(id);
    stack.push({ id, node: entry });
    if (!outline || op.op === "Union") stack.push({ id: op.entity2 });
    stack.push({ id: op.entity1 });
  }
  return undefined;
}
