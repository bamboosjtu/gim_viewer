import type { GimGraphNode } from "./gimGraphTypes.js";
import type {
  LineInventoryReader,
  ModelFacts,
} from "./lineInventorySources.js";
import type { cbmBindings } from "./lineSourceBindings.js";
import {
  withCrossingCode,
  type CrossingClassification,
} from "./crossingClassification.js";
import { PARSER_LIMITS } from "@gim/gim-primitives/parserLimits.js";

export const attachmentReasons = {
  "missing-type": "附件缺少类型声明",
  "type-conflict": "附件类型声明冲突",
  "unresolved-reference": "附件物理引用未唯一确认",
  "slot-mismatch": "附件类型与所属槽位不符",
  "unknown-type": "附件类型未收录",
} as const;
export function attachmentStatus(
  type: string,
  expected: string | undefined,
  models: number,
) {
  if (type === "?") return "type-conflict";
  if (models !== 1) return "unresolved-reference";
  if (!type) return "missing-type";
  if (expected && type !== expected) return "slot-mismatch";
  return type === "OTHERS" ? "generic" : "unknown-type";
}

// Reuse the already resolved physical graph. Stop at ambiguity or a cycle.
function singleMod(path: string, models: Map<string, ModelFacts>) {
  const seen = new Set<string>();
  while (
    path &&
    !seen.has(path) &&
    seen.size < PARSER_LIMITS.maxRecursionDepth
  ) {
    seen.add(path);
    const model = models.get(path);
    if (!model) return;
    const mods = model.modPaths ?? [];
    if (mods.length + model.children.length !== 1) return;
    if (mods.length) return mods[0] || undefined;
    path = model.children[0].path;
  }
}
export function crossingReader(
  reader: LineInventoryReader,
  bindings: Map<GimGraphNode, ReturnType<typeof cbmBindings>>,
  models: Map<string, ModelFacts>,
  signal?: AbortSignal,
) {
  const codes = new Map<string, Promise<string | undefined>>();
  return async (node: GimGraphNode, classification: CrossingClassification) => {
    const edges = bindings.get(node)?.models;
    if (
      !reader.modCode ||
      !edges ||
      !(
        classification.kind === "unknown" ||
        classification.kind === "communication"
      )
    )
      return classification;
    const direct = node.refs.modFiles ?? [];
    if (edges.length + direct.length !== 1) return classification;
    const mod = direct[0] ?? singleMod(edges[0].path, models);
    if (!mod) return classification;
    signal?.throwIfAborted();
    let pending = codes.get(mod);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => reader.modCode!(mod))
        .catch(() => {
          signal?.throwIfAborted();
          return undefined;
        });
      codes.set(mod, pending);
    }
    const code = await pending;
    signal?.throwIfAborted();
    return code ? withCrossingCode(classification, code, mod) : classification;
  };
}
