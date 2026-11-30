import { traversalBudget } from "../shared/traversalBudget.js";
import {
  sourceReferenceCandidates,
  type EntryIndex,
} from "../source/entryResolver.js";
import type { SourceDocument } from "../source/sourceDocuments.js";
import {
  sourceScalar,
  sourceReferenceFields,
  type SourceField,
} from "../source/sourceDocument.js";
import type { SourceGeometryOccurrenceCatalog } from "./geometryOccurrences.js";
import { isUsableAffineMatrix } from "./affineMatrix.js";

const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
interface DevTree {
  path: string;
  name: string;
  children: DevTree[];
}
interface Scope {
  roots: DevTree[];
  matches: Map<string, DevTree[]>;
  indexed?: boolean;
}
/** Physical references only. Does not create SourceRecords, aliases, attributes,
 * identities or tree projections. Parsed documents/index are shared with the
 * later semantic consumer, so a second pass does not read/parse them again. */
export async function extractPhysicalOccurrences(
  input: {
    entryIndex: EntryIndex;
    readDocument(path: string): Promise<SourceDocument>;
    prefetchDocuments?: (paths: readonly string[]) => void;
  },
  options: {
    signal?: AbortSignal;
    onProgress?: (count: number) => void;
    maxOccurrences?: number;
    maxDepth?: number;
  } = {},
): Promise<SourceGeometryOccurrenceCatalog> {
  const catalog: SourceGeometryOccurrenceCatalog = {
    occurrences: [],
    diagnostics: [],
  };
  const prefetch = (
    owner: string,
    fields: SourceDocument["fields"],
    offset = 0,
  ) => {
    input.prefetchDocuments?.(
      fields
        .slice(offset, offset + Math.min(256, max - count))
        .flatMap((field) => {
          const target = input.entryIndex.resolve(field.value, owner);
          return target ? [target] : [];
        }),
    );
  };
  const ambiguous = (
    doc: SourceDocument,
    key: string,
    fields: readonly SourceField[],
    context = doc.path,
  ) => {
    catalog.diagnostics.push({
      sourceContextId: context,
      documentPath: doc.path,
      reason: "ambiguous-source-reference",
      field: key,
      lines: fields.flatMap((field) =>
        field.line == null ? [] : [field.line],
      ),
      values: fields.map((field) => field.value),
      candidates: [
        ...new Set(
          fields.flatMap((field) => [
            ...sourceReferenceCandidates(
              input.entryIndex,
              field.value,
              doc.path,
            ),
          ]),
        ),
      ],
    });
  };
  const scalar = (doc: SourceDocument, key: string) => {
    const result = sourceScalar(doc, key);
    if (result.status === "ambiguous") ambiguous(doc, key, result.fields);
    return result.value;
  };
  let count = 0,
    lastYield = performance.now();
  const { maxOccurrences: max, maxDepth } = traversalBudget(options);
  let exhausted = false;
  const checkAbort = () => {
    if (options.signal?.aborted)
      throw new DOMException(
        "Physical source extraction cancelled",
        "AbortError",
      );
  };
  const admit = (path: string, context: string, depth: number) => {
    checkAbort();
    if (count >= max || depth > maxDepth) {
      exhausted = count >= max;
      catalog.truncated = true;
      catalog.diagnostics.push({
        sourceContextId: context,
        documentPath: path,
        reason: exhausted ? "occurrence-limit" : "depth-limit",
      });
      return false;
    }
    count++;
    return true;
  };
  const shouldYield = () => {
    if (count % 256 === 0) {
      options.onProgress?.(count);
      checkAbort();
      const now = performance.now();
      if (now - lastYield >= 8) {
        lastYield = now;
        return true;
      }
    }
    return false;
  };
  const resolve = (owner: string, value: string, context: string) => {
    const hits = sourceReferenceCandidates(input.entryIndex, value, owner);
    if (hits.length === 1) return hits[0];
    catalog.diagnostics.push({
      sourceContextId: context,
      documentPath: owner,
      reason: hits.length
        ? "ambiguous-source-reference"
        : "missing-source-reference",
    });
    return null;
  };
  const read = async (path: string, context: string) => {
    try {
      checkAbort();
      const document = await input.readDocument(path);
      checkAbort();
      return document;
    } catch (error) {
      if (options.signal?.aborted || (error as Error)?.name === "AbortError")
        throw error;
      catalog.diagnostics.push({
        sourceContextId: context,
        documentPath: path,
        reason: "source-read-failed",
      });
      return null;
    }
  };
  const tree = async (
    path: string,
    ancestors: Set<string>,
    depth: number,
  ): Promise<DevTree | null> => {
    if (!admit(path, path, depth)) return null;
    if (shouldYield())
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (ancestors.has(path)) {
      catalog.diagnostics.push({
        sourceContextId: path,
        documentPath: path,
        reason: "source-cycle",
      });
      return null;
    }
    const doc = await read(path, path);
    if (!doc) return null;
    const edges = sourceReferenceFields(doc, /^SUBDEVICE\d+$/i, (key, fields) =>
      ambiguous(doc, key, fields),
    ).filter((p) => /\.dev$/i.test(p.value));
    const next = new Set(ancestors);
    next.add(path);
    const node: DevTree = {
      path,
      name: depth === 0 ? scalar(doc, "SYMBOLNAME") : "",
      children: [],
    };
    for (let i = 0; !exhausted && i < edges.length; i++) {
      if (depth < maxDepth && i % 128 === 0) prefetch(path, edges, i);
      const field = edges[i];
      const target = resolve(path, field.value, path);
      if (!target) continue;
      const child = await tree(target, next, depth + 1);
      if (child) node.children.push(child);
    }
    return node;
  };
  const roots = new Map<string, Promise<DevTree | null>>();
  const matches = (scope: Scope, path: string) => {
    // PARTINDEX requests many different paths in one assembly. Build the
    // descendant index once instead of rescanning that assembly per target.
    if (!scope.indexed) {
      const pending = scope.roots.flatMap((root) => root.children).reverse();
      while (pending.length) {
        const child = pending.pop()!;
        const rows = scope.matches.get(child.path) ?? [];
        rows.push(child);
        scope.matches.set(child.path, rows);
        for (let i = child.children.length - 1; i >= 0; i--)
          pending.push(child.children[i]);
      }
      scope.indexed = true;
    }
    return scope.matches.get(path) ?? [];
  };
  const placement = (
    doc: SourceDocument,
    parent: number[],
    context: string,
  ) => {
    const matrixField = sourceScalar(doc, "TRANSFORMMATRIX"),
      raw = matrixField.value;
    let local = identity();
    if (matrixField.status === "ambiguous")
      catalog.diagnostics.push({
        sourceContextId: context,
        documentPath: doc.path,
        reason: "invalid-source-matrix",
        field: "TRANSFORMMATRIX",
        values: matrixField.fields.map((field) => field.value),
        lines: matrixField.fields.flatMap((field) =>
          field.line == null ? [] : [field.line],
        ),
      });
    if (raw.trim()) {
      const parts = raw.split(","),
        values = parts.map((part) => Number(part.trim()));
      if (parts.every((part) => part.trim()) && isUsableAffineMatrix(values))
        local = values;
      else
        catalog.diagnostics.push({
          sourceContextId: context,
          documentPath: doc.path,
          reason: "invalid-source-matrix",
        });
    }
    const result = new Array<number>(16).fill(0);
    for (let c = 0; c < 4; c++)
      for (let r = 0; r < 4; r++)
        for (let k = 0; k < 4; k++)
          result[c * 4 + r] += parent[k * 4 + r] * local[c * 4 + k];
    if (isUsableAffineMatrix(result)) return result;
    catalog.diagnostics.push({
      sourceContextId: context,
      documentPath: doc.path,
      reason: "invalid-cumulative-matrix",
    });
    return identity();
  };
  const visit = async (
    path: string,
    id: string,
    ancestors: Set<string>,
    scopes: Scope[],
    parent: number[],
    depth: number,
  ): Promise<void> => {
    if (!admit(path, id, depth)) return;
    if (shouldYield())
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (ancestors.has(path)) {
      catalog.diagnostics.push({
        sourceContextId: id,
        documentPath: path,
        reason: "source-cycle",
      });
      return;
    }
    const doc = await read(path, id);
    if (!doc) {
      if (depth === 0) throw Error("Physical project source unavailable");
      return;
    }
    const edges = sourceReferenceFields(
      doc,
      /^(?:SUBSYSTEM\d*|SUBDEVICE\d+)$/i,
      (key, fields) => ambiguous(doc, key, fields, id),
    ).filter((p) => /\.cbm$/i.test(p.value));
    if (depth < maxDepth) prefetch(path, edges);
    let matrix: number[] | undefined;
    const placed = () => (matrix ??= placement(doc, parent, id));
    const omp = scalar(doc, "OBJECTMODELPOINTER");
    let childScopes = scopes;
    if (omp) {
      const target = resolve(path, omp, id);
      if (target) {
        const nearest = scopes[scopes.length - 1],
          candidates = nearest ? matches(nearest, target) : [];
        if (candidates.length)
          childScopes = [...scopes, { roots: candidates, matches: new Map() }];
        else if (
          scalar(doc, "ENTITYNAME").trim().toUpperCase() !== "PARTINDEX"
        ) {
          let root = roots.get(target);
          if (!root) {
            root = tree(target, new Set(), 0);
            roots.set(target, root);
          }
          const topology = await root;
          if (topology) {
            const sourceId = `dev:${id}:${target}`;
            catalog.occurrences.push({
              id: sourceId,
              sourceId,
              sourceContextId: id,
              devPath: target,
              name:
                topology.name ||
                scalar(doc, "SYMBOLNAME") ||
                scalar(doc, "NAME"),
              placementMatrix: placed(),
            });
          }
          childScopes = [
            ...scopes,
            { roots: topology ? [topology] : [], matches: new Map() },
          ];
        }
      }
    }
    const counts = new Map<string, number>();
    for (const field of edges) {
      const key = field.keys[0].toUpperCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const next = new Set(ancestors);
    next.add(path);
    for (let i = 0; !exhausted && i < edges.length; i++) {
      if (depth < maxDepth && i > 0 && i % 128 === 0) prefetch(path, edges, i);
      const field = edges[i],
        target = resolve(path, field.value, id);
      if (!target) continue;
      const key = field.keys[0].toUpperCase(),
        edge = key + ((counts.get(key) ?? 0) > 1 ? `@line:${field.line}` : "");
      await visit(
        target,
        `${id}/${edge}:${target}`,
        next,
        childScopes,
        placed(),
        depth + 1,
      );
    }
  };
  const root = input.entryIndex.resolve("project.cbm");
  if (!root) throw Error("Physical sources require a unique project.cbm");
  await visit(root, `cbm:${root}`, new Set(), [], identity(), 0);
  checkAbort();
  options.onProgress?.(count);
  return catalog;
}
