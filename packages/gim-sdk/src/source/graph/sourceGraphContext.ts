import { traversalBudget } from "../../shared/traversalBudget.js";
import { createEntryIndex } from "../entryResolver.js";
import { SourceDocumentReader } from "../sourceDocumentReader.js";
import type { SourceDocument } from "../sourceDocuments.js";
import { SourceFamilyIndex } from "../sourceFamilyIndex.js";
import type {
  EngineeringSourceGraph,
  SourceFileReader,
} from "../sourceGraph.js";
import { createSourceReferenceResolver } from "../sourceReferenceResolver.js";
import { PhysicalScopeIndex } from "./physicalScopeIndex.js";

export interface SourceGraphOptions {
  /** Explicit archive entry identified by the host (for a standalone Device CBM). */
  rootPath?: string;
  deferFamilies?: boolean;
  maxOccurrences?: number;
  maxDepth?: number;
  signal?: AbortSignal;
  onProgress?: (
    stage: "source-index" | "source-traverse" | "source-sort",
  ) => void;
}

export const compareSourcePaths = (a: string, b: string) =>
  a < b ? -1 : a > b ? 1 : 0;

/** One set of caches, counters and evidence collections for both traversals. */
export function createSourceGraphContext(
  files: SourceFileReader,
  options: SourceGraphOptions,
  result: EngineeringSourceGraph,
) {
  const { maxOccurrences, maxDepth } = traversalBudget(options);
  const entryIndex =
    files.entryIndex ??
    createEntryIndex([...files.paths].sort(compareSourcePaths));
  const remaining = () =>
    maxOccurrences -
    result.records.length -
    result.cbmOccurrences.length -
    (result.attributeRecords?.length ?? 0);
  const prefetch = (
    doc: SourceDocument,
    fields: SourceDocument["fields"],
    offset = 0,
  ) => {
    files.prefetchDocuments?.(
      fields
        .slice(offset, offset + Math.max(0, Math.min(256, remaining())))
        .flatMap((field) => {
          const target = entryIndex.resolve(field.value, doc.path);
          return target ? [target] : [];
        }),
    );
  };
  const references = createSourceReferenceResolver(
    entryIndex,
    result.references,
    (diagnostic) => result.diagnostics.push(diagnostic),
  );
  const reader = new SourceDocumentReader(files);
  result.documents = reader.documents;
  const document = (path: string): Promise<SourceDocument> =>
    reader.document(path);
  const families = new SourceFamilyIndex(
    references.resolve,
    !options.deferFamilies,
  );
  let lastProgressCount = 0,
    exhausted = false;
  function check(depth: number, source: string, documentPath: string) {
    const count = result.records.length + result.cbmOccurrences.length;
    if (count - lastProgressCount >= 512) {
      lastProgressCount = count;
      options.onProgress?.("source-traverse");
    }
    if (options.signal?.aborted)
      throw new DOMException("Source extraction cancelled", "AbortError");
    const full = remaining() <= 0;
    if (full || depth > maxDepth) {
      if (!exhausted)
        result.diagnostics.push({
          kind: full ? "occurrence-limit" : "depth-limit",
          source,
          documentPath,
        });
      exhausted = full;
      return false;
    }
    return true;
  }
  return {
    ...references,
    options,
    result,
    document,
    prefetch,
    families,
    check,
    get exhausted() {
      return exhausted;
    },
    physicalScopeIndex: new PhysicalScopeIndex(),
  };
}

export type SourceGraphContext = ReturnType<typeof createSourceGraphContext>;
