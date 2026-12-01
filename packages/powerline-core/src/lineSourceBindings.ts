import type { GimGraphNode } from "./gimGraphTypes.js";
import { LineParserTextCache } from "./lineParserCache.js";
export type ResolveLineFile = (ref: string, owner: string) => string | null;
export interface InventoryGap {
  id: string;
  sourceIds: string[];
  field: string;
  reason: string;
}
export type Gap = (path: string, field: string, reason: string) => void;
export interface FileEdge {
  field: string;
  path: string;
}
export const familyField = /^BASEFAMILY(?:POINTER|\d*)$/i;

export function cbmFields(node: GimGraphNode) {
  const fields = new Map<string, readonly string[]>();
  for (const [k, v] of Object.entries(node.rawProps))
    fields.set(k.toUpperCase(), [v]);
  for (const [k, vs] of Object.entries(node.refs.rawRefs))
    fields.set(k.toUpperCase(), vs);
  for (const diag of node.sourceDiagnostics ?? [])
    fields.set(diag.field.toUpperCase(), diag.values);
  return fields;
}

export function declaredFileEdges(
  fields: Map<string, readonly string[]>,
  pattern: RegExp,
  extension: RegExp,
  owner: string,
  resolve: ResolveLineFile,
  onGap: Gap,
) {
  const result: FileEdge[] = [];
  for (const [field, values] of fields) {
    if (!pattern.test(field)) continue;
    const raw = [...new Set(values.map((v) => v.trim()))];
    if (!raw.some((v) => extension.test(v))) {
      // Pure geometry and an explicitly empty pointer cannot introduce an engineering object.
      const empty = (v: string) => /^(?:|\$|-|NULL\d*)$/i.test(v);
      if (
        raw.some(
          (v) =>
            !empty(v) &&
            (familyField.test(field) || !/\.(?:mod|stl|wire|ifc)$/i.test(v)),
        )
      )
        onGap(owner, field, "引用目标类型未确认");
      continue;
    }
    const target = raw.length === 1 ? resolve(raw[0], owner) : null;
    if (target) result.push({ field, path: target });
    else onGap(owner, field, "引用缺失或存在歧义");
  }
  return result;
}

export function cbmBindings(
  node: GimGraphNode,
  resolve: ResolveLineFile,
  gap: Gap,
) {
  const fields = cbmFields(node);
  let blockedFamilies = false;
  const families = declaredFileEdges(
    fields,
    familyField,
    /\.fam$/i,
    node.path,
    resolve,
    () => {
      blockedFamilies = true;
    },
  );
  const models = declaredFileEdges(
    fields,
    /^OBJECTMODELPOINTER\d*$/i,
    /\.(dev|phm)$/i,
    node.path,
    resolve,
    gap,
  );
  return { families, models, blockedFamilies };
}

/** An unresolved archive-wide reference stays unresolved within a node's smaller path set. */
export function resolvedNodeReference(
  node: GimGraphNode,
  paths: readonly string[],
) {
  const cache = new LineParserTextCache(
    paths.map((path) => ({ path, text: "" })),
  );
  const missing = new Set(node.refs.unresolvedFiles);
  return (ref: string) =>
    missing.has(ref) ? null : cache.resolveOriginalPath(ref, node.path);
}

/** Project the same owning declarations for a Viewer node whose archive paths are already resolved. */
export function nodeAttributeFiles(node: GimGraphNode) {
  const refs = node.refs;
  const paths = [...refs.famFiles, ...refs.devFiles, ...refs.phmFiles];
  const resolve = resolvedNodeReference(node, paths);
  return cbmBindings(node, resolve, () => {});
}
