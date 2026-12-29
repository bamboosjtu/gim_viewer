import { engineeringSourceRecords } from "../shared/sourceRecordSelectors.js";
import { updateSourceNames } from "./graph/sourceRecordEvidence.js";
import type { EngineeringSourceGraph } from "./sourceGraph.js";
import type { SourceDocument } from "./sourceDocuments.js";
import type { SourceRecord } from "./sourceEvidence.js";
import { parseFamSectionsWithDiagnostics } from "./famParser.js";
import { resolveBaseFamilyReferences } from "./gimValueSemantics.js";

export interface FamilyAssignment {
  sourceId: string;
  path: string;
}

function familyFields(
  document: SourceDocument,
  sections: ReturnType<typeof parseFamSectionsWithDiagnostics>,
) {
  document.attributeStatus = sections.diagnostics.malformedLineCount
    ? "partial"
    : "complete";
  document.fields = sections.properties.map((property) => ({
    path: document.path,
    line: property.sourceLine,
    keys: [...new Set([property.label, property.rawKey])],
    value: property.rawValue,
    rawLine: property.rawLine,
    section: property.section,
  }));
  return document.fields;
}

/** Resolve references once per source document and deduplicate occurrence/file assignments.
 * Only eager extraction retains owner references during traversal. */
export class SourceFamilyIndex {
  readonly assignments: FamilyAssignment[] = [];
  private readonly familyPaths = new Map<string, string[]>();
  private readonly assigned = new Set<string>();
  readonly owners = new Map<string, SourceRecord>();
  constructor(
    private readonly resolveReference: (
      owner: string,
      field: string,
      value: string,
    ) => string | null,
    private readonly eager: boolean,
  ) {}
  assignFamilies(doc: SourceDocument, row: SourceRecord): void {
    const sourceId = row.id;
    for (const path of this.referencedFamilies(doc)) {
      const key = JSON.stringify([sourceId, path]);
      if (this.assigned.has(key)) continue;
      this.assigned.add(key);
      this.assignments.push({ sourceId, path });
      if (this.eager) this.owners.set(sourceId, row);
    }
  }

  referencedFamilies(doc: SourceDocument): string[] {
    const cached = this.familyPaths.get(doc.path);
    if (cached) return cached;
    const paths: string[] = [];
    for (const field of doc.fields) {
      for (const edge of resolveBaseFamilyReferences({
        [field.keys[0]]: field.value,
      })) {
        const path = this.resolveReference(doc.path, edge.key, edge.path);
        if (path && !paths.includes(path)) paths.push(path);
      }
    }
    this.familyPaths.set(doc.path, paths);
    return paths;
  }
}

async function readFamilyDocuments(
  assignments: readonly { path: string }[],
  load: (path: string) => Promise<SourceDocument>,
  signal?: AbortSignal,
) {
  const requested = new Map<string, SourceDocument | undefined>();
  for (const { path } of assignments) {
    if (requested.has(path)) continue;
    if (signal?.aborted)
      throw new DOMException("Source extraction cancelled", "AbortError");
    try {
      requested.set(path, await load(path));
    } catch (error) {
      if ((error as Error)?.name === "AbortError") throw error;
      requested.set(path, undefined);
    }
  }
  return requested;
}

// Eager traversal already knows each affected owner and shares the document reader with CBM/DEV.
export async function attachFamilyEvidence(
  graph: EngineeringSourceGraph,
  records: ReadonlyMap<string, SourceRecord>,
  load: (path: string) => Promise<SourceDocument>,
  publish: (doc: SourceDocument) => boolean,
  signal?: AbortSignal,
) {
  const assignments = graph.familyAssignments ?? [];
  const requested = await readFamilyDocuments(
    requestedFamilies(graph),
    load,
    signal,
  );
  if (signal?.aborted)
    throw new DOMException("Source extraction cancelled", "AbortError");
  // Publish document, property and diagnostic changes with one content revision.
  let changed = false;
  const previousFailures = new Set(
    graph.diagnostics
      .filter((d) => d.kind === "read-failed")
      .map((d) => d.source),
  );
  if ([...previousFailures].some((path) => requested.get(path))) {
    graph.diagnostics = graph.diagnostics.filter(
      (d) => d.kind !== "read-failed" || !requested.get(d.source),
    );
    changed = true;
  }
  for (const [path, doc] of requested) {
    if (!doc) {
      if (!previousFailures.has(path)) {
        graph.diagnostics.push({ kind: "read-failed", source: path });
        changed = true;
      }
      continue;
    }
    changed = publish(doc) || changed;
    if (!doc.attributeStatus) {
      familyFields(
        doc,
        parseFamSectionsWithDiagnostics(doc.rawLines.join("\n"), path),
      );
      changed = true;
    }
  }
  const familiesByOwner = new Map<string, SourceDocument[]>();
  for (const { sourceId, path } of assignments) {
    const doc = requested.get(path);
    if (!doc?.fields.length) continue;
    const families = familiesByOwner.get(sourceId) ?? [];
    families.push(doc);
    familiesByOwner.set(sourceId, families);
  }
  for (const [sourceId, families] of familiesByOwner) {
    const row = records.get(sourceId);
    if (!row) continue;
    const present = new Set(row.properties.map((property) => property.path));
    if (families.every((doc) => present.has(doc.path))) continue;
    const paths = new Set(families.map((doc) => doc.path));
    const familyProperties = families.flatMap((doc) =>
      doc.fields.map((field) => ({ ...field, keys: [...field.keys] })),
    );
    row.properties = [
      ...familyProperties,
      ...row.properties.filter(
        (property) => !property.path || !paths.has(property.path),
      ),
    ];
    updateSourceNames(row);
    changed = true;
  }
  if (changed) graph.revision = (graph.revision ?? 0) + 1;
}

/** Read only referenced families. Publish new documents and owner properties after the read phase. */
async function materialize(
  graph: EngineeringSourceGraph,
  readText: (path: string) => Promise<string>,
  parsedDocument?: (path: string) => SourceDocument | undefined,
): Promise<void> {
  if (!graph.familyAssignments?.length && !graph.contextFamilies?.length)
    return;
  const docs = new Map(graph.documents.map((doc) => [doc.path, doc]));
  const owners = new Map(
    engineeringSourceRecords(graph).map((row) => [row.id, row]),
  );
  await attachFamilyEvidence(
    graph,
    owners,
    async (path) =>
      docs.get(path) ??
      parsedDocument?.(path) ?? {
        path,
        rawLines: (await readText(path)).split(/\r?\n/),
        fields: [],
      },
    (doc) => {
      if (docs.has(doc.path)) return false;
      graph.documents.push(doc);
      return true;
    },
  );
}

const inFlight = new WeakMap<EngineeringSourceGraph, Promise<void>>();
export function materializeEngineeringFamilies(
  graph: EngineeringSourceGraph,
  readText: (path: string) => Promise<string>,
  parsedDocument?: (path: string) => SourceDocument | undefined,
): Promise<void> {
  const previous = inFlight.get(graph);
  if (previous) return previous;
  const task = materialize(graph, readText, parsedDocument).finally(() =>
    inFlight.delete(graph),
  );
  inFlight.set(graph, task);
  return task;
}

function requestedFamilies(graph: EngineeringSourceGraph) {
  const assignments = graph.familyAssignments ?? [];
  return graph.contextFamilies?.length
    ? [...assignments, ...graph.contextFamilies]
    : assignments;
}
